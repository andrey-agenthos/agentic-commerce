import { createHash } from 'node:crypto';
import { catalogueFacts } from '../facts.js';
import { allocate, max, min, parseDecimal, percentOf, sum, units } from '../money.js';
import { evaluatePredicate, type Facts, type PredicateNode, type Tri } from '../predicate.js';
import type {
  AppliedDiscount,
  CodeState,
  DiscountClass,
  DiscountConfig,
  EngineContext,
  EngineLine,
  EngineResult,
  GiftLine,
  LineResult,
  PriceListProvenance,
  PromotionConfig,
  ReasonCode,
  RewardValueType,
  RuleConfig,
  TraceCandidate,
  TraceReason,
  VoucherConfig,
} from './types.js';

// F13 §8.1 – §8.7 the discount engine (slices F13.5 and F13.7): step 2 catalogue promotions (best
// price per unit), step 4 order promotions, spend tiers, vouchers and loyalty discounts with the
// 01 §6.1 allocation, and step 5 shipping discounts; gift rewards. Pure: the same context and
// configuration give byte-identical results (AC-F13-42). Line offers (step 3, F13.6), limits and
// exclusive scenarios (F13.8) and hints (F13.11) join in their slices.

// ---------------------------------------------------------------------------------------------
// Definitions

/** BR-F13-01 at `t`. A scheduled promotion whose start passed counts as live (§8.12.3 boundaries). */
export function isLive(
  p: { status: string; starts_at: Date | null; ends_at: Date | null },
  t: Date,
): boolean {
  const started = p.starts_at === null || p.starts_at.getTime() <= t.getTime();
  const notEnded = p.ends_at === null || t.getTime() < p.ends_at.getTime();
  return (
    (p.status === 'active' || (p.status === 'scheduled' && p.starts_at !== null)) &&
    started &&
    notEnded
  );
}

/** §8.7 the class of a promotion. */
export function classOf(p: PromotionConfig): Exclude<DiscountClass, 'voucher'> {
  switch (p.type) {
    case 'catalogue':
      return 'catalogue';
    case 'buy_x_get_y':
    case 'bundle':
      return 'line';
    case 'shipping':
      return 'shipping';
    case 'order':
      return 'order';
    case 'tiered': {
      const rule = p.rules[0];
      if (rule?.tier_basis === 'quantity') return 'line';
      return rule?.reward_type === 'shipping_discount' ? 'shipping' : 'order';
    }
  }
}

/** Something applied to the checkout, for the combinability checks of §8.7. */
type Combinable =
  | { kind: 'promotion'; id: string; cls: DiscountClass; p: PromotionConfig }
  | { kind: 'voucher'; id: string; cls: 'voucher'; v: VoucherConfig }
  | { kind: 'loyalty'; id: string; cls: 'voucher'; combinesWithVouchers: boolean };

function permits(x: Combinable, cls: DiscountClass, other: Combinable): boolean {
  switch (x.kind) {
    case 'promotion': {
      if (x.p.is_exclusive) return false;
      const map: Record<DiscountClass, boolean> = {
        catalogue: x.p.combines_with_catalogue,
        line: x.p.combines_with_line,
        order: x.p.combines_with_order,
        voucher: x.p.combines_with_voucher,
        shipping: x.p.combines_with_shipping,
      };
      return map[cls];
    }
    case 'voucher': {
      const map: Record<DiscountClass, boolean> = {
        catalogue: x.v.combines_with_catalogue,
        line: x.v.combines_with_line,
        order: x.v.combines_with_order_promotions,
        voucher:
          x.v.combines_with_other_vouchers ||
          (other.kind === 'loyalty' && other.combinesWithVouchers),
        shipping: x.v.combines_with_shipping,
      };
      return map[cls];
    }
    case 'loyalty':
      // §8.6.4: loyalty is class `voucher`; it blocks nothing by itself.
      return true;
  }
}

/** BR-F13-15: A and B coexist iff each permits the other's class. */
export const compatible = (a: Combinable, b: Combinable): boolean =>
  permits(a, b.cls, b) && permits(b, a.cls, a);

const byPromotionOrder = (a: PromotionConfig, b: PromotionConfig): number =>
  b.priority - a.priority ||
  (a.starts_at?.getTime() ?? -Infinity) - (b.starts_at?.getTime() ?? -Infinity) ||
  a.created_at.getTime() - b.created_at.getTime() ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const byLineOrder = (a: EngineLine, b: EngineLine): number =>
  a.sort_index - b.sort_index || (a.line_id < b.line_id ? -1 : a.line_id > b.line_id ? 1 : 0);

// ---------------------------------------------------------------------------------------------
// State

type LineState = {
  line: EngineLine;
  /** Takes part at all: not a gift line, not a bundle child (BR-F13-11/12). */
  active: boolean;
  isGiftCard: boolean;
  base: bigint;
  /**
   * Step 1 provenance (F12 §8.6.3): `price_list` or `listing`. `best_of` turns a list-priced line
   * into a listing-priced one when a promotion of the listing price wins.
   */
  priceSource: string;
  /** The price list of a list-priced line, null once it no longer restricts later steps. */
  priceList: PriceListProvenance | null;
  /** The unit price step 2 starts from: the list price of a reported list reduction, else `base`. */
  preCatalogue: bigint;
  catalogueUnit: bigint;
  catalogue: Combinable | null;
  catalogueDiscountId: string | null;
  lineOffer: bigint;
  orderDiscount: bigint;
  /** Line total after the steps so far. */
  remaining: bigint;
  /** Line total after steps 2–3 (the threshold basis of order discounts). */
  beforeOrder: bigint;
};

type Run = {
  ctx: EngineContext;
  config: DiscountConfig;
  decimals: number;
  lines: LineState[];
  applied: AppliedDiscount[];
  cart: Combinable[];
  gifts: GiftLine[];
  codes: CodeState[];
  trace: Map<string, TraceCandidate>;
  shippingCandidates: VoucherConfig[];
};

function nextId(run: Run): string {
  return `ad_${String(run.applied.length + 1)}`;
}

function traceOf(
  run: Run,
  key: string,
  source: TraceCandidate['source'],
): TraceCandidate | undefined {
  if (!run.ctx.options.trace) return undefined;
  let entry = run.trace.get(key);
  if (!entry) {
    entry = { source, status: 'not_applied', amount: null, reasons: [] };
    run.trace.set(key, entry);
  }
  return entry;
}

const promotionSource = (p: PromotionConfig): TraceCandidate['source'] => ({
  type: 'promotion',
  id: p.id,
  name: p.name,
  type_of: p.type,
});

function reason(
  run: Run,
  p: PromotionConfig,
  code: ReasonCode,
  extra: Omit<TraceReason, 'code'> = {},
) {
  const entry = traceOf(run, `p:${p.id}`, promotionSource(p));
  if (entry && !entry.reasons.some((r) => r.code === code && r.line_id === extra.line_id)) {
    entry.reasons.push({ code, ...extra });
  }
}

function markApplied(run: Run, key: string, source: TraceCandidate['source'], amount: bigint) {
  const entry = traceOf(run, key, source);
  if (!entry) return;
  entry.status = 'applied';
  entry.amount = (entry.amount ?? 0n) + amount;
}

const nameOf = (p: PromotionConfig, locale: string | null) =>
  (locale ? (p.names[locale] ?? p.names[locale.split('-')[0] ?? '']) : undefined) ?? p.name;

// ---------------------------------------------------------------------------------------------
// Eligibility (§8.3, §8.6; limits and redemption counts join with F13.8)

type Eligible = { ok: true } | { ok: false; detail: string };

function customerEligible(
  p: {
    requires_login: boolean;
    eligible_customer_group_ids: string[];
    excluded_customer_group_ids: string[];
    eligible_segment_ids: string[];
    eligible_loyalty_tier_ids: string[];
    first_order_only?: boolean;
  },
  ctx: EngineContext,
): Eligible {
  const customer = ctx.customer;
  const needsLogin =
    p.requires_login || p.eligible_segment_ids.length > 0 || p.eligible_loyalty_tier_ids.length > 0;
  if (needsLogin && !customer?.is_authenticated) return { ok: false, detail: 'login' };
  const groups = customer?.group_ids ?? [];
  if (
    p.eligible_customer_group_ids.length > 0 &&
    !p.eligible_customer_group_ids.some((id) => groups.includes(id))
  ) {
    return { ok: false, detail: 'group' };
  }
  if (p.excluded_customer_group_ids.some((id) => groups.includes(id))) {
    return { ok: false, detail: 'excluded_group' };
  }
  if (
    p.eligible_segment_ids.length > 0 &&
    !p.eligible_segment_ids.some((id) => customer?.segment_ids.includes(id))
  ) {
    return { ok: false, detail: 'segment' };
  }
  if (
    p.eligible_loyalty_tier_ids.length > 0 &&
    !p.eligible_loyalty_tier_ids.includes(customer?.loyalty_tier_id ?? '')
  ) {
    return { ok: false, detail: 'tier' };
  }
  if (p.first_order_only && (customer?.prior_orders_count ?? 0) > 0) {
    return { ok: false, detail: 'first_order' };
  }
  return { ok: true };
}

/** A code-gated promotion applies only while a valid code of a linked voucher is attached (BR-F13-31). */
function codeAttached(run: Run, p: PromotionConfig): boolean {
  return run.config.vouchers.some(
    (lookup) => lookup.voucher?.type === 'promotion' && lookup.voucher.promotion_id === p.id,
  );
}

type ItemRules = {
  exclude_price_list_items: boolean;
  exclude_discounted_items: boolean;
  exclude_predicate?: PredicateNode | null;
};

/** §8.3 `unit_eligible` for a discount of class `cls`; a string is the exclusion reason. */
function lineExclusion(
  run: Run,
  state: LineState,
  rules: ItemRules,
  me: Combinable | null,
): string | null {
  const { line } = state;
  if (!state.active) return 'GIFT_OR_CHILD_LINE';
  if (state.isGiftCard && !run.config.settings.gift_cards_discountable) return 'GIFT_CARD_PRODUCT';
  if (rules.exclude_price_list_items && state.priceSource === 'price_list')
    return 'PRICE_LIST_ITEM';
  // F12 §8.6.3: the price list's own gates. `exclusive` keeps catalogue promotions off its units
  // (`best_of` compares them in `catalogueStage`); `allow_order_discounts = false` keeps line
  // offers, order promotions, vouchers and loyalty discounts off them.
  if (state.priceList && me) {
    if (me.cls === 'catalogue' && state.priceList.promotion_policy === 'exclusive')
      return 'PRICE_LIST_EXCLUSIVE';
    if (me.cls !== 'catalogue' && me.cls !== 'shipping' && !state.priceList.allow_order_discounts)
      return 'PRICE_LIST_NO_ORDER_DISCOUNTS';
  }
  const compareAt = units(line.compare_at_unit_price);
  if (
    rules.exclude_discounted_items &&
    ((compareAt !== null && compareAt > state.base) || state.catalogue !== null)
  ) {
    return 'DISCOUNTED_ITEM';
  }
  if (rules.exclude_predicate) {
    const facts = factsOf(run, state);
    if (facts && evaluatePredicate(rules.exclude_predicate, facts) === 'true') {
      return 'EXCLUDED_BY_PREDICATE';
    }
  }
  // §8.7 rule 1: a unit discounted by an incompatible catalogue promotion is not eligible.
  if (me && state.catalogue && !compatible(me, state.catalogue)) {
    return 'NOT_COMBINABLE_WITH_CATALOGUE';
  }
  return null;
}

function factsOf(run: Run, state: LineState): Facts | undefined {
  const facts = run.config.facts[state.line.variant_id];
  if (!facts) return undefined;
  return catalogueFacts(facts, {
    id: run.ctx.channel.id,
    currency: run.ctx.channel.currency,
    basePrice: state.line.base_unit_price,
  });
}

/** Whether a line matches a catalogue predicate (null = every line). */
function matches(run: Run, state: LineState, predicate: PredicateNode | null): boolean {
  if (predicate === null) return true;
  const facts = factsOf(run, state);
  return facts !== undefined && evaluatePredicate(predicate, facts) === 'true';
}

// ---------------------------------------------------------------------------------------------
// Order facts (§8.2.3)

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function localClock(now: Date, timezone: string): { weekday: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = get('weekday').toLowerCase().slice(0, 3);
  return {
    weekday: WEEKDAYS.includes(weekday) ? weekday : 'mon',
    time: `${get('hour')}:${get('minute')}`,
  };
}

function compareMoney(op: string, actual: bigint, value: unknown, currency: string): Tri {
  const map = (value as { by_currency?: Record<string, unknown> } | null)?.by_currency;
  const target = map?.[currency];
  if (target === undefined) return 'false';
  const asUnits = (entry: unknown) => parseDecimal(String(entry));
  switch (op) {
    case 'gt':
      return actual > asUnits(target) ? 'true' : 'false';
    case 'gte':
      return actual >= asUnits(target) ? 'true' : 'false';
    case 'lt':
      return actual < asUnits(target) ? 'true' : 'false';
    case 'lte':
      return actual <= asUnits(target) ? 'true' : 'false';
    case 'between': {
      const [low, high] = Array.isArray(target) ? target.map(asUnits) : [];
      return low !== undefined && high !== undefined && actual >= low && actual <= high
        ? 'true'
        : 'false';
    }
    default:
      return 'unknown';
  }
}

/** The order facts of a discount whose eligible lines are `eligible` (BR-F13-10/11). */
function orderFacts(run: Run, eligible: readonly LineState[], basis: bigint): Facts {
  const { ctx } = run;
  const customer = ctx.customer;
  const clock = localClock(ctx.now, ctx.channel.timezone);
  const counted = eligible.filter(
    (state) => !state.isGiftCard || run.config.settings.gift_cards_discountable,
  );
  const nonGift = run.lines.filter((state) => state.active);
  return {
    currency: ctx.channel.currency,
    leaf(field, leaf) {
      const op = String(leaf['op']);
      if (field === 'subtotal') return compareMoney(op, basis, leaf['value'], ctx.channel.currency);
      if (field === 'lines') {
        const where = (leaf['where'] as PredicateNode | undefined) ?? null;
        const hits = nonGift.filter((state) => matches(run, state, where));
        const minQuantity = Number(leaf['min_quantity'] ?? 1);
        const minSubtotal = leaf['min_subtotal'];
        switch (op) {
          case 'any': {
            const qty = hits.reduce((acc, state) => acc + state.line.quantity, 0);
            if (qty < minQuantity) return 'false';
            if (minSubtotal !== undefined) {
              const total = sum(hits.map((state) => state.beforeOrder));
              return compareMoney('gte', total, minSubtotal, ctx.channel.currency);
            }
            return 'true';
          }
          case 'all':
            return nonGift.length > 0 && hits.length === nonGift.length ? 'true' : 'false';
          case 'none':
            return hits.length === 0 ? 'true' : 'false';
          case 'count_gte':
            return hits.length >= Number(leaf['value']) ? 'true' : 'false';
          default:
            return 'unknown';
        }
      }
      if (field === 'checkout_metadata') {
        const value = (leaf['value'] ?? {}) as { key?: string; value?: unknown };
        const held = ctx.checkout_metadata[value.key ?? ''];
        if (op === 'exists') return held !== undefined ? 'true' : 'false';
        if (op === 'eq') return held === value.value ? 'true' : 'false';
        if (op === 'in') {
          return Array.isArray(value.value) && value.value.includes(held) ? 'true' : 'false';
        }
        return 'unknown';
      }
      return undefined;
    },
    get(field) {
      switch (field) {
        case 'total_quantity':
          return counted.reduce((acc, state) => acc + state.line.quantity, 0);
        case 'distinct_products':
          return new Set(counted.map((state) => state.line.product_id)).size;
        case 'customer_group':
          return customer?.group_ids ?? [];
        case 'segment':
          return customer?.is_authenticated ? customer.segment_ids : [];
        case 'loyalty_tier':
          return customer?.loyalty_tier_id ? [customer.loyalty_tier_id] : [];
        case 'first_order':
          return (customer?.prior_orders_count ?? 0) === 0;
        case 'customer_orders_count':
          return customer?.prior_orders_count ?? 0;
        case 'customer_authenticated':
          return customer?.is_authenticated ?? false;
        case 'customer_email_domain': {
          const email = customer?.email;
          if (!email) return undefined;
          return [email.slice(email.lastIndexOf('@') + 1).toLowerCase()];
        }
        case 'shipping_country':
          return ctx.shipping?.country ?? undefined;
        case 'shipping_country_area':
          return ctx.shipping?.country_area ?? undefined;
        case 'shipping_method':
          return ctx.shipping?.method_id ?? undefined;
        case 'channel':
          return [ctx.channel.id];
        case 'day_of_week':
          return [clock.weekday];
        case 'local_time':
          return clock.time;
        case 'sales_surface':
          return [ctx.surface];
        default:
          return undefined;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Budget (§8.6.6; live reservations join with F13.10)

function budgetCap(
  d: {
    budget_amounts: Record<string, string>;
    discount_totals: Record<string, string>;
    budget_overflow: 'cap' | 'skip';
  },
  channelId: string,
  amount: bigint,
): { amount: bigint; reason?: ReasonCode } {
  const budget = units(d.budget_amounts[channelId]);
  if (budget === null) return { amount };
  const remaining = budget - (units(d.discount_totals[channelId]) ?? 0n);
  if (remaining <= 0n) return { amount: 0n, reason: 'BUDGET_EXHAUSTED' };
  if (amount <= remaining) return { amount };
  return d.budget_overflow === 'cap'
    ? { amount: remaining, reason: 'CAPPED' }
    : { amount: 0n, reason: 'BUDGET_INSUFFICIENT' };
}

const budgetExhausted = (p: PromotionConfig, channelId: string): boolean => {
  const budget = units(p.budget_amounts[channelId]);
  return budget !== null && (units(p.discount_totals[channelId]) ?? 0n) >= budget;
};

// ---------------------------------------------------------------------------------------------
// Step 2: catalogue promotions (§8.4)

/** The price of one unit under a catalogue rule; null when the rule has no value in the channel. */
export function catalogueUnitPrice(
  rule: RuleConfig,
  channelId: string,
  base: bigint,
  decimals: number,
): bigint | null {
  const rc = rule.channels[channelId];
  if (!rc) return null;
  const value = units(rc.reward_value ?? rule.reward_value);
  if (value === null) return null;
  switch (rule.reward_value_type) {
    case 'percentage':
      return base - percentOf(base, value, decimals);
    case 'fixed':
      return max(0n, base - value);
    case 'fixed_price':
      return min(base, value);
    case null:
      return null;
  }
}

function catalogueStage(run: Run) {
  const { ctx, config } = run;
  const promotions = config.promotions.filter((p) => p.type === 'catalogue').sort(byPromotionOrder);
  for (const state of run.lines) {
    if (!state.active) continue;
    // F12 §8.6.3 `best_of`: the promotions are weighed on the listing price, as for a customer
    // without the list; the cheaper of the list price and that promoted price wins (a tie keeps
    // the list).
    const bestOf = state.priceList?.promotion_policy === 'best_of' ? state.priceList : null;
    const basis = bestOf ? parseDecimal(bestOf.listing_unit_price) : state.preCatalogue;
    const subject: LineState = bestOf
      ? { ...state, priceSource: 'listing', priceList: null, base: basis, preCatalogue: basis }
      : state;
    type Candidate = { price: bigint; p: PromotionConfig; rule: RuleConfig };
    const candidates: Candidate[] = [];
    for (const p of promotions) {
      if (!isLive(p, ctx.now)) {
        reason(run, p, 'NOT_LIVE', { detail: p.status });
        continue;
      }
      const eligible = customerEligible(p, ctx);
      if (!eligible.ok) {
        reason(run, p, 'CUSTOMER_NOT_ELIGIBLE', { detail: eligible.detail });
        continue;
      }
      if (p.is_code_gated && !codeAttached(run, p)) {
        reason(run, p, 'CODE_REQUIRED');
        continue;
      }
      const me: Combinable = { kind: 'promotion', id: p.id, cls: 'catalogue', p };
      let best: Candidate | null = null;
      for (const rule of [...p.rules].sort((a, b) => a.sort_order - b.sort_order)) {
        if (!rule.channels[ctx.channel.id]) continue;
        if (!matches(run, subject, rule.catalogue_predicate)) continue;
        const excluded = lineExclusion(run, subject, p, me);
        if (excluded) {
          reason(run, p, 'EXCLUDED_ITEM', { detail: excluded, line_id: state.line.line_id });
          continue;
        }
        const price = catalogueUnitPrice(rule, ctx.channel.id, basis, run.decimals);
        if (price === null || price >= basis) {
          reason(run, p, 'NO_PRICE_IMPROVEMENT', { line_id: state.line.line_id });
          continue;
        }
        if (budgetExhausted(p, ctx.channel.id)) {
          reason(run, p, 'BUDGET_EXHAUSTED');
          continue;
        }
        if (!best || price < best.price) best = { price, p, rule };
      }
      if (best) candidates.push(best);
    }
    // Ties keep the promotion order (priority, start, creation, id): sort is stable.
    candidates.sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
    let winner = candidates[0];
    if (bestOf && winner && winner.price >= state.preCatalogue) {
      for (const lost of candidates) {
        reason(run, lost.p, 'LOST_TO_PRICE_LIST', {
          with: bestOf.price_list_id,
          line_id: state.line.line_id,
        });
      }
      winner = undefined;
    }
    if (bestOf && winner) {
      // The promoted listing price wins: the line is priced from the listing, so the list's flags
      // no longer restrict later steps (§8.6.3) and no list reduction is reported.
      state.priceSource = 'listing';
      state.priceList = null;
      state.base = basis;
      state.preCatalogue = basis;
      state.catalogueUnit = basis;
    }
    reportPriceList(run, state);
    if (!winner) continue;
    const id = nextId(run);
    const unitDiscount = state.preCatalogue - winner.price;
    const amount = unitDiscount * BigInt(state.line.quantity);
    const rc = winner.rule.channels[ctx.channel.id];
    state.catalogueUnit = winner.price;
    state.catalogue = { kind: 'promotion', id: winner.p.id, cls: 'catalogue', p: winner.p };
    state.catalogueDiscountId = id;
    run.applied.push({
      id,
      scope: 'line',
      line_id: state.line.line_id,
      source: 'promotion',
      source_id: winner.p.id,
      promotion_rule_id: winner.rule.id,
      voucher_code: null,
      voucher_code_id: null,
      name: nameOf(winner.p, ctx.locale),
      reason: 'catalogue_promotion',
      value_type: winner.rule.reward_value_type ?? 'percentage',
      value: rc?.reward_value ?? winner.rule.reward_value ?? '0',
      amount,
      currency: ctx.channel.currency,
      allocations: [{ line_id: state.line.line_id, amount }],
      discount_class: 'catalogue',
      promotion_type: 'catalogue',
      quantity_affected: state.line.quantity,
      application_count: null,
      is_gift_reward: false,
      unit_amounts: [
        { line_id: state.line.line_id, units: state.line.quantity, unit_discount: unitDiscount },
      ],
    });
    markApplied(run, `p:${winner.p.id}`, promotionSource(winner.p), amount);
    for (const loser of candidates.slice(1)) {
      reason(run, loser.p, 'LOST_TO_BETTER_CATALOGUE', {
        with: winner.p.id,
        line_id: state.line.line_id,
      });
    }
  }
}

/**
 * F12 §8.6.4 `report_as_discount`: the line's base stays the listing price and the list reduction
 * is a `source = price_list` discount recorded before step 2, which then starts from the list
 * price. Markups are never reported (the resolution then gives the list price as base).
 */
function reportPriceList(run: Run, state: LineState) {
  const list = state.priceList;
  if (!list?.report_as_discount || state.preCatalogue >= state.base) return;
  const unitDiscount = state.base - state.preCatalogue;
  const amount = unitDiscount * BigInt(state.line.quantity);
  run.applied.push({
    id: nextId(run),
    scope: 'line',
    line_id: state.line.line_id,
    source: 'price_list',
    source_id: list.price_list_id,
    promotion_rule_id: null,
    voucher_code: null,
    voucher_code_id: null,
    name: list.name,
    reason: 'price_list',
    value_type: 'fixed_price',
    value: list.list_unit_price,
    amount,
    currency: run.ctx.channel.currency,
    allocations: [{ line_id: state.line.line_id, amount }],
    discount_class: 'catalogue',
    promotion_type: null,
    quantity_affected: state.line.quantity,
    application_count: null,
    is_gift_reward: false,
    unit_amounts: [
      { line_id: state.line.line_id, units: state.line.quantity, unit_discount: unitDiscount },
    ],
  });
}

// ---------------------------------------------------------------------------------------------
// Step 4: order promotions, vouchers, loyalty (§8.6)

/** Applies an order-level amount over the eligible lines (01 §6.1) and records it. */
function applyOrderAmount(
  run: Run,
  eligible: readonly LineState[],
  amount: bigint,
  record: Omit<AppliedDiscount, 'id' | 'allocations' | 'amount' | 'scope' | 'line_id'>,
): AppliedDiscount {
  const ordered = [...eligible].sort((a, b) => byLineOrder(a.line, b.line));
  const shares = allocate(
    amount,
    ordered.map((state) => state.remaining),
    run.decimals,
  );
  const allocations: AppliedDiscount['allocations'] = [];
  for (const [index, state] of ordered.entries()) {
    const share = shares[index] ?? 0n;
    if (share === 0n) continue;
    state.remaining -= share;
    state.orderDiscount += share;
    allocations.push({ line_id: state.line.line_id, amount: share });
  }
  const applied: AppliedDiscount = {
    ...record,
    id: nextId(run),
    scope: 'order',
    line_id: null,
    amount,
    allocations,
  };
  run.applied.push(applied);
  return applied;
}

function conflict(run: Run, me: Combinable): Combinable | undefined {
  return run.cart.find((other) => !compatible(me, other));
}

function tierFor<T extends { threshold: string }>(tiers: readonly T[], basis: bigint) {
  let found: T | undefined;
  let index = 0;
  for (const [position, tier] of tiers.entries()) {
    if (parseDecimal(tier.threshold) <= basis) {
      found = tier;
      index = position + 1;
    }
  }
  return found ? { tier: found, index } : undefined;
}

function discountAmount(
  valueType: RewardValueType,
  value: bigint,
  base: bigint,
  decimals: number,
): bigint {
  switch (valueType) {
    case 'percentage':
      return min(base, percentOf(base, value, decimals));
    case 'fixed':
      return min(value, base);
    case 'fixed_price':
      return max(0n, base - value);
  }
}

/** Gift reward (§8.6.2 `gift`, F13.7): the variant to add, or the reason none can be. */
function pickGift(
  run: Run,
  ruleId: string | null,
  candidates: readonly string[],
  quantity: number,
  customerChoice: boolean,
): { variant: string; price: bigint } | null {
  const usable = (variantId: string) => {
    const gift = run.config.gifts[variantId];
    if (!gift?.purchasable || gift.price === null) return null;
    if (gift.available !== null && gift.available < quantity) return null;
    return { variant: variantId, price: parseDecimal(gift.price) };
  };
  const chosen = ruleId === null ? undefined : run.ctx.selected_gift_variants[ruleId];
  if (customerChoice && chosen !== undefined && candidates.includes(chosen)) {
    const picked = usable(chosen);
    if (picked) return picked;
  }
  for (const variantId of candidates) {
    const picked = usable(variantId);
    if (picked) return picked;
  }
  return null;
}

/**
 * BR-F13-11: the gift line F15 added for a reward (same variant, `is_gift`) takes the gift
 * discount, 100 % of its own price, so its total is 0. Without one, the discount waits for it.
 */
function giftLineOf(run: Run, variantId: string): LineState | undefined {
  return run.lines.find(
    (state) => state.line.is_gift && state.line.variant_id === variantId && state.remaining > 0n,
  );
}

function bindGift(run: Run, variantId: string, quantity: number, price: bigint) {
  const held = giftLineOf(run, variantId);
  if (!held) {
    return { amount: price * BigInt(quantity), lineId: null, allocations: [], unitAmounts: [] };
  }
  const amount = held.remaining;
  held.orderDiscount += amount;
  held.remaining = 0n;
  const lineId = held.line.line_id;
  return {
    amount,
    lineId,
    allocations: [{ line_id: lineId, amount }],
    unitAmounts: [
      { line_id: lineId, units: held.line.quantity, unit_discount: held.catalogueUnit },
    ],
  };
}

function orderStage(run: Run) {
  const { ctx } = run;
  const candidates = run.config.promotions
    .filter((p) => classOf(p) === 'order')
    .sort(byPromotionOrder);
  for (const p of candidates) {
    const rule = p.rules[0];
    if (!rule) continue;
    if (!isLive(p, ctx.now)) {
      reason(run, p, 'NOT_LIVE', { detail: p.status });
      continue;
    }
    const rc = rule.channels[ctx.channel.id];
    if (!rc) {
      reason(run, p, 'NOT_IN_CHANNEL');
      continue;
    }
    const eligibleCustomer = customerEligible(p, ctx);
    if (!eligibleCustomer.ok) {
      reason(run, p, 'CUSTOMER_NOT_ELIGIBLE', { detail: eligibleCustomer.detail });
      continue;
    }
    if (p.is_code_gated && !codeAttached(run, p)) {
      reason(run, p, 'CODE_REQUIRED');
      continue;
    }
    const me: Combinable = { kind: 'promotion', id: p.id, cls: 'order', p };
    const eligible = run.lines.filter((state) => {
      if (lineExclusion(run, state, p, me) !== null) return false;
      return matches(run, state, rule.catalogue_predicate);
    });
    const basis = sum(eligible.map((state) => state.beforeOrder));
    if (rule.order_predicate) {
      const result = evaluatePredicate(rule.order_predicate, orderFacts(run, eligible, basis));
      if (result !== 'true') {
        reason(run, p, result === 'unknown' ? 'PREDICATE_PENDING' : 'PREDICATE_FALSE');
        continue;
      }
    }
    const blocker = conflict(run, me);
    if (blocker) {
      reason(run, p, 'NOT_COMBINABLE', { with: blocker.id });
      continue;
    }
    if (rule.reward_type === 'gift') {
      if (ctx.declined_gift_rule_ids.includes(rule.id)) {
        reason(run, p, 'GIFT_DECLINED');
        continue;
      }
      let variants = rule.gift_variant_ids;
      if (p.type === 'tiered') {
        const reached = tierFor(rc.tiers ?? [], basis);
        if (!reached) {
          reason(run, p, 'PREDICATE_FALSE', { detail: 'tier' });
          continue;
        }
        const tierGifts = (reached.tier as { gift_variant_ids?: string[] }).gift_variant_ids;
        if (tierGifts && tierGifts.length > 0) variants = tierGifts;
      }
      if (eligible.length === 0 && rule.catalogue_predicate !== null) {
        reason(run, p, 'NO_ELIGIBLE_ITEMS');
        continue;
      }
      const gift = pickGift(
        run,
        rule.id,
        variants,
        rule.gift_quantity,
        rule.gift_selection === 'customer_choice',
      );
      if (!gift) {
        reason(run, p, 'GIFT_UNAVAILABLE');
        continue;
      }
      const bound = bindGift(run, gift.variant, rule.gift_quantity, gift.price);
      const amount = bound.amount;
      const id = nextId(run);
      run.applied.push({
        id,
        scope: 'line',
        line_id: bound.lineId,
        source: 'promotion',
        source_id: p.id,
        promotion_rule_id: rule.id,
        voucher_code: null,
        voucher_code_id: null,
        name: nameOf(p, ctx.locale),
        reason: 'gift_reward',
        value_type: 'percentage',
        value: '100',
        amount,
        currency: ctx.channel.currency,
        allocations: bound.allocations,
        discount_class: 'order',
        promotion_type: p.type,
        quantity_affected: rule.gift_quantity,
        application_count: null,
        is_gift_reward: true,
        unit_amounts: bound.unitAmounts,
      });
      run.gifts.push({
        discount_id: id,
        source: 'promotion',
        source_id: p.id,
        promotion_rule_id: rule.id,
        variant_id: gift.variant,
        quantity: rule.gift_quantity,
      });
      run.cart.push(me);
      markApplied(run, `p:${p.id}`, promotionSource(p), amount);
      continue;
    }
    if (eligible.length === 0) {
      reason(run, p, 'NO_ELIGIBLE_ITEMS');
      continue;
    }
    let valueType = rule.reward_value_type ?? 'percentage';
    let value: bigint | null;
    let valueText: string;
    let applicationCount: number | null = null;
    if (p.type === 'tiered') {
      const reached = tierFor(rc.tiers ?? [], basis);
      if (!reached) {
        reason(run, p, 'PREDICATE_FALSE', { detail: 'tier' });
        continue;
      }
      const tier = reached.tier;
      valueType = tier.value_type ?? valueType;
      value = parseDecimal(tier.value);
      valueText = tier.value;
      applicationCount = reached.index;
    } else {
      valueText = rc.reward_value ?? rule.reward_value ?? '0';
      value = units(rc.reward_value ?? rule.reward_value);
    }
    if (value === null) {
      reason(run, p, 'ZERO_DISCOUNT');
      continue;
    }
    const base = sum(eligible.map((state) => state.remaining));
    let amount = discountAmount(valueType, value, base, run.decimals);
    const cap = units(rc.max_discount_amount);
    if (cap !== null && amount > cap) {
      amount = cap;
      reason(run, p, 'CAPPED', { detail: 'max_discount_amount' });
    }
    const budget = budgetCap(p, ctx.channel.id, amount);
    if (budget.reason) reason(run, p, budget.reason);
    amount = budget.amount;
    if (amount === 0n) {
      reason(run, p, 'ZERO_DISCOUNT');
      continue;
    }
    applyOrderAmount(run, eligible, amount, {
      source: 'promotion',
      source_id: p.id,
      promotion_rule_id: rule.id,
      voucher_code: null,
      voucher_code_id: null,
      name: nameOf(p, ctx.locale),
      reason: p.type === 'tiered' ? 'spend_tier' : 'order_promotion',
      value_type: valueType,
      value: valueText,
      currency: ctx.channel.currency,
      discount_class: 'order',
      promotion_type: p.type,
      quantity_affected: null,
      application_count: applicationCount,
      is_gift_reward: false,
      unit_amounts: [],
    });
    run.cart.push(me);
    markApplied(run, `p:${p.id}`, promotionSource(p), amount);
  }
}

function voucherStage(run: Run) {
  const { ctx } = run;
  const attached = run.config.vouchers.map((lookup, index) => ({ lookup, index }));
  attached.sort(
    (a, b) =>
      (b.lookup.voucher?.priority ?? 0) - (a.lookup.voucher?.priority ?? 0) || a.index - b.index,
  );
  const states = new Map<number, CodeState>();
  for (const { lookup, index } of attached) {
    const v = lookup.voucher;
    const state: CodeState = {
      code: lookup.code,
      status: 'applied',
      error_code: null,
      params: {},
    };
    states.set(index, state);
    const source = {
      type: 'voucher' as const,
      id: v?.id ?? lookup.code,
      name: v?.name ?? lookup.code,
      type_of: v?.type ?? 'unknown',
    };
    if (!v) {
      state.status = 'invalid';
      state.error_code = lookup.error ?? 'VOUCHER_NOT_FOUND';
      continue;
    }
    const me: Combinable = { kind: 'voucher', id: v.id, cls: 'voucher', v };
    // A voucher of type promotion only unlocks its promotion (BR-F13-31); shipping waits for step 5.
    if (v.type === 'promotion') continue;
    const blocker = conflict(run, me);
    if (blocker) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NOT_COMBINABLE';
      traceOf(run, `v:${v.code_id}`, source)?.reasons.push({
        code: 'NOT_COMBINABLE',
        with: blocker.id,
      });
      continue;
    }
    if (v.type === 'shipping') {
      run.shippingCandidates.push(v);
      run.cart.push(me);
      continue;
    }
    const eligible = run.lines.filter(
      (line) => lineExclusion(run, line, v, me) === null && matches(run, line, v.applicability),
    );
    const basis = sum(eligible.map((line) => line.beforeOrder));
    const minSpent = units(v.min_spent_amount);
    if (eligible.length === 0) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NO_ELIGIBLE_ITEMS';
      continue;
    }
    if (minSpent !== null && basis < minSpent) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_MIN_SPEND_NOT_REACHED';
      state.params = { missing_amount: formatAmount(minSpent - basis, run.decimals) };
      continue;
    }
    const quantity = eligible.reduce((acc, line) => acc + line.line.quantity, 0);
    if (v.min_quantity !== null && quantity < v.min_quantity) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_MIN_QUANTITY_NOT_REACHED';
      state.params = { missing_quantity: String(v.min_quantity - quantity) };
      continue;
    }
    if (v.type === 'free_gift') {
      const gift = pickGift(run, null, v.gift_variant_ids, v.gift_quantity, false);
      if (!gift) {
        state.status = 'inactive';
        state.error_code = 'VOUCHER_GIFT_UNAVAILABLE';
        continue;
      }
      const bound = bindGift(run, gift.variant, v.gift_quantity, gift.price);
      const amount = bound.amount;
      const id = nextId(run);
      run.applied.push({
        id,
        scope: 'line',
        line_id: bound.lineId,
        source: 'voucher',
        source_id: v.id,
        promotion_rule_id: null,
        voucher_code: v.code,
        voucher_code_id: v.code_id,
        name: v.name,
        reason: 'gift_reward',
        value_type: 'percentage',
        value: '100',
        amount,
        currency: ctx.channel.currency,
        allocations: bound.allocations,
        discount_class: 'order',
        promotion_type: null,
        quantity_affected: v.gift_quantity,
        application_count: null,
        is_gift_reward: true,
        unit_amounts: bound.unitAmounts,
      });
      run.gifts.push({
        discount_id: id,
        source: 'voucher',
        source_id: v.id,
        promotion_rule_id: null,
        variant_id: gift.variant,
        quantity: v.gift_quantity,
      });
      run.cart.push(me);
      markApplied(run, `v:${v.code_id}`, source, amount);
      continue;
    }
    const value = units(v.reward_value);
    const valueType = v.reward_value_type ?? 'percentage';
    if (value === null) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NOT_AVAILABLE_IN_CHANNEL';
      continue;
    }
    let amount: bigint;
    let perLine: Map<LineState, bigint> | null = null;
    const unitAmounts: AppliedDiscount['unit_amounts'] = [];
    if (v.type === 'specific_items' && v.item_application !== 'eligible_subtotal') {
      // Units most expensive first (each_unit, up to max_discounted_units) or the single cheapest.
      const unitsList = eligible
        .flatMap((line) =>
          Array.from({ length: line.line.quantity }, () => ({
            line,
            price: line.remaining / BigInt(line.line.quantity),
          })),
        )
        .sort(
          (a, b) =>
            (a.price === b.price ? 0 : a.price > b.price ? -1 : 1) ||
            byLineOrder(a.line.line, b.line.line),
        );
      const chosen =
        v.item_application === 'cheapest_unit'
          ? unitsList.slice(-1)
          : unitsList.slice(0, v.max_discounted_units ?? unitsList.length);
      perLine = new Map();
      for (const unit of chosen) {
        const d = discountAmount(valueType, value, unit.price, run.decimals);
        perLine.set(unit.line, (perLine.get(unit.line) ?? 0n) + d);
      }
      for (const [line, total] of perLine) {
        const capped = min(total, line.remaining);
        perLine.set(line, capped);
        const count = chosen.filter((unit) => unit.line === line).length;
        unitAmounts.push({
          line_id: line.line.line_id,
          units: count,
          unit_discount: capped / BigInt(count),
        });
      }
      amount = sum([...perLine.values()]);
    } else {
      const base = sum(eligible.map((line) => line.remaining));
      amount = discountAmount(valueType, value, base, run.decimals);
    }
    const cap = units(v.max_discount_amount);
    if (cap !== null && amount > cap) {
      amount = cap;
      perLine = null;
    }
    const budget = budgetCap(v, ctx.channel.id, amount);
    if (budget.amount !== amount) perLine = null;
    amount = budget.amount;
    if (amount === 0n) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NO_DISCOUNT';
      continue;
    }
    const record = {
      source: 'voucher' as const,
      source_id: v.id,
      promotion_rule_id: null,
      voucher_code: v.code,
      voucher_code_id: v.code_id,
      name: v.name,
      reason: 'voucher',
      value_type: valueType,
      value: v.reward_value ?? '0',
      currency: ctx.channel.currency,
      discount_class: 'order' as const,
      promotion_type: null,
      quantity_affected: null,
      application_count: null,
      is_gift_reward: false,
      unit_amounts: unitAmounts,
    };
    if (perLine) {
      const ordered = [...perLine.entries()].sort((a, b) => byLineOrder(a[0].line, b[0].line));
      const allocations: AppliedDiscount['allocations'] = [];
      for (const [line, share] of ordered) {
        if (share === 0n) continue;
        line.remaining -= share;
        line.orderDiscount += share;
        allocations.push({ line_id: line.line.line_id, amount: share });
      }
      run.applied.push({
        ...record,
        id: nextId(run),
        scope: 'order',
        line_id: null,
        amount,
        allocations,
      });
    } else {
      applyOrderAmount(run, eligible, amount, record);
    }
    run.cart.push(me);
    markApplied(run, `v:${v.code_id}`, source, amount);
  }
  run.codes = run.config.vouchers.map(
    (lookup, index) =>
      states.get(index) ?? {
        code: lookup.code,
        status: 'invalid',
        error_code: 'VOUCHER_NOT_FOUND',
        params: {},
      },
  );
}

function loyaltyStage(run: Run) {
  const { ctx } = run;
  for (const reward of ctx.loyalty_discounts) {
    const me: Combinable = {
      kind: 'loyalty',
      id: reward.loyalty_redemption_id,
      cls: 'voucher',
      combinesWithVouchers: reward.combines_with_vouchers,
    };
    const source = {
      type: 'loyalty' as const,
      id: reward.loyalty_redemption_id,
      name: reward.name,
      type_of: 'loyalty',
    };
    const blocker = conflict(run, me);
    if (blocker) {
      traceOf(run, `l:${reward.loyalty_redemption_id}`, source)?.reasons.push({
        code: 'NOT_COMBINABLE',
        with: blocker.id,
      });
      continue;
    }
    const eligible = run.lines.filter(
      (line) =>
        lineExclusion(
          run,
          line,
          { exclude_discounted_items: false, exclude_price_list_items: false },
          me,
        ) === null,
    );
    const base = sum(eligible.map((line) => line.remaining));
    const amount = discountAmount(
      reward.value_type,
      parseDecimal(reward.value),
      base,
      run.decimals,
    );
    if (amount === 0n) continue;
    applyOrderAmount(run, eligible, amount, {
      source: 'loyalty',
      source_id: reward.loyalty_redemption_id,
      promotion_rule_id: null,
      voucher_code: null,
      voucher_code_id: null,
      name: reward.name,
      reason: 'loyalty_reward',
      value_type: reward.value_type,
      value: reward.value,
      currency: ctx.channel.currency,
      discount_class: 'order',
      promotion_type: null,
      quantity_affected: null,
      application_count: null,
      is_gift_reward: false,
      unit_amounts: [],
    });
    run.cart.push(me);
    markApplied(run, `l:${reward.loyalty_redemption_id}`, source, amount);
  }
}

// ---------------------------------------------------------------------------------------------
// Determinism (§8.1.4)

/** JSON with object keys sorted at every level (the canonical form that is hashed). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function inputHash(ctx: EngineContext, configVersion: string): string {
  // Options (trace) do not change the result, so they are not hashed.
  const rest: Partial<EngineContext> = { ...ctx };
  delete rest.options;
  return `sha256:${sha256(canonicalJson(rest) + configVersion)}`;
}

const formatAmount = (amount: bigint, decimals: number) => {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / 10_000n;
  const fraction = (abs % 10_000n).toString().padStart(4, '0').slice(0, decimals);
  return `${negative ? '-' : ''}${whole.toString()}${decimals > 0 ? `.${fraction}` : ''}`;
};

// ---------------------------------------------------------------------------------------------
// Entry points (§8.1)

/** `evaluate_items_and_order`: steps 2, 3 and 4 of 01 §6.3. */
export function evaluateItemsAndOrder(ctx: EngineContext, config: DiscountConfig): EngineResult {
  const lines = [...ctx.lines].sort(byLineOrder).map((line): LineState => {
    const base = parseDecimal(line.base_unit_price);
    const facts = config.facts[line.variant_id];
    const priceList = line.price_source === 'price_list' ? (line.price_list ?? null) : null;
    // §8.6.4: with a reported list reduction, step 2 starts from the list price.
    const preCatalogue =
      priceList?.report_as_discount === true
        ? min(base, parseDecimal(priceList.list_unit_price))
        : base;
    return {
      line,
      active: !line.is_gift && line.bundle_parent_line_id === null,
      isGiftCard: facts?.product_kind === 'gift_card',
      base,
      priceSource: line.price_source,
      priceList,
      preCatalogue,
      catalogueUnit: preCatalogue,
      catalogue: null,
      catalogueDiscountId: null,
      lineOffer: 0n,
      orderDiscount: 0n,
      remaining: 0n,
      beforeOrder: 0n,
    };
  });
  const run: Run = {
    ctx,
    config,
    decimals: ctx.channel.decimals,
    lines,
    applied: [],
    cart: [],
    gifts: [],
    codes: [],
    trace: new Map(),
    shippingCandidates: [],
  };
  catalogueStage(run);
  for (const state of lines) {
    // Step 3 (line offers, F13.6) reduces `remaining` by `lineOffer`. Gift lines keep their price
    // here; their gift discount prices them at zero and they take no part in bases (BR-F13-11).
    state.beforeOrder = state.catalogueUnit * BigInt(state.line.quantity) - state.lineOffer;
    state.remaining = state.beforeOrder;
  }
  orderStage(run);
  voucherStage(run);
  loyaltyStage(run);
  const lineResults: LineResult[] = lines.map((state) => ({
    line_id: state.line.line_id,
    price_source: state.priceSource,
    base_unit_price: state.base,
    catalogue_unit_price: state.catalogueUnit,
    catalogue_discount_id: state.catalogueDiscountId,
    line_offer_amount: state.lineOffer,
    order_discount_amount: state.orderDiscount,
    subtotal_before_order: state.beforeOrder,
    total: state.remaining,
    units_consumed_by: [],
  }));
  const reservations: EngineResult['reservations_required'] = [];
  for (const applied of run.applied) {
    if (applied.source === 'promotion' && applied.source_id) {
      const p = config.promotions.find((entry) => entry.id === applied.source_id);
      if (
        p &&
        (p.max_redemptions !== null ||
          p.max_redemptions_per_customer !== null ||
          p.first_order_only ||
          Object.keys(p.budget_amounts).length > 0)
      ) {
        const existing = reservations.find(
          (entry) => entry.kind === 'promotion' && entry.id === p.id,
        );
        if (existing) existing.amount += applied.amount;
        else reservations.push({ kind: 'promotion', id: p.id, amount: applied.amount });
      }
    }
    if (applied.source === 'voucher' && applied.voucher_code_id) {
      reservations.push({
        kind: 'voucher_code',
        id: applied.voucher_code_id,
        amount: applied.amount,
      });
    }
  }
  for (const lookup of config.vouchers) {
    const v = lookup.voucher;
    if (v && (v.type === 'promotion' || v.type === 'shipping')) {
      if (!reservations.some((entry) => entry.id === v.code_id)) {
        reservations.push({ kind: 'voucher_code', id: v.code_id, amount: 0n });
      }
    }
  }
  return {
    config_version: config.version,
    input_hash: inputHash(ctx, config.version),
    currency: ctx.channel.currency,
    decimals: ctx.channel.decimals,
    lines: lineResults,
    applied_discounts: run.applied,
    gift_lines: run.gifts,
    discounted_subtotal: sum(lines.filter((state) => state.active).map((state) => state.remaining)),
    shipping_discount: null,
    voucher_code_states: run.codes,
    reservations_required: reservations,
    trace: ctx.options.trace ? [...run.trace.values()] : null,
  };
}

/**
 * `evaluate_shipping` (§8.1, 01 §6.3 step 5, BR-F13-16, F13.7): the single best shipping discount
 * among shipping promotions, spend tiers with a shipping reward and attached shipping vouchers that
 * are compatible with what step 4 applied. Returns the first result with `shipping_discount` set.
 */
export function evaluateShipping(
  ctx: EngineContext,
  config: DiscountConfig,
  r1: EngineResult,
  shippingPrice: string,
): EngineResult {
  const price = parseDecimal(shippingPrice);
  const decimals = ctx.channel.decimals;
  const trace = new Map<string, TraceCandidate>(
    (r1.trace ?? []).map((entry) => [`${entry.source.type}:${entry.source.id}`, entry]),
  );
  const note = (
    p: { id: string; name: string },
    typeOf: string,
    kind: 'promotion' | 'voucher',
    code: ReasonCode,
    extra: Omit<TraceReason, 'code'> = {},
  ) => {
    if (!ctx.options.trace) return;
    const key = `${kind}:${p.id}`;
    const entry = trace.get(key) ?? {
      source: { type: kind, id: p.id, name: p.name, type_of: typeOf },
      status: 'not_applied' as const,
      amount: null,
      reasons: [],
    };
    entry.reasons.push({ code, ...extra });
    trace.set(key, entry);
  };
  // What step 4 applied, for the combinability checks (cart-scoped classes, §8.7 rule 2).
  const cart: Combinable[] = [];
  for (const applied of r1.applied_discounts) {
    if (applied.discount_class === 'catalogue' || applied.discount_class === 'line') continue;
    if (applied.source === 'promotion' && applied.source_id) {
      const p = config.promotions.find((entry) => entry.id === applied.source_id);
      if (p && !cart.some((entry) => entry.id === p.id))
        cart.push({ kind: 'promotion', id: p.id, cls: classOf(p), p });
    } else if (applied.source === 'voucher' && applied.source_id) {
      const v = config.vouchers.find((lookup) => lookup.voucher?.id === applied.source_id)?.voucher;
      if (v && !cart.some((entry) => entry.id === v.id))
        cart.push({ kind: 'voucher', id: v.id, cls: 'voucher', v });
    } else if (applied.source === 'loyalty' && applied.source_id) {
      cart.push({
        kind: 'loyalty',
        id: applied.source_id,
        cls: 'voucher',
        combinesWithVouchers: false,
      });
    }
  }
  const catalogueApplied: Combinable[] = [];
  for (const applied of r1.applied_discounts) {
    if (applied.discount_class !== 'catalogue' || !applied.source_id) continue;
    const p = config.promotions.find((entry) => entry.id === applied.source_id);
    if (p && !catalogueApplied.some((entry) => entry.id === p.id)) {
      catalogueApplied.push({ kind: 'promotion', id: p.id, cls: 'catalogue', p });
    }
  }
  const lineById = new Map(r1.lines.map((line) => [line.line_id, line]));
  const ctxLines = [...ctx.lines].sort(byLineOrder);
  const methodId = ctx.shipping?.method_id ?? null;
  const country = ctx.shipping?.country ?? null;
  type Candidate = {
    amount: bigint;
    priority: number;
    created: number;
    id: string;
    make: () => AppliedDiscount;
    codeId?: string;
    key: string;
  };
  const candidates: Candidate[] = [];
  const shippingAmount = (valueType: RewardValueType, value: bigint) =>
    min(price, discountAmount(valueType, value, price, decimals));

  // A minimal run over step-4 totals, for predicates and unit eligibility of shipping candidates.
  const states: LineState[] = ctxLines.map((line) => {
    const result = lineById.get(line.line_id);
    const facts = config.facts[line.variant_id];
    const catalogueId = r1.applied_discounts.find(
      (entry) => entry.id === result?.catalogue_discount_id,
    )?.source_id;
    return {
      line,
      active: !line.is_gift && line.bundle_parent_line_id === null,
      isGiftCard: facts?.product_kind === 'gift_card',
      base: result?.base_unit_price ?? parseDecimal(line.base_unit_price),
      priceSource: result?.price_source ?? line.price_source,
      priceList:
        (result?.price_source ?? line.price_source) === 'price_list'
          ? (line.price_list ?? null)
          : null,
      preCatalogue: result?.base_unit_price ?? parseDecimal(line.base_unit_price),
      catalogueUnit: result?.catalogue_unit_price ?? parseDecimal(line.base_unit_price),
      catalogue: catalogueApplied.find((entry) => entry.id === catalogueId) ?? null,
      catalogueDiscountId: result?.catalogue_discount_id ?? null,
      lineOffer: result?.line_offer_amount ?? 0n,
      orderDiscount: result?.order_discount_amount ?? 0n,
      remaining: result?.total ?? 0n,
      beforeOrder: result?.subtotal_before_order ?? 0n,
    };
  });
  const run: Run = {
    ctx,
    config,
    decimals,
    lines: states,
    applied: [],
    cart,
    gifts: [],
    codes: [],
    trace: new Map(),
    shippingCandidates: [],
  };

  if (price > 0n) {
    for (const p of [...config.promotions].sort(byPromotionOrder)) {
      if (classOf(p) !== 'shipping') continue;
      const rule = p.rules[0];
      if (!rule) continue;
      const rc = rule.channels[ctx.channel.id];
      const typeOf = p.type;
      if (!isLive(p, ctx.now)) {
        note(p, typeOf, 'promotion', 'NOT_LIVE');
        continue;
      }
      if (!rc) {
        note(p, typeOf, 'promotion', 'NOT_IN_CHANNEL');
        continue;
      }
      const eligibleCustomer = customerEligible(p, ctx);
      if (!eligibleCustomer.ok) {
        note(p, typeOf, 'promotion', 'CUSTOMER_NOT_ELIGIBLE', { detail: eligibleCustomer.detail });
        continue;
      }
      if (
        p.is_code_gated &&
        !config.vouchers.some(
          (lookup) => lookup.voucher?.type === 'promotion' && lookup.voucher.promotion_id === p.id,
        )
      ) {
        note(p, typeOf, 'promotion', 'CODE_REQUIRED');
        continue;
      }
      const me: Combinable = { kind: 'promotion', id: p.id, cls: 'shipping', p };
      if (
        rule.shipping_method_ids.length > 0 &&
        (methodId === null || !rule.shipping_method_ids.includes(methodId))
      ) {
        note(p, typeOf, 'promotion', 'SHIPPING_METHOD_MISMATCH');
        continue;
      }
      if (
        rule.shipping_country_codes.length > 0 &&
        (country === null || !rule.shipping_country_codes.includes(country))
      ) {
        note(p, typeOf, 'promotion', 'SHIPPING_COUNTRY_MISMATCH');
        continue;
      }
      const eligible = states.filter(
        (state) =>
          lineExclusion(run, state, p, me) === null &&
          matches(run, state, rule.catalogue_predicate),
      );
      const basis = sum(eligible.map((state) => state.beforeOrder));
      if (rule.order_predicate) {
        const result = evaluatePredicate(rule.order_predicate, orderFacts(run, eligible, basis));
        if (result !== 'true') {
          note(
            p,
            typeOf,
            'promotion',
            result === 'unknown' ? 'PREDICATE_PENDING' : 'PREDICATE_FALSE',
          );
          continue;
        }
      }
      const blocker = cart.find((other) => !compatible(me, other));
      if (blocker) {
        note(p, typeOf, 'promotion', 'NOT_COMBINABLE', { with: blocker.id });
        continue;
      }
      let valueType: RewardValueType = rule.reward_value_type ?? 'percentage';
      let valueText = rc.reward_value ?? rule.reward_value ?? '0';
      let applicationCount: number | null = null;
      if (p.type === 'tiered') {
        const reached = tierFor(rc.tiers ?? [], basis);
        if (!reached) {
          note(p, typeOf, 'promotion', 'PREDICATE_FALSE', { detail: 'tier' });
          continue;
        }
        const tier = reached.tier;
        valueType = tier.value_type ?? valueType;
        valueText = tier.value;
        applicationCount = reached.index;
      }
      let amount = shippingAmount(valueType, parseDecimal(valueText));
      const cap = units(rc.max_discount_amount);
      if (cap !== null && amount > cap) amount = cap;
      amount = budgetCap(p, ctx.channel.id, amount).amount;
      if (amount === 0n) {
        note(p, typeOf, 'promotion', 'ZERO_DISCOUNT');
        continue;
      }
      const finalAmount = amount;
      candidates.push({
        amount,
        priority: p.priority,
        created: p.created_at.getTime(),
        id: p.id,
        key: `promotion:${p.id}`,
        make: () => ({
          id: '',
          scope: 'shipping',
          line_id: null,
          source: 'promotion',
          source_id: p.id,
          promotion_rule_id: rule.id,
          voucher_code: null,
          voucher_code_id: null,
          name: nameOf(p, ctx.locale),
          reason: 'shipping_promotion',
          value_type: valueType,
          value: valueText,
          amount: finalAmount,
          currency: ctx.channel.currency,
          allocations: [],
          discount_class: 'shipping',
          promotion_type: p.type,
          quantity_affected: null,
          application_count: applicationCount,
          is_gift_reward: false,
          unit_amounts: [],
        }),
      });
    }
    for (const lookup of config.vouchers) {
      const v = lookup.voucher;
      if (v?.type !== 'shipping') continue;
      const state = r1.voucher_code_states.find((entry) => entry.code === lookup.code);
      if (state?.status !== 'applied') continue;
      const me: Combinable = { kind: 'voucher', id: v.id, cls: 'voucher', v };
      const others = cart.filter((entry) => entry.id !== v.id);
      if (others.some((other) => !compatible(me, other))) continue;
      if (
        v.shipping_method_ids.length > 0 &&
        (methodId === null || !v.shipping_method_ids.includes(methodId))
      )
        continue;
      if (
        v.shipping_country_codes.length > 0 &&
        (country === null || !v.shipping_country_codes.includes(country))
      )
        continue;
      const value = units(v.reward_value) ?? parseDecimal('100');
      let amount = shippingAmount(v.reward_value_type ?? 'percentage', value);
      const cap = units(v.max_discount_amount);
      if (cap !== null && amount > cap) amount = cap;
      if (amount === 0n) continue;
      const finalAmount = amount;
      candidates.push({
        amount,
        priority: v.priority,
        created: 0,
        id: v.id,
        codeId: v.code_id,
        key: `voucher:${v.id}`,
        make: () => ({
          id: '',
          scope: 'shipping',
          line_id: null,
          source: 'voucher',
          source_id: v.id,
          promotion_rule_id: null,
          voucher_code: v.code,
          voucher_code_id: v.code_id,
          name: v.name,
          reason: 'shipping_voucher',
          value_type: v.reward_value_type ?? 'percentage',
          value: v.reward_value ?? '100',
          amount: finalAmount,
          currency: ctx.channel.currency,
          allocations: [],
          discount_class: 'shipping',
          promotion_type: null,
          quantity_affected: null,
          application_count: null,
          is_gift_reward: false,
          unit_amounts: [],
        }),
      });
    }
  }
  // BR-F13-16: the greatest discount; ties by priority, then the oldest.
  candidates.sort(
    (a, b) =>
      (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1) ||
      b.priority - a.priority ||
      a.created - b.created ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const winner = candidates[0];
  let shipping: AppliedDiscount | null = null;
  if (winner) {
    shipping = { ...winner.make(), id: `ad_${String(r1.applied_discounts.length + 1)}` };
    if (ctx.options.trace) {
      const entry = trace.get(winner.key);
      if (entry) {
        entry.status = 'applied';
        entry.amount = winner.amount;
      } else {
        const [kind, id] = winner.key.split(':') as ['promotion' | 'voucher', string];
        trace.set(winner.key, {
          source: {
            type: kind,
            id,
            name: shipping.name,
            type_of: shipping.promotion_type ?? 'shipping',
          },
          status: 'applied',
          amount: winner.amount,
          reasons: [],
        });
      }
      for (const loser of candidates.slice(1)) {
        const [kind, id] = loser.key.split(':') as ['promotion' | 'voucher', string];
        const entry = trace.get(loser.key) ?? {
          source: { type: kind, id, name: id, type_of: 'shipping' },
          status: 'not_applied' as const,
          amount: null,
          reasons: [],
        };
        entry.reasons.push({ code: 'LOST_TO_BETTER_SHIPPING', with: winner.id });
        trace.set(loser.key, entry);
      }
    }
  }
  // An attached shipping voucher that did not win is kept inactive (cart-dependent, BR-F13-27).
  const codes = r1.voucher_code_states.map((state) => {
    const lookup = config.vouchers.find((entry) => entry.code === state.code);
    if (lookup?.voucher?.type !== 'shipping' || state.status !== 'applied') return state;
    if (winner?.codeId === lookup.voucher.code_id) return state;
    return {
      ...state,
      status: 'inactive' as const,
      error_code: price === 0n ? 'VOUCHER_NO_DISCOUNT' : 'VOUCHER_SHIPPING_NOT_APPLICABLE',
    };
  });
  return {
    ...r1,
    shipping_discount: shipping,
    voucher_code_states: codes,
    trace: ctx.options.trace ? [...trace.values()] : null,
  };
}
