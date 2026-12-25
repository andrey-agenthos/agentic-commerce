import { createHash } from 'node:crypto';
import { catalogueFacts } from '../facts.js';
import { allocate, max, min, parseDecimal, percentOf, sum, units } from '../money.js';
import { evaluatePredicate, type Facts, type PredicateNode, type Tri } from '../predicate.js';
import {
  buildInstances,
  bySelection,
  instanceRewards,
  matchGroups,
  maxInstances,
  selectionOrder,
  spreadUnits,
  unitDiscount,
  type MatchGroup,
  type Slot,
} from './line-offers.js';
import type {
  AppliedDiscount,
  CodeState,
  DiscountClass,
  DiscountConfig,
  EngineContext,
  EngineLine,
  EngineResult,
  Gap,
  GiftLine,
  GroupConfig,
  LineResult,
  PriceListProvenance,
  PromotionConfig,
  ReasonCode,
  RewardValueType,
  RuleChannelConfig,
  RuleConfig,
  Scenario,
  Tier,
  TraceCandidate,
  TraceReason,
  VoucherConfig,
} from './types.js';

// F13 §8.1 – §8.7 the discount engine (slices F13.5 – F13.8): step 2 catalogue promotions (best
// price per unit), step 3 line offers on a unit pool (BXGY, bundles, quantity tiers; matching in
// line-offers.ts), step 4 order promotions, spend tiers, vouchers and loyalty discounts with the
// 01 §6.1 allocation, and step 5 shipping discounts; gift rewards; customer eligibility,
// redemption limits and budgets (soft, §8.6.6), the combinability matrix, the voucher-versus-order
// "best for customer" choice and exclusive scenarios (§8.7). Pure: the same context and
// configuration give byte-identical results (AC-F13-42). Near-miss gaps (§8.13, F13.11) are
// collected when `options.hints`.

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
  /** §8.5.1 units still in the unit pool of step 3. */
  pool: number;
  /** Units line offers bound (§8.5): by which discount, in which role, with what discount. */
  consumed: Consumption[];
};

/** Units of a line one line offer consumed (§8.5.1, `units_consumed_by`). */
type Consumption = {
  discountId: string;
  by: Combinable;
  units: number;
  role: string;
  /** The discount those units got (0 for qualifiers). */
  amount: bigint;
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
  /** Promotions left out of this run (replaced by a voucher, §8.7 rule 3). */
  suppressed: ReadonlySet<string>;
  /** Attached codes (by index) that cannot apply in this scenario (§8.7 rule 4). */
  blockedCodes: ReadonlySet<number>;
  /** Attached code index → the applied discounts it was not combinable with. */
  voucherBlockers: Map<number, Combinable[]>;
  /** §8.13 near-miss gaps (F13.11) when `options.hints`. */
  gaps: Gap[];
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
  ...(p.simulated_status ? { simulated_status: p.simulated_status } : {}),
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
// Near-miss gaps (§8.13, F13.11)

const templateOf = (p: PromotionConfig, locale: string | null) =>
  (locale
    ? (p.near_miss_templates[locale] ?? p.near_miss_templates[locale.split('-')[0] ?? ''])
    : undefined) ??
  p.near_miss_template ??
  null;

/** The one leaf of `node` that keeps it from holding, when it is a threshold the cart can reach. */
function gapLeaf(node: PredicateNode, facts: Facts): PredicateNode | null {
  const children = Array.isArray(node['and']) ? (node['and'] as PredicateNode[]) : [node];
  const failing = children.filter((child) => evaluatePredicate(child, facts) !== 'true');
  if (failing.length !== 1) return null;
  const [leaf] = failing;
  if (!leaf || evaluatePredicate(leaf, facts) !== 'false') return null;
  const field = leaf['field'];
  const op = leaf['op'];
  if ((field !== 'subtotal' && field !== 'total_quantity') || (op !== 'gte' && op !== 'gt')) {
    return null;
  }
  return leaf;
}

/**
 * §8.13 `extract_gap` for an order predicate: `AND(all other leaves true, exactly one gap leaf)`
 * where the gap leaf is `subtotal gte|gt X` or `total_quantity gte|gt N`.
 */
function predicateGap(
  run: Run,
  node: PredicateNode,
  facts: Facts,
  basis: bigint,
): Pick<Gap, 'kind' | 'threshold' | 'current' | 'missing'> | null {
  const leaf = gapLeaf(node, facts);
  if (!leaf) return null;
  const strict = leaf['op'] === 'gt';
  if (leaf['field'] === 'subtotal') {
    const map = (leaf['value'] as { by_currency?: Record<string, unknown> } | null)?.by_currency;
    const target = map?.[run.ctx.channel.currency];
    if (typeof target !== 'string' && typeof target !== 'number') return null;
    const threshold = parseDecimal(String(target));
    // `gt` needs one minor unit more than the threshold.
    const minor = 10n ** BigInt(4 - run.decimals);
    const missing = threshold - basis + (strict ? minor : 0n);
    return missing > 0n ? { kind: 'subtotal_threshold', threshold, current: basis, missing } : null;
  }
  const current = facts.get('total_quantity', leaf);
  if (typeof current !== 'number') return null;
  const threshold = BigInt(Number(leaf['value']));
  const missing = threshold - BigInt(current) + (strict ? 1n : 0n);
  return missing > 0n
    ? { kind: 'quantity_threshold', threshold, current: BigInt(current), missing }
    : null;
}

/** An order promotion's near-miss gap, recorded when hints are on and the promotion allows them. */
function promotionGap(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  gap: Pick<Gap, 'kind' | 'threshold' | 'current' | 'missing'>,
  reward: Gap['reward'],
) {
  if (!run.ctx.options.hints || !p.near_miss_enabled) return;
  run.gaps.push({
    ...gap,
    source: { type: 'promotion', id: p.id, rule_id: rule.id, voucher_code: null },
    name: nameOf(p, run.ctx.locale),
    template: templateOf(p, run.ctx.locale),
    reward,
  });
}

/** The reward a promotion's rule gives at a basis, for the hint preview. */
function rewardPreview(
  run: Run,
  valueType: RewardValueType,
  value: string,
  basis: bigint,
): Gap['reward'] {
  const parsed = parseDecimal(value);
  const estimated =
    valueType === 'fixed'
      ? parsed
      : valueType === 'percentage'
        ? percentOf(basis, parsed, run.decimals)
        : null;
  return { value_type: valueType, value, estimated };
}

/** §8.13: an attached code waiting for its minimum spend or quantity. */
function voucherGap(
  run: Run,
  v: VoucherConfig,
  gap: Pick<Gap, 'kind' | 'threshold' | 'current' | 'missing'>,
) {
  if (!run.ctx.options.hints) return;
  const value = v.reward_value;
  const valueType = v.reward_value_type ?? 'percentage';
  run.gaps.push({
    ...gap,
    source: { type: 'voucher', id: v.id, rule_id: null, voucher_code: v.code },
    name: v.name,
    template: null,
    reward:
      value === null || v.type === 'free_gift' || v.type === 'shipping'
        ? null
        : rewardPreview(
            run,
            valueType,
            value,
            gap.kind === 'subtotal_threshold' ? gap.threshold : gap.current,
          ),
  });
}

/** §8.13 tiered: the next tier above the basis (also when a lower tier applies). */
function tierGap(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  tiers: readonly Tier[],
  basis: bigint,
) {
  if (rule.tier_basis === 'quantity') return;
  const next = [...tiers]
    .sort((a, b) => (parseDecimal(a.threshold) < parseDecimal(b.threshold) ? -1 : 1))
    .find((tier) => parseDecimal(tier.threshold) > basis);
  if (!next) return;
  const threshold = parseDecimal(next.threshold);
  promotionGap(
    run,
    p,
    rule,
    { kind: 'subtotal_threshold', threshold, current: basis, missing: threshold - basis },
    rewardPreview(
      run,
      next.value_type ?? rule.reward_value_type ?? 'percentage',
      next.value,
      threshold,
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Eligibility (§8.3, §8.6; limits and redemption counts join with F13.8)

type Eligible = { ok: true } | { ok: false; detail: string };

export function customerEligible(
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
    (lookup, index) =>
      !run.blockedCodes.has(index) &&
      lookup.voucher?.type === 'promotion' &&
      lookup.voucher.promotion_id === p.id,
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
// Limits and budget (BR-F13-18 – BR-F13-21, §8.6.6): soft at evaluation, hard at commit (§8.16)

/** The live usage of `key` (`p:<id>`, `v:<id>`, `c:<id>`); unused when the loader has none. */
const usageOf = (run: { config: DiscountConfig }, key: string) =>
  run.config.usage[key] ?? { count: 0, customer_count: null, reserved: {} };

/** Total and per-customer redemption limits of a promotion; the reason when one is reached. */
function limitReached(run: Run, p: PromotionConfig): ReasonCode | null {
  const usage = usageOf(run, `p:${p.id}`);
  if (p.max_redemptions !== null && usage.count >= p.max_redemptions) {
    return 'REDEMPTION_LIMIT_REACHED';
  }
  if (
    p.max_redemptions_per_customer !== null &&
    usage.customer_count !== null &&
    usage.customer_count >= p.max_redemptions_per_customer
  ) {
    return 'CUSTOMER_LIMIT_REACHED';
  }
  return null;
}

/**
 * §8.6.6: what is left of the channel budget after the redeemed total and the live reservations of
 * other checkouts; `cap` grants the rest, `skip` nothing.
 */
export function budgetCap(
  d: {
    budget_amounts: Record<string, string>;
    discount_totals: Record<string, string>;
    budget_overflow: 'cap' | 'skip';
  },
  channelId: string,
  amount: bigint,
  reserved: bigint = 0n,
): { amount: bigint; reason?: ReasonCode } {
  const budget = units(d.budget_amounts[channelId]);
  if (budget === null) return { amount };
  const remaining = budget - (units(d.discount_totals[channelId]) ?? 0n) - reserved;
  if (remaining <= 0n) return { amount: 0n, reason: 'BUDGET_EXHAUSTED' };
  if (amount <= remaining) return { amount };
  return d.budget_overflow === 'cap'
    ? { amount: remaining, reason: 'CAPPED' }
    : { amount: 0n, reason: 'BUDGET_INSUFFICIENT' };
}

const reservedOf = (run: { config: DiscountConfig }, key: string, channelId: string): bigint =>
  units(usageOf(run, key).reserved[channelId]) ?? 0n;

const budgetExhausted = (run: Run, p: PromotionConfig, channelId: string): boolean => {
  const budget = units(p.budget_amounts[channelId]);
  return (
    budget !== null &&
    (units(p.discount_totals[channelId]) ?? 0n) + reservedOf(run, `p:${p.id}`, channelId) >= budget
  );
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
  const promotions = config.promotions
    .filter((p) => p.type === 'catalogue' && !run.suppressed.has(p.id))
    .sort(byPromotionOrder);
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
      const limit = limitReached(run, p);
      if (limit) {
        reason(run, p, limit);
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
        if (budgetExhausted(run, p, ctx.channel.id)) {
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
// Step 3: line offers (§8.5, F13.6)

/** §8.5.2: at most this many live line offers are evaluated per request (by priority). */
const LINE_OFFER_LIMIT = 20;

/** §8.5.1: the line offers of the channel in priority order, each on the units still in the pool. */
function lineOfferStage(run: Run) {
  const { ctx } = run;
  const offers = run.config.promotions
    .filter((p) => classOf(p) === 'line' && !run.suppressed.has(p.id))
    .sort(byPromotionOrder);
  let evaluated = 0;
  for (const p of offers) {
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
    if (evaluated >= LINE_OFFER_LIMIT) {
      reason(run, p, 'EVALUATION_LIMIT');
      continue;
    }
    evaluated += 1;
    const eligibleCustomer = customerEligible(p, ctx);
    if (!eligibleCustomer.ok) {
      reason(run, p, 'CUSTOMER_NOT_ELIGIBLE', { detail: eligibleCustomer.detail });
      continue;
    }
    if (p.is_code_gated && !codeAttached(run, p)) {
      reason(run, p, 'CODE_REQUIRED');
      continue;
    }
    const limit = limitReached(run, p);
    if (limit) {
      reason(run, p, limit);
      continue;
    }
    const me: Combinable = { kind: 'promotion', id: p.id, cls: 'line', p };
    if (rule.order_predicate) {
      const eligible = run.lines.filter((state) => lineExclusion(run, state, p, me) === null);
      const basis = sum(eligible.map((state) => state.beforeOrder));
      const result = evaluatePredicate(rule.order_predicate, orderFacts(run, eligible, basis));
      if (result !== 'true') {
        reason(run, p, result === 'unknown' ? 'PREDICATE_PENDING' : 'PREDICATE_FALSE');
        continue;
      }
    }
    if (budgetExhausted(run, p, ctx.channel.id)) {
      reason(run, p, 'BUDGET_EXHAUSTED');
      continue;
    }
    if (p.type === 'tiered') applyQuantityTiers(run, p, rule, rc, me);
    else applyGroupOffer(run, p, rule, rc, me);
  }
}

/**
 * The lines whose pool units a line offer may take for a selector: active, not excluded (§8.3,
 * catalogue combinability per unit, §8.7 rule 1) and matching. Matching lines whose units an
 * earlier line offer took are traced `UNITS_ALREADY_CONSUMED` (AC-F13-06).
 */
function offerLines(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  selector: PredicateNode | null,
  me: Combinable,
): LineState[] {
  const out: LineState[] = [];
  for (const state of run.lines) {
    if (!state.active) continue;
    if (!matches(run, state, selector) || !matches(run, state, rule.catalogue_predicate)) continue;
    const excluded = lineExclusion(run, state, p, me);
    if (excluded) {
      reason(run, p, 'EXCLUDED_ITEM', { detail: excluded, line_id: state.line.line_id });
      continue;
    }
    if (state.pool === 0) {
      const holder = state.consumed[0];
      reason(run, p, 'UNITS_ALREADY_CONSUMED', {
        line_id: state.line.line_id,
        ...(holder ? { with: holder.by.id } : {}),
      });
      continue;
    }
    out.push(state);
  }
  return out;
}

/** A unit's reward at a tier or rule value (§8.5.4 `per_item`, §8.5.5). */
const lineOfferReason = (p: PromotionConfig) =>
  p.type === 'bundle' ? 'bundle_offer' : p.type === 'buy_x_get_y' ? 'buy_x_get_y' : 'quantity_tier';

/**
 * Records a line offer: one AppliedDiscount per line with a discount (scope line, class line),
 * then the max discount cap and the budget (§8.6.6), and binds every assigned unit in the pool.
 * `units` are the assigned units with their discount and role; false when nothing was granted.
 */
function grantLineOffer(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  rc: RuleChannelConfig,
  me: Combinable,
  assigned: readonly { state: LineState; role: string; discount: bigint }[],
  record: { valueType: RewardValueType; value: string; applicationCount: number },
): boolean {
  const { ctx } = run;
  type PerLine = { state: LineState; amount: bigint; discounts: bigint[] };
  const perLine = new Map<LineState, PerLine>();
  for (const unit of assigned) {
    const entry = perLine.get(unit.state) ?? { state: unit.state, amount: 0n, discounts: [] };
    entry.amount += unit.discount;
    entry.discounts.push(unit.discount);
    perLine.set(unit.state, entry);
  }
  const lines = [...perLine.values()].sort((a, b) => byLineOrder(a.state.line, b.state.line));
  let total = sum(lines.map((entry) => entry.amount));
  let scaled = false;
  const cap = units(rc.max_discount_amount);
  if (cap !== null && total > cap) {
    reason(run, p, 'CAPPED', { detail: 'max_discount_amount' });
    total = cap;
    scaled = true;
  }
  const budget = budgetCap(p, ctx.channel.id, total, reservedOf(run, `p:${p.id}`, ctx.channel.id));
  if (budget.reason) reason(run, p, budget.reason);
  if (budget.amount !== total) scaled = true;
  total = budget.amount;
  if (total === 0n) {
    reason(run, p, 'ZERO_DISCOUNT');
    return false;
  }
  if (scaled) {
    // Scaled down to the cap: in proportion, the remainder to the largest line (01 §6.1).
    const shares = allocate(
      total,
      lines.map((entry) => entry.amount),
      run.decimals,
    );
    lines.forEach((entry, index) => {
      entry.amount = shares[index] ?? 0n;
    });
  }
  const source = p.type === 'bundle' ? 'bundle_offer' : 'promotion';
  const ids = new Map<LineState, string>();
  for (const entry of lines) {
    if (entry.amount === 0n) continue;
    const id = nextId(run);
    ids.set(entry.state, id);
    const affected = entry.discounts.filter((d) => d > 0n).length;
    const unitAmounts = scaled
      ? spreadUnits(entry.amount, affected, run.decimals)
      : [...new Set(entry.discounts.filter((d) => d > 0n))]
          .sort((a, b) => (a === b ? 0 : a > b ? -1 : 1))
          .map((d) => ({
            units: entry.discounts.filter((other) => other === d).length,
            unit_discount: d,
          }));
    entry.state.lineOffer += entry.amount;
    run.applied.push({
      id,
      scope: 'line',
      line_id: entry.state.line.line_id,
      source,
      source_id: p.id,
      promotion_rule_id: rule.id,
      voucher_code: null,
      voucher_code_id: null,
      name: nameOf(p, ctx.locale),
      reason: lineOfferReason(p),
      value_type: record.valueType,
      value: record.value,
      amount: entry.amount,
      currency: ctx.channel.currency,
      allocations: [{ line_id: entry.state.line.line_id, amount: entry.amount }],
      discount_class: 'line',
      promotion_type: p.type,
      quantity_affected: affected,
      application_count: record.applicationCount,
      is_gift_reward: false,
      unit_amounts: unitAmounts.map((unit) => ({
        line_id: entry.state.line.line_id,
        units: unit.units,
        unit_discount: unit.unit_discount,
      })),
    });
  }
  // Every assigned unit leaves the pool, qualifiers and zero-discount units included (§8.5.5).
  // A line without a discount of its own (qualifier units) points at the offer's first record.
  const first = [...ids.values()][0] as string;
  const bound = new Map<string, Consumption & { state: LineState }>();
  for (const unit of assigned) {
    const key = `${unit.state.line.line_id}|${unit.role}`;
    let entry = bound.get(key);
    if (!entry) {
      const carries = ![...bound.values()].some((other) => other.state === unit.state);
      entry = {
        state: unit.state,
        discountId: ids.get(unit.state) ?? first,
        by: me,
        units: 0,
        role: unit.role,
        // The line's discount rides on its first entry (the share of §8.3 PARTIAL reads it).
        amount: carries ? (perLine.get(unit.state)?.amount ?? 0n) : 0n,
      };
      bound.set(key, entry);
    }
    entry.units += 1;
  }
  for (const { state, ...consumption } of bound.values()) {
    state.pool -= consumption.units;
    state.consumed.push(consumption);
  }
  markApplied(run, `p:${p.id}`, promotionSource(p), total);
  return true;
}

/** §8.5.2 `apply_group_offer`: BXGY and bundles. */
function applyGroupOffer(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  rc: RuleChannelConfig,
  me: Combinable,
) {
  const groups = [...rule.groups].sort(
    (a, b) => a.sort_order - b.sort_order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  if (groups.length === 0) {
    reason(run, p, 'NO_ELIGIBLE_ITEMS');
    return;
  }
  const unitSelection = rule.unit_selection ?? 'most_expensive_first';
  const rewardUnitSelection = rule.reward_unit_selection ?? 'cheapest_first';
  const slots: Slot[] = run.lines.map((state, key) => ({
    key,
    lineId: state.line.line_id,
    sortIndex: state.line.sort_index,
    price: state.catalogueUnit,
    available: state.pool,
  }));
  const matchers: MatchGroup[] = groups.map((group) => {
    const eligible = offerLines(run, p, rule, group.selector, me);
    return {
      quantity: group.quantity,
      role: group.role,
      order: selectionOrder(group.role, unitSelection, rewardUnitSelection),
      eligible: eligible.map((state) => run.lines.indexOf(state)),
    };
  });
  let nMax = maxInstances(slots, matchers);
  if (rule.repeat === false) nMax = Math.min(nMax, 1);
  const perOrder = p.max_applications_per_order ?? null;
  if (perOrder !== null) nMax = Math.min(nMax, perOrder);
  const matched =
    nMax === 0
      ? { n: 0, assignment: matchers.map(() => new Map<number, number>()) }
      : matchGroups(slots, matchers, nMax, {
          unitSelection,
          rewardUnitSelection,
          sortOrders: groups.map((group) => group.sort_order),
        });
  const n = matched.n;
  let granted = false;
  if (n === 0) {
    reason(run, p, 'NO_ELIGIBLE_ITEMS', { detail: 'groups_incomplete' });
  } else {
    const instances = buildInstances(slots, matchers, matched.assignment, n);
    const mode = rule.bundle_reward_mode ?? 'per_item';
    const valueType = rule.reward_value_type ?? 'percentage';
    const valueText = rc.reward_value ?? rule.reward_value;
    const rewards = instanceRewards(instances, {
      mode,
      valueType,
      value: units(valueText),
      overrides: groups.map((group) => units(group.reward_value_override)),
      roles: groups.map((group) => group.role),
      bundlePrice: units(rc.bundle_price_amount),
      decimals: run.decimals,
    });
    if (rewards.noImprovement > 0) {
      reason(run, p, 'NO_PRICE_IMPROVEMENT', {
        detail: `instances:${String(rewards.noImprovement)}`,
      });
    }
    const assigned = rewards.units.map(({ unit, discount }) => ({
      state: run.lines[unit.slot.key] as LineState,
      role: groups[unit.group]?.role ?? 'both',
      discount,
    }));
    granted = grantLineOffer(run, p, rule, rc, me, assigned, {
      valueType:
        mode === 'fixed_off_instance'
          ? 'fixed'
          : mode === 'fixed_instance_price'
            ? 'fixed_price'
            : valueType,
      value:
        mode === 'per_item'
          ? (valueText ?? groups.find((g) => g.reward_value_override)?.reward_value_override ?? '0')
          : (rc.bundle_price_amount ?? '0'),
      applicationCount: n,
    });
  }
  const more = rule.repeat !== false || !granted;
  if (more && (perOrder === null || (granted ? n : 0) < perOrder)) {
    bundleGap(run, p, rule, rc, groups, matchers);
  }
}

/**
 * §8.13 `bundle_incomplete`: after the instances that apply, the units still in the pool fill
 * the groups of one more instance (qualifiers first, then by group order); when at least one group
 * is filled and another is not, the gap names the missing groups and units.
 */
function bundleGap(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  rc: RuleChannelConfig,
  groups: readonly GroupConfig[],
  matchers: readonly MatchGroup[],
) {
  if (!run.ctx.options.hints || !p.near_miss_enabled) return;
  const left = new Map(run.lines.map((state, key) => [key, state.pool]));
  const order = groups
    .map((group, index) => ({ group, index }))
    .sort(
      (a, b) =>
        Number(a.group.role !== 'qualifier') - Number(b.group.role !== 'qualifier') ||
        a.index - b.index,
    );
  let filled = 0;
  const missing: { group_id: string; label: string; quantity: number }[] = [];
  for (const { group, index } of order) {
    let need = group.quantity;
    for (const key of matchers[index]?.eligible ?? []) {
      const free = left.get(key) ?? 0;
      const used = Math.min(free, need);
      left.set(key, free - used);
      need -= used;
      if (need === 0) break;
    }
    if (need === 0) filled += 1;
    else missing.push({ group_id: group.id, label: group.label, quantity: need });
  }
  if (filled === 0 || missing.length === 0) return;
  const threshold = BigInt(groups.reduce((acc, group) => acc + group.quantity, 0));
  const lacking = BigInt(missing.reduce((acc, group) => acc + group.quantity, 0));
  const mode = rule.bundle_reward_mode ?? 'per_item';
  const value =
    mode === 'per_item'
      ? (rc.reward_value ??
        rule.reward_value ??
        groups.find((g) => g.reward_value_override)?.reward_value_override ??
        null)
      : rc.bundle_price_amount;
  run.gaps.push({
    kind: 'bundle_incomplete',
    source: { type: 'promotion', id: p.id, rule_id: rule.id, voucher_code: null },
    name: nameOf(p, run.ctx.locale),
    template: templateOf(p, run.ctx.locale),
    threshold,
    current: threshold - lacking,
    missing: lacking,
    reward:
      value === null
        ? null
        : {
            value_type:
              mode === 'fixed_off_instance'
                ? 'fixed'
                : mode === 'fixed_instance_price'
                  ? 'fixed_price'
                  : (rule.reward_value_type ?? 'percentage'),
            value,
            estimated: null,
          },
    missing_groups: missing,
  });
}

/** §8.5.5 `apply_quantity_tiers`. */
function applyQuantityTiers(
  run: Run,
  p: PromotionConfig,
  rule: RuleConfig,
  rc: RuleChannelConfig,
  me: Combinable,
) {
  const group = rule.groups[0] ?? null;
  const eligible = offerLines(run, p, rule, group?.selector ?? null, me);
  const count = eligible.reduce((acc, state) => acc + state.pool, 0);
  const tiers = [...(rc.tiers ?? [])].sort((a, b) => Number(a.threshold) - Number(b.threshold));
  const valueTypeOf = (tier: Tier) => tier.value_type ?? rule.reward_value_type ?? 'percentage';
  let reached = -1;
  tiers.forEach((tier, index) => {
    if (Number(tier.threshold) <= count) reached = index;
  });
  const gap = (tier: Tier | undefined) => {
    if (!tier || !run.ctx.options.hints || !p.near_miss_enabled) return;
    const threshold = BigInt(Number(tier.threshold));
    run.gaps.push({
      kind: 'quantity_threshold',
      source: { type: 'promotion', id: p.id, rule_id: rule.id, voucher_code: null },
      name: nameOf(p, run.ctx.locale),
      template: templateOf(p, run.ctx.locale),
      threshold,
      current: BigInt(count),
      missing: threshold - BigInt(count),
      reward: { value_type: valueTypeOf(tier), value: tier.value, estimated: null },
    });
  };
  if (reached < 0) {
    reason(run, p, count === 0 ? 'NO_ELIGIBLE_ITEMS' : 'PREDICATE_FALSE', { detail: 'tier' });
    if (count > 0) gap(tiers[0]);
    return;
  }
  const tier = tiers[reached] as Tier;
  const ordered = eligible
    .map((state) => ({
      state,
      slot: {
        key: 0,
        lineId: state.line.line_id,
        sortIndex: state.line.sort_index,
        price: state.catalogueUnit,
        available: state.pool,
      },
    }))
    .sort((a, b) => bySelection(rule.unit_selection ?? 'most_expensive_first')(a.slot, b.slot))
    .flatMap(({ state }) => Array.from({ length: state.pool }, () => state));
  const incremental = rule.tier_mode === 'incremental';
  const assigned = ordered.map((state, index) => {
    let applied: Tier | undefined = tier;
    if (incremental) {
      applied = undefined;
      for (const candidate of tiers) {
        if (Number(candidate.threshold) <= index + 1) applied = candidate;
      }
    }
    const discount = applied
      ? unitDiscount(
          valueTypeOf(applied),
          parseDecimal(applied.value),
          state.catalogueUnit,
          run.decimals,
        )
      : 0n;
    return { state, role: 'both', discount };
  });
  const granted = grantLineOffer(run, p, rule, rc, me, assigned, {
    valueType: valueTypeOf(tier),
    value: tier.value,
    applicationCount: reached + 1,
  });
  if (granted) gap(tiers[reached + 1]);
}

/**
 * §8.3 PARTIAL: what of a line an order-class discount `me` may use when line offers it does not
 * combine with consumed some of its units: the other units' part of the line totals. Null when
 * no unit is left.
 */
type Share = { before: bigint; remaining: bigint; units: number };

/** The lines `keep` accepts that still have a share for `me`, with their shares. */
function orderShares(
  run: Run,
  me: Combinable,
  keep: (state: LineState) => boolean,
): { eligible: LineState[]; shares: Map<LineState, Share> } {
  const shares = new Map<LineState, Share>();
  const eligible = run.lines.filter((state) => {
    if (!keep(state)) return false;
    const share = shareOf(state, me);
    if (share === null) return false;
    shares.set(state, share);
    return true;
  });
  return { eligible, shares };
}

function shareOf(state: LineState, me: Combinable): Share | null {
  const qty = state.line.quantity;
  let blocked = 0;
  let blockedDiscount = 0n;
  for (const entry of state.consumed) {
    if (compatible(me, entry.by)) continue;
    blocked += entry.units;
    blockedDiscount += entry.amount;
  }
  if (blocked === 0) return { before: state.beforeOrder, remaining: state.remaining, units: qty };
  if (blocked >= qty) return null;
  const before = state.beforeOrder - (state.catalogueUnit * BigInt(blocked) - blockedDiscount);
  if (before <= 0n || state.beforeOrder <= 0n) return null;
  return {
    before,
    remaining: (state.remaining * before) / state.beforeOrder,
    units: qty - blocked,
  };
}

// ---------------------------------------------------------------------------------------------
// Step 4: order promotions, vouchers, loyalty (§8.6)

/** Applies an order-level amount over the eligible lines (01 §6.1) and records it. */
function applyOrderAmount(
  run: Run,
  eligible: readonly LineState[],
  amount: bigint,
  record: Omit<AppliedDiscount, 'id' | 'allocations' | 'amount' | 'scope' | 'line_id'>,
  weights?: ReadonlyMap<LineState, Share>,
): AppliedDiscount {
  const ordered = [...eligible].sort((a, b) => byLineOrder(a.line, b.line));
  const shares = allocate(
    amount,
    ordered.map((state) => weights?.get(state)?.remaining ?? state.remaining),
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

/** A gift that can be given now: sold in the channel and in stock for the reward's quantity. */
function usableGift(run: Run, variantId: string, quantity: number) {
  const gift = run.config.gifts[variantId];
  if (!gift?.purchasable || gift.price === null) return null;
  if (gift.available !== null && gift.available < quantity) return null;
  return { variant: variantId, price: parseDecimal(gift.price) };
}

/** Gift reward (§8.6.2 `gift`, F13.7): the variant to add, or the reason none can be. */
function pickGift(
  run: Run,
  ruleId: string | null,
  candidates: readonly string[],
  quantity: number,
  customerChoice: boolean,
): { variant: string; price: bigint } | null {
  const usable = (variantId: string) => usableGift(run, variantId, quantity);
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
    .filter((p) => classOf(p) === 'order' && !run.suppressed.has(p.id))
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
    const limit = limitReached(run, p);
    if (limit) {
      reason(run, p, limit);
      continue;
    }
    const me: Combinable = { kind: 'promotion', id: p.id, cls: 'order', p };
    const { eligible, shares } = orderShares(
      run,
      me,
      (state) =>
        lineExclusion(run, state, p, me) === null && matches(run, state, rule.catalogue_predicate),
    );
    const basis = sum(eligible.map((state) => shares.get(state)?.before ?? 0n));
    if (p.type === 'tiered' && rule.reward_type !== 'shipping_discount') {
      tierGap(run, p, rule, rc.tiers ?? [], basis);
    }
    if (rule.order_predicate) {
      const facts = orderFacts(run, eligible, basis);
      const result = evaluatePredicate(rule.order_predicate, facts);
      if (result !== 'true') {
        reason(run, p, result === 'unknown' ? 'PREDICATE_PENDING' : 'PREDICATE_FALSE');
        const gap =
          result === 'false' ? predicateGap(run, rule.order_predicate, facts, basis) : null;
        if (gap && p.type !== 'tiered') {
          const value = rc.reward_value ?? rule.reward_value;
          promotionGap(
            run,
            p,
            rule,
            gap,
            rule.reward_type === 'gift' || value === null
              ? null
              : rewardPreview(
                  run,
                  rule.reward_value_type ?? 'percentage',
                  value,
                  gap.kind === 'subtotal_threshold' ? gap.threshold : basis,
                ),
          );
        }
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
        ...(rule.gift_selection === 'customer_choice'
          ? { choices: variants.filter((id) => usableGift(run, id, rule.gift_quantity) !== null) }
          : {}),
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
    const base = sum(eligible.map((state) => shares.get(state)?.remaining ?? 0n));
    let amount = discountAmount(valueType, value, base, run.decimals);
    const cap = units(rc.max_discount_amount);
    if (cap !== null && amount > cap) {
      amount = cap;
      reason(run, p, 'CAPPED', { detail: 'max_discount_amount' });
    }
    const budget = budgetCap(
      p,
      ctx.channel.id,
      amount,
      reservedOf(run, `p:${p.id}`, ctx.channel.id),
    );
    if (budget.reason) reason(run, p, budget.reason);
    amount = budget.amount;
    if (amount === 0n) {
      reason(run, p, 'ZERO_DISCOUNT');
      continue;
    }
    applyOrderAmount(
      run,
      eligible,
      amount,
      {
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
      },
      shares,
    );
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
      voucher_code_id: v?.code_id ?? null,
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
    if (run.blockedCodes.has(index)) {
      // An exclusive promotion's scenario (§8.7 rule 4): codes do not apply alongside it.
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NOT_COMBINABLE';
      continue;
    }
    const blockers = run.cart.filter((other) => !compatible(me, other));
    const blocker = blockers[0];
    if (blocker) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_NOT_COMBINABLE';
      run.voucherBlockers.set(index, blockers);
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
    const { eligible, shares } = orderShares(
      run,
      me,
      (line) => lineExclusion(run, line, v, me) === null && matches(run, line, v.applicability),
    );
    const basis = sum(eligible.map((line) => shares.get(line)?.before ?? 0n));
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
      voucherGap(run, v, {
        kind: 'subtotal_threshold',
        threshold: minSpent,
        current: basis,
        missing: minSpent - basis,
      });
      continue;
    }
    const quantity = eligible.reduce((acc, line) => acc + (shares.get(line)?.units ?? 0), 0);
    if (v.min_quantity !== null && quantity < v.min_quantity) {
      state.status = 'inactive';
      state.error_code = 'VOUCHER_MIN_QUANTITY_NOT_REACHED';
      state.params = { missing_quantity: String(v.min_quantity - quantity) };
      voucherGap(run, v, {
        kind: 'quantity_threshold',
        threshold: BigInt(v.min_quantity),
        current: BigInt(quantity),
        missing: BigInt(v.min_quantity - quantity),
      });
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
        .flatMap((line) => {
          const share = shares.get(line) as Share;
          return Array.from({ length: share.units }, () => ({
            line,
            price: share.remaining / BigInt(share.units),
          }));
        })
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
        const capped = min(total, shares.get(line)?.remaining ?? 0n);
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
      const base = sum(eligible.map((line) => shares.get(line)?.remaining ?? 0n));
      amount = discountAmount(valueType, value, base, run.decimals);
    }
    const cap = units(v.max_discount_amount);
    if (cap !== null && amount > cap) {
      amount = cap;
      perLine = null;
    }
    const budget = budgetCap(
      v,
      ctx.channel.id,
      amount,
      reservedOf(run, `v:${v.id}`, ctx.channel.id),
    );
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
      applyOrderAmount(run, eligible, amount, record, shares);
    }
    run.cart.push(me);
    markApplied(run, `v:${v.code_id}`, source, amount);
  }
  run.codes = run.config.vouchers.map(
    (lookup, index) =>
      states.get(index) ?? {
        code: lookup.code,
        voucher_code_id: null,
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
    const { eligible, shares } = orderShares(
      run,
      me,
      (line) =>
        lineExclusion(
          run,
          line,
          { exclude_discounted_items: false, exclude_price_list_items: false },
          me,
        ) === null,
    );
    const base = sum(eligible.map((line) => shares.get(line)?.remaining ?? 0n));
    const amount = discountAmount(
      reward.value_type,
      parseDecimal(reward.value),
      base,
      run.decimals,
    );
    if (amount === 0n) continue;
    applyOrderAmount(
      run,
      eligible,
      amount,
      {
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
      },
      shares,
    );
    run.cart.push(me);
    markApplied(run, `l:${reward.loyalty_redemption_id}`, source, amount);
  }
}

/** The record of a manual discount: the staff reason names it (§8.6.4). */
const manualRecord = (
  run: Run,
  manual: NonNullable<EngineContext['manual_discounts']>[number],
  discountClass: 'line' | 'order',
) => ({
  source: 'manual' as const,
  source_id: null,
  promotion_rule_id: null,
  voucher_code: null,
  voucher_code_id: null,
  name: manual.reason,
  reason: manual.reason,
  value_type: manual.value_type,
  value: manual.value,
  currency: run.ctx.channel.currency,
  discount_class: discountClass,
  promotion_type: null,
  quantity_affected: null,
  application_count: null,
  is_gift_reward: false,
  unit_amounts: [],
});

/**
 * §8.6.4 step 3: manual line discounts after line offers, on the line total after catalogue
 * promotions and line offers (never below zero, BR-F13-14). They ignore combinability.
 */
function manualLineStage(run: Run) {
  for (const manual of run.ctx.manual_discounts ?? []) {
    if (manual.scope !== 'line') continue;
    const state = run.lines.find((line) => line.active && line.line.line_id === manual.line_id);
    if (!state) continue;
    const base = state.catalogueUnit * BigInt(state.line.quantity) - state.lineOffer;
    const amount = discountAmount(
      manual.value_type,
      parseDecimal(manual.value),
      base,
      run.decimals,
    );
    if (amount === 0n) continue;
    state.lineOffer += amount;
    run.applied.push({
      ...manualRecord(run, manual, 'line'),
      id: nextId(run),
      scope: 'line',
      line_id: state.line.line_id,
      amount,
      allocations: [{ line_id: state.line.line_id, amount }],
      quantity_affected: state.line.quantity,
    });
  }
}

/** §8.6.4 step 4: the manual order discount last, over every active line (BR-F13-14). */
function manualOrderStage(run: Run) {
  for (const manual of run.ctx.manual_discounts ?? []) {
    if (manual.scope !== 'order') continue;
    const eligible = run.lines.filter((line) => line.active);
    const base = sum(eligible.map((line) => line.remaining));
    const amount = discountAmount(
      manual.value_type,
      parseDecimal(manual.value),
      base,
      run.decimals,
    );
    if (amount === 0n) continue;
    applyOrderAmount(run, eligible, amount, manualRecord(run, manual, 'order'));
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

type Scope = { suppressed: ReadonlySet<string>; blockedCodes: ReadonlySet<number> };

/** One pass of steps 2 – 4 over the promotions and codes the scope leaves in. */
function pipeline(ctx: EngineContext, config: DiscountConfig, scope: Scope): Run {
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
      pool: line.is_gift || line.bundle_parent_line_id !== null ? 0 : line.quantity,
      consumed: [],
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
    suppressed: scope.suppressed,
    blockedCodes: scope.blockedCodes,
    voucherBlockers: new Map(),
    gaps: [],
  };
  catalogueStage(run);
  const settle = () => {
    for (const state of lines) {
      // Gift lines keep their price here; their gift discount prices them at zero and they take
      // no part in bases (BR-F13-11).
      state.beforeOrder = state.catalogueUnit * BigInt(state.line.quantity) - state.lineOffer;
      state.remaining = state.beforeOrder;
    }
  };
  // Order predicates of line offers read the totals after step 2.
  settle();
  lineOfferStage(run);
  manualLineStage(run);
  settle();
  orderStage(run);
  voucherStage(run);
  loyaltyStage(run);
  manualOrderStage(run);
  return run;
}

/**
 * §8.7 rule 4: Σ discount amounts plus the value of gift lines. A gift reward's discount already
 * carries its gift's value (it prices the gift line at zero), so the sum counts it once.
 */
const benefitOf = (run: Run): bigint => sum(run.applied.map((applied) => applied.amount));

const codeApplied = (run: Run, index: number): boolean => {
  const code = run.config.vouchers[index]?.code;
  return run.codes.some((state) => state.code === code && state.status === 'applied');
};

/**
 * §8.7 rule 3 ("best for customer"): a code blocked by applied order promotions is tried in a run
 * without them; the run with the greater total discount wins.
 */
function bestForCustomer(ctx: EngineContext, config: DiscountConfig, start: Run): Run {
  let current = start;
  const tried = new Set<number>();
  for (;;) {
    const next = [...current.voucherBlockers.entries()].find(([index]) => !tried.has(index));
    if (!next) return current;
    const [index, blockers] = next;
    tried.add(index);
    const orders = blockers.filter(
      (entry): entry is Extract<Combinable, { kind: 'promotion' }> =>
        entry.kind === 'promotion' && entry.cls === 'order',
    );
    if (orders.length === 0 || orders.length !== blockers.length) continue;
    const suppressed = new Set([...current.suppressed, ...orders.map((entry) => entry.id)]);
    const alternative = pipeline(ctx, config, { suppressed, blockedCodes: current.blockedCodes });
    if (!codeApplied(alternative, index) || benefitOf(alternative) <= benefitOf(current)) continue;
    // The alternative's own trace has no entries for the promotions it left out.
    for (const [key, entry] of current.trace) {
      if (!alternative.trace.has(key)) alternative.trace.set(key, entry);
    }
    for (const order of orders) {
      const entry = traceOf(alternative, `p:${order.id}`, promotionSource(order.p));
      if (entry) {
        entry.status = 'not_applied';
        entry.amount = null;
        entry.reasons.push({ code: 'REPLACED_BY_VOUCHER' });
      }
    }
    current = alternative;
  }
}

/** Live, in channel, customer eligible and (when gated) unlocked: a candidate for a scenario. */
function exclusiveCandidate(ctx: EngineContext, config: DiscountConfig, p: PromotionConfig) {
  if (!p.is_exclusive || classOf(p) === 'shipping') return false;
  if (!isLive(p, ctx.now)) return false;
  if (!p.rules.some((rule) => rule.channels[ctx.channel.id])) return false;
  if (!customerEligible(p, ctx).ok) return false;
  if (
    p.is_code_gated &&
    !config.vouchers.some(
      (lookup) => lookup.voucher?.type === 'promotion' && lookup.voucher.promotion_id === p.id,
    )
  ) {
    return false;
  }
  return true;
}

function buildResult(run: Run, scenarios: Scenario[] | null): EngineResult {
  const { ctx, config, lines } = run;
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
    units_consumed_by: state.consumed.map((entry) => ({
      discount_id: entry.discountId,
      units: entry.units,
      role: entry.role,
    })),
  }));
  const reservations: EngineResult['reservations_required'] = [];
  for (const applied of run.applied) {
    if (
      (applied.source === 'promotion' || applied.source === 'bundle_offer') &&
      applied.source_id
    ) {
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
  config.vouchers.forEach((lookup, index) => {
    const v = lookup.voucher;
    if (!v || run.blockedCodes.has(index)) return;
    if (v.type === 'promotion' || v.type === 'shipping') {
      if (!reservations.some((entry) => entry.id === v.code_id)) {
        reservations.push({ kind: 'voucher_code', id: v.code_id, amount: 0n });
      }
    }
  });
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
    scenarios,
    trace: ctx.options.trace ? [...run.trace.values()] : null,
    gaps: run.gaps,
  };
}

/**
 * `evaluate_items_and_order`: steps 2, 3 and 4 of 01 §6.3, with the "best for customer" voucher
 * choice (§8.7 rule 3) and exclusive scenarios (§8.7 rule 4).
 */
export function evaluateItemsAndOrder(ctx: EngineContext, config: DiscountConfig): EngineResult {
  const exclusives = config.promotions.filter((p) => p.is_exclusive).map((p) => p.id);
  const none = new Set<number>();
  const s0 = bestForCustomer(
    ctx,
    config,
    pipeline(ctx, config, { suppressed: new Set(exclusives), blockedCodes: none }),
  );
  const candidates = config.promotions
    .filter((p) => exclusiveCandidate(ctx, config, p))
    .sort(byPromotionOrder)
    .slice(0, Math.max(0, config.settings.exclusive_scenario_limit));
  if (candidates.length === 0) return buildResult(s0, null);

  type Option = { run: Run; promotion: PromotionConfig | null; benefit: bigint };
  const options: Option[] = [{ run: s0, promotion: null, benefit: benefitOf(s0) }];
  for (const e of candidates) {
    const blockedCodes = new Set<number>();
    config.vouchers.forEach((lookup, index) => {
      const v = lookup.voucher;
      if (!(v?.type === 'promotion' && v.promotion_id === e.id)) blockedCodes.add(index);
    });
    const suppressed = new Set(config.promotions.filter((p) => p.id !== e.id).map((p) => p.id));
    const run = pipeline(ctx, config, { suppressed, blockedCodes });
    // A scenario counts only when its exclusive promotion actually applies.
    if (!run.applied.some((applied) => applied.source_id === e.id)) continue;
    options.push({ run, promotion: e, benefit: benefitOf(run) });
  }
  // Max benefit; ties go to the higher-priority exclusive promotion (candidates are in that
  // order), then to S0.
  let chosen = options[0] as Option;
  for (const option of options.slice(1)) {
    if (
      option.benefit > chosen.benefit ||
      (option.benefit === chosen.benefit &&
        chosen.promotion !== null &&
        option.promotion !== null &&
        byPromotionOrder(option.promotion, chosen.promotion) < 0)
    ) {
      chosen = option;
    }
  }
  const run = chosen.run;
  if (ctx.options.trace) {
    for (const option of options) {
      if (option === chosen) continue;
      if (option.promotion) {
        reason(run, option.promotion, 'EXCLUSIVE_SCENARIO_LOST');
      } else {
        // S0 lost: what it would have applied was replaced by the exclusive promotion.
        for (const applied of option.run.applied) {
          const p = config.promotions.find((entry) => entry.id === applied.source_id);
          if (p) reason(run, p, 'REPLACED_BY_EXCLUSIVE');
        }
      }
    }
  }
  const scenarios: Scenario[] = options.map((option) => ({
    promotion_id: option.promotion?.id ?? null,
    benefit: option.benefit,
    chosen: option === chosen,
  }));
  return buildResult(run, scenarios);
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
      pool: 0,
      consumed: [],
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
    suppressed: new Set(),
    blockedCodes: new Set(),
    voucherBlockers: new Map(),
    gaps: [],
  };
  // An exclusive promotion's scenario won (§8.7 rule 4): nothing joins it, shipping included.
  const exclusiveWon = r1.applied_discounts.some(
    (applied) =>
      (applied.source === 'promotion' || applied.source === 'bundle_offer') &&
      config.promotions.find((entry) => entry.id === applied.source_id)?.is_exclusive === true,
  );

  if (price > 0n && !exclusiveWon) {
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
      const limit = limitReached(run, p);
      if (limit) {
        note(p, typeOf, 'promotion', limit);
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
      if (p.type === 'tiered') tierGap(run, p, rule, rc.tiers ?? [], basis);
      if (rule.order_predicate) {
        const facts = orderFacts(run, eligible, basis);
        const result = evaluatePredicate(rule.order_predicate, facts);
        if (result !== 'true') {
          note(
            p,
            typeOf,
            'promotion',
            result === 'unknown' ? 'PREDICATE_PENDING' : 'PREDICATE_FALSE',
          );
          const gap =
            result === 'false' ? predicateGap(run, rule.order_predicate, facts, basis) : null;
          const value = rc.reward_value ?? rule.reward_value;
          if (gap && p.type !== 'tiered') {
            promotionGap(
              run,
              p,
              rule,
              gap,
              value === null
                ? null
                : {
                    value_type: rule.reward_value_type ?? 'percentage',
                    value,
                    estimated: null,
                  },
            );
          }
          continue;
        }
      }
      const blocker =
        cart.find((other) => !compatible(me, other)) ??
        (p.is_exclusive ? catalogueApplied.find((other) => !compatible(me, other)) : undefined);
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
      amount = budgetCap(
        p,
        ctx.channel.id,
        amount,
        reservedOf(run, `p:${p.id}`, ctx.channel.id),
      ).amount;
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
      amount = budgetCap(
        v,
        ctx.channel.id,
        amount,
        reservedOf(run, `v:${v.id}`, ctx.channel.id),
      ).amount;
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
      error_code: price === 0n ? 'VOUCHER_NO_DISCOUNT' : 'VOUCHER_SHIPPING_NOT_ELIGIBLE',
    };
  });
  return {
    ...r1,
    shipping_discount: shipping,
    voucher_code_states: codes,
    trace: ctx.options.trace ? [...trace.values()] : null,
    gaps: [...r1.gaps, ...run.gaps],
  };
}
