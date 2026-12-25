import {
  channelOrderSettingsGet,
  decodePublicId,
  encodePublicId,
  orderGet,
  orderList,
  type Order,
} from '@commerce/contracts';
import { and, asc, db, eq, isNull, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { createCursorCodec } from '../lists/cursor.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { ler } from './earn-rules.js';
import { referralOrderWork } from './referrals.js';
import { creditPoints, debitPoints, lle } from './points.js';
import type { LoyaltyDependencies } from './ports.js';
import { capRoom } from './engagement.js';
import {
  moneyLines,
  MULT,
  needsLineFacts,
  purchaseRules,
  ratePurchase,
  roundScaled,
  ruleMatchesOrder,
  scaled,
  type Line,
} from './purchase-rules.js';
import { ltr, tierOfMember, upgradeAfterCredit } from './tiers.js';
import { restoreCheckoutPoints } from './checkout-points.js';

// F20 §8.1 – §8.4 purchase earning and reversal (slice F20.3, part 1). The worker consumer queues
// F18 order events in `loyalty_order_work`; the points job reads each order through `order.get`
// and earns (at `earn_trigger`), anchors the availability of pending points (delivery, fulfilment
// fallback) or reverses earned points pro rata to the refunded basis, cumulatively (§8.4).

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type Program = schema.LoyaltyProgramRow;
type WorkRow = schema.LoyaltyOrderWorkRow;
type RuleRow = schema.LoyaltyEarnRuleRow;
const PRODUCT_UNIT = 10n ** 12n;

const DAY_MS = 86_400_000;
const MAX_ATTEMPTS = 5;
const SYSTEM = { type: 'system', id: null } as const;
const REVERSAL_REASONS = {
  cancelled: 'order_cancelled',
  refunded: 'order_refunded',
  edited: 'order_edited',
} as const;
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const ord = (id: string) => encodePublicId('ord', id);

/** "412.50" → 41250 (minor units, 2 decimals; amounts of F18 are strings with 2 decimals). */
export const toMinor = (value: string): number => Math.round(Number(value) * 100);
const fromMinor = (minor: number) => (minor / 100).toFixed(2);

/** What earning reads of an order; a checkout can be shown as one (`previewCheckoutEarn`). */
export type EarnOrder = Pick<Order, 'id' | 'channel' | 'currency' | 'placed_at' | 'paid_at'> & {
  lines: (Pick<
    Order['lines'][number],
    | 'id'
    | 'product_id'
    | 'variant_id'
    | 'product_type_kind'
    | 'is_gift'
    | 'is_gift_card'
    | 'bundle_parent_line_id'
    | 'quantity'
    | 'quantity_cancelled'
  > & { total_price: { net: string; gross: string } })[];
  totals: { shipping: { net: string; gross: string } };
  payment: Pick<Order['payment'], 'gift_card_tender' | 'store_credit_tender'>;
};

export type EarnLine = {
  line_id: string;
  basis: string;
  basis_minor: number;
  quantity: number;
  /** The line's total when it earned, before tenders came off (for later edits, E9). */
  total_minor?: number;
};
export type EarnBreakdown = {
  currency: string;
  basis_total: string;
  basis_total_minor: number;
  earn_points_per_unit: string;
  lines: (EarnLine & { rate?: string; line_mult?: string; points?: string; rule_ids?: string[] })[];
  shipping: { basis: string; basis_minor: number } | null;
  raw: string;
  rounded: number;
  rounding_mode: string;
  tax_mode?: string;
  campaign_mult: string;
  tier: { tier_id: string; multiplier: string } | null;
  caps_applied: string[];
  applied_rule_ids?: string[];
};

/** §8.1 earn basis: the lines that earn (net or gross after discounts) and shipping if included. */
export function earnBasis(program: Program, order: EarnOrder) {
  const excluded = new Set(program.earn_excluded_product_kinds);
  const lines: EarnLine[] = moneyLines(order.lines)
    .filter(
      (line) =>
        !line.is_gift &&
        !line.is_gift_card &&
        !excluded.has(line.product_type_kind) &&
        !(line.bundle_parent_line_id !== null && excluded.has('bundle')),
    )
    .map((line) => {
      const amount =
        program.earn_basis_tax_mode === 'net' ? line.total_price.net : line.total_price.gross;
      const minor = Math.max(0, toMinor(amount));
      return {
        line_id: line.id,
        basis: fromMinor(minor),
        basis_minor: minor,
        quantity: openUnits(line),
        total_minor: minor,
      };
    });
  const shippingMinor = program.earn_include_shipping
    ? Math.max(
        0,
        toMinor(
          program.earn_basis_tax_mode === 'net'
            ? order.totals.shipping.net
            : order.totals.shipping.gross,
        ),
      )
    : 0;
  // BR-F20-11: gift card and store credit tenders come off pro rata over the lines and shipping;
  // the rounding remainder goes to the largest (01 §6.1).
  const tender =
    (program.earn_exclude_gift_card_tender ? toMinor(order.payment.gift_card_tender) : 0) +
    (program.earn_exclude_store_credit_tender ? toMinor(order.payment.store_credit_tender) : 0);
  let shippingBasis = shippingMinor;
  const total = lines.reduce((sum, line) => sum + line.basis_minor, 0) + shippingMinor;
  if (tender > 0 && total > 0) {
    const kept = Math.max(0, total - Math.min(tender, total));
    const parts = [...lines.map((line) => line.basis_minor), shippingMinor];
    const scaledParts = parts.map((part) => Math.floor((part * kept) / total));
    const remainder = kept - scaledParts.reduce((sum, part) => sum + part, 0);
    const largest = parts.indexOf(Math.max(...parts));
    if (remainder > 0 && largest >= 0) {
      scaledParts[largest] = (scaledParts[largest] ?? 0) + remainder;
    }
    lines.forEach((line, index) => {
      line.basis_minor = scaledParts[index] ?? 0;
      line.basis = fromMinor(line.basis_minor);
    });
    shippingBasis = scaledParts[parts.length - 1] ?? 0;
  }
  const shipping =
    program.earn_include_shipping && shippingBasis > 0
      ? { basis: fromMinor(shippingBasis), basis_minor: shippingBasis }
      : null;
  return { lines, shipping };
}

async function memberOfCustomer(customerId: string) {
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(eq(schema.loyaltyMember.customer_id, customerId))
    .limit(1);
  return member;
}

/** The points job as a caller of other modules' reads (their lists sign cursors). */
export function readerContext(environment: Environment, permissions: string[]) {
  const context = jobContext(environment);
  context.principal.permissions = new Set(permissions);
  return { ...context, cursors: createCursorCodec('loyalty') };
}

/** What the earn needs from other modules: the order's number for the customer and line facts. */
export type EarnFacts = {
  /** 1 = the customer's first non-cancelled order; null when unknown. */
  orderNumber?: number | null;
  /** Order line id → its product facts (public ids). */
  lines?: Map<string, Line>;
};

/** The live `first_order` rules of the program, by priority. */
async function firstOrderRules(programId: string): Promise<RuleRow[]> {
  return db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, programId),
        eq(schema.loyaltyEarnRule.rule_type, 'first_order'),
        eq(schema.loyaltyEarnRule.is_active, true),
      ),
    )
    .orderBy(asc(schema.loyaltyEarnRule.priority));
}

type PurchaseEntry = {
  rule: RuleRow | null;
  points: number;
  key: string;
  caps: string[];
  ruleType: 'purchase' | 'first_order';
};

/**
 * §8.2 without writing: the entries an order earns under these rules, after caps and budgets. Without
 * a member (a preview of a guest's or a non-member's order) there is no tier and no member cap.
 */
async function planPurchase({
  program,
  programChannel,
  member,
  tier,
  order,
  now,
  facts,
  system,
  rules,
  firstRules,
}: {
  program: Program;
  programChannel: schema.LoyaltyProgramChannelRow;
  member: schema.LoyaltyMemberRow | undefined;
  tier: Awaited<ReturnType<typeof tierOfMember>>;
  order: EarnOrder;
  now: Date;
  facts: EarnFacts;
  system: RuleRow | null;
  rules: RuleRow[];
  firstRules: RuleRow[];
}) {
  const orderId = decodePublicId('ord', order.id) ?? '';
  const { lines, shipping } = earnBasis(program, order);
  const totalMinor =
    lines.reduce((sum, line) => sum + line.basis_minor, 0) + (shipping?.basis_minor ?? 0);
  const placedAt = new Date(order.placed_at ?? order.paid_at ?? now.toISOString());
  // §8.2: the member's tier at earning time multiplies the base points (F20.6).
  const tierMult = tier ? scaled(tier.earn_multiplier, MULT) : MULT;
  const orderNumber = facts.orderNumber ?? null;
  const tierRef = tier ? ltr(tier.id) : null;
  const applicable = rules.filter((rule) =>
    ruleMatchesOrder(rule, order, totalMinor, placedAt, tierRef, orderNumber),
  );
  const byLine = new Map(order.lines.map((line) => [line.id, line]));
  const rated = ratePurchase(
    applicable.filter((rule) => rule.award_mode !== 'fixed'),
    programChannel.earn_points_per_unit,
    lines.map((line) => ({
      ...line,
      line: facts.lines?.get(line.line_id) ?? {
        product_id: byLine.get(line.line_id)?.product_id ?? null,
        variant_id: byLine.get(line.line_id)?.variant_id ?? null,
      },
    })),
    shipping?.basis_minor ?? 0,
    ler,
  );
  const basePoints = roundScaled(
    (rated.product * tierMult) / MULT,
    PRODUCT_UNIT,
    program.rounding_mode,
  );

  // §8.2 entries: the purchase rule, then fixed purchase bonuses (by priority); a rule's budget
  // (BR-F20-17) caps its own entry.
  const entries: PurchaseEntry[] = [
    {
      rule: system,
      points: basePoints,
      key: `earn:order:${orderId}:purchase`,
      caps: [],
      ruleType: 'purchase',
    },
    ...applicable
      .filter((rule) => rule.award_mode === 'fixed' && rule.points_fixed !== null)
      .sort((a, b) => a.priority - b.priority)
      .map((rule) => ({
        rule,
        points: rule.points_fixed ?? 0,
        key: `earn:order:${orderId}:rule:${rule.id}`,
        caps: [] as string[],
        ruleType: 'purchase' as const,
      })),
  ];
  // §8.2 first order (BR-F20-14/15): once per customer, on the customer's first non-cancelled order.
  if (member?.first_order_awarded !== true && orderNumber === 1) {
    const first = firstRules.find(
      (rule) =>
        rule.points_fixed !== null &&
        ruleMatchesOrder(rule, order, totalMinor, placedAt, tierRef, orderNumber),
    );
    if (first) {
      entries.push({
        rule: first,
        points: first.points_fixed ?? 0,
        key: `earn:first_order:${member?.customer_id ?? ''}`,
        caps: [],
        ruleType: 'first_order',
      });
    }
  }
  for (const entry of entries) {
    // BR-F20-17: per-member caps of the rule in its period, truncated.
    if (entry.rule && member) {
      const room = await capRoom(entry.rule, member.id, placedAt);
      if (room !== null && entry.points > room) {
        entry.points = room;
        entry.caps.push('cap_reached');
      }
    }
    const budget = entry.rule?.budget_points_total ?? null;
    if (entry.rule && budget !== null) {
      const room = Math.max(0, budget - entry.rule.awarded_points_total);
      if (entry.points > room) {
        entry.points = room;
        entry.caps.push('budget');
      }
    }
  }
  // BR-F20-18: max_points_per_order over all entries, then max_balance; the last bonus goes first.
  const trim = (limit: number, cap: string) => {
    let excess = entries.reduce((sum, entry) => sum + entry.points, 0) - limit;
    for (let index = entries.length - 1; index >= 0 && excess > 0; index -= 1) {
      const entry = entries[index];
      if (!entry || entry.points <= 0) continue;
      const cut = Math.min(entry.points, excess);
      entry.points -= cut;
      entry.caps.push(cap);
      excess -= cut;
    }
  };
  if (program.max_points_per_order !== null) {
    trim(program.max_points_per_order, 'max_points_per_order');
  }
  if (program.max_balance !== null) {
    trim(
      Math.max(
        0,
        program.max_balance - (member?.balance_available ?? 0) - (member?.balance_pending ?? 0),
      ),
      'max_balance',
    );
  }
  return { entries, applicable, lines, shipping, totalMinor, rated, basePoints, tierMult };
}

/**
 * §12.5 `loyalty_earn_rule.preview`: the points of an order with `rule` (a saved rule with changes
 * or a new one, `rule.id` then unused) next to the other live rules, and without it.
 */
export async function previewPurchase(
  program: Program,
  order: Order,
  facts: EarnFacts,
  rule: RuleRow,
  now: Date,
) {
  const channelId = decodePublicId('chn', order.channel.id);
  const [programChannel] = channelId
    ? await db
        .select()
        .from(schema.loyaltyProgramChannel)
        .where(eq(schema.loyaltyProgramChannel.channel_id, channelId))
        .limit(1)
    : [];
  if (!programChannel) return null;
  const customerId = order.customer?.id ? decodePublicId('cus', order.customer.id) : undefined;
  const found = customerId ? await memberOfCustomer(customerId) : undefined;
  // The order may be the member's first one, already rewarded as such: show it as it would be.
  const member = found && { ...found, first_order_awarded: false };
  const tier = member ? await tierOfMember(member) : undefined;
  const purchase = await purchaseRules(program.id);
  const first = await firstOrderRules(program.id);
  const others = (rows: RuleRow[]) => rows.filter((row) => row.id !== rule.id);
  const base = {
    program,
    programChannel,
    member,
    tier,
    order,
    now,
    facts,
    system: purchase.system,
  };
  const isFirst = rule.rule_type === 'first_order';
  const withRule = await planPurchase({
    ...base,
    rules: isFirst ? others(purchase.rules) : [...others(purchase.rules), rule],
    firstRules: isFirst
      ? [...others(first), rule].sort((a, b) => a.priority - b.priority)
      : others(first),
  });
  const without = await planPurchase({
    ...base,
    rules: others(purchase.rules),
    firstRules: others(first),
  });
  return { tier, withRule, without };
}

/**
 * §9.6 `earn_points` of `checkout.loyalty_quote`: the points this checkout would bring if it were
 * paid now. Without a membership the points of a member without a tier; null when the program does
 * not earn in the channel or for this member.
 */
export async function previewCheckoutEarn(
  program: Program,
  order: EarnOrder,
  customerId: string | null,
  facts: EarnFacts,
  now: Date,
): Promise<number | null> {
  const channelId = decodePublicId('chn', order.channel.id);
  if (program.status !== 'active' || !channelId) return null;
  const [programChannel] = await db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(
      and(
        eq(schema.loyaltyProgramChannel.channel_id, channelId),
        eq(schema.loyaltyProgramChannel.is_enabled, true),
      ),
    )
    .limit(1);
  if (programChannel?.currency.trim() !== order.currency) return null;
  const member = customerId ? await memberOfCustomer(customerId) : undefined;
  if (member && member.status !== 'active') return null;
  const { entries } = await planPurchase({
    program,
    programChannel,
    member,
    tier: member ? await tierOfMember(member) : undefined,
    order,
    now,
    facts,
    ...(await purchaseRules(program.id)),
    firstRules: await firstOrderRules(program.id),
  });
  return entries.reduce((sum, entry) => sum + Math.max(0, entry.points), 0);
}

/** §8.2 (purchase rules, campaign and tier multipliers) and §8.3: the `earn` entries of an order. */
export async function earnOrder(
  environment: Environment,
  program: Program,
  order: Order,
  now: Date,
  facts: EarnFacts = {},
  /** BR-F20-03: orders from before the program's start are available at once. */
  historical = false,
): Promise<boolean> {
  // BR-F20-02: a paused program does not earn; BR-F20-12: guests and imports do not earn now.
  if (program.status !== 'active' || order.origin === 'import') return false;
  const customerId = order.customer?.id ? decodePublicId('cus', order.customer.id) : undefined;
  const orderId = decodePublicId('ord', order.id);
  const channelId = decodePublicId('chn', order.channel.id);
  if (!customerId || !orderId || !channelId) return false;
  const member = await memberOfCustomer(customerId);
  if (member?.status !== 'active') return false;
  const [programChannel] = await db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(
      and(
        eq(schema.loyaltyProgramChannel.channel_id, channelId),
        eq(schema.loyaltyProgramChannel.is_enabled, true),
      ),
    )
    .limit(1);
  if (!programChannel) return false;

  const tier = await tierOfMember(member);
  const plan = await planPurchase({
    program,
    programChannel,
    member,
    tier,
    order,
    now,
    facts,
    ...(await purchaseRules(program.id)),
    firstRules: await firstOrderRules(program.id),
  });
  const { entries, lines, shipping, totalMinor, rated, basePoints, tierMult } = plan;

  const paidAt = order.paid_at ? new Date(order.paid_at) : now;
  let pendingStatus: 'available' | 'pending' = 'pending';
  let pendingUntil: Date | null = null;
  if (historical || program.pending_mode === 'immediate') pendingStatus = 'available';
  else if (program.pending_mode === 'fixed_days') {
    if (program.pending_days === 0) pendingStatus = 'available';
    else pendingUntil = new Date(paidAt.getTime() + program.pending_days * DAY_MS);
  }
  // return_window: `available_at` is set when the order is delivered (or by the fallback).

  const basis = {
    currency: order.currency,
    basis_total: fromMinor(totalMinor),
    basis_total_minor: totalMinor,
    earn_points_per_unit: programChannel.earn_points_per_unit,
    lines: rated.lines.map((line, index) => {
      const total = lines[index]?.total_minor;
      return total === undefined ? line : { ...line, total_minor: total };
    }),
    shipping,
    rounding_mode: program.rounding_mode,
    tax_mode: program.earn_basis_tax_mode,
    tier: tier ? { tier_id: ltr(tier.id), multiplier: tier.earn_multiplier } : null,
  };
  const multipliers: Record<string, string>[] = [
    ...rated.applied_rule_ids.map((id) => ({ rule_id: id })),
    ...(tier && tierMult !== MULT
      ? [{ kind: 'tier', tier_id: ltr(tier.id), value: tier.earn_multiplier }]
      : []),
  ];
  let created = false;
  for (const entry of entries) {
    if (entry.points <= 0) continue;
    const isBase = entry === entries[0];
    // BR-F20-14: the first order rule follows the program's pending mode for that order.
    const immediate =
      entry.rule?.pending_override === 'immediate' && !isBase && entry.ruleType !== 'first_order';
    const status = immediate ? 'available' : pendingStatus;
    const breakdown: EarnBreakdown = {
      ...basis,
      raw: isBase ? rated.raw : String(entry.points),
      rounded: isBase ? basePoints : entry.points,
      campaign_mult: isBase ? rated.campaign_mult : '1.000',
      caps_applied: entry.caps,
      ...(isBase ? { applied_rule_ids: rated.applied_rule_ids } : {}),
    };
    const movement = await creditPoints({
      program,
      memberId: member.id,
      points: entry.points,
      status,
      availableAt: immediate ? null : pendingUntil,
      entryType: 'earn',
      sourceType: 'order',
      sourceId: orderId,
      orderId,
      ruleType: entry.ruleType,
      earnRuleId: entry.rule?.id ?? null,
      breakdown,
      key: entry.key,
      actor: SYSTEM,
      countsAsActivity: true,
      ...(entry.rule?.expiry_months_override
        ? { expiryMonthsOverride: entry.rule.expiry_months_override }
        : {}),
    });
    if (!movement.created) continue;
    created = true;
    if (entry.rule) await countAward(environment, entry.rule, entry.points);
    if (entry.ruleType === 'first_order') {
      await db
        .update(schema.loyaltyMember)
        .set({ first_order_awarded: true })
        .where(eq(schema.loyaltyMember.id, member.id));
    }
    const [lot] = movement.entry.lot_id
      ? await db
          .select()
          .from(schema.loyaltyPointsLot)
          .where(eq(schema.loyaltyPointsLot.id, movement.entry.lot_id))
          .limit(1)
      : [];
    await emit(jobContext(environment), 'loyalty.points_earned', member.id, {
      member_id: lmb(member.id),
      customer_id: cus(member.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      points: entry.points,
      status,
      earn_rule_id: entry.rule ? ler(entry.rule.id) : null,
      rule_type: entry.ruleType,
      source_type: 'order',
      source_id: order.id,
      order_id: order.id,
      available_at: lot?.available_at ? lot.available_at.toISOString() : null,
      expires_at: lot?.expires_at ? lot.expires_at.toISOString() : null,
      breakdown_summary: {
        basis: basis.basis_total,
        currency: order.currency,
        multipliers: isBase ? multipliers : [],
      },
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
      },
    });
  }
  // BR-F20-41: an earn credit may lift the member to a higher tier at once.
  if (created) await upgradeAfterCredit(environment, program, member.id, now);
  return created;
}

/** Award counters of a rule; a used-up budget deactivates it (BR-F20-17). */
export async function countAward(environment: Environment, rule: RuleRow, points: number) {
  const [row] = await db
    .update(schema.loyaltyEarnRule)
    .set({
      awarded_points_total: sql`${schema.loyaltyEarnRule.awarded_points_total} + ${points}`,
      awarded_count: sql`${schema.loyaltyEarnRule.awarded_count} + 1`,
    })
    .where(eq(schema.loyaltyEarnRule.id, rule.id))
    .returning();
  if (
    !row ||
    row.budget_points_total === null ||
    row.awarded_points_total < row.budget_points_total ||
    !row.is_active
  ) {
    return;
  }
  await db
    .update(schema.loyaltyEarnRule)
    .set({ is_active: false, version: sql`${schema.loyaltyEarnRule.version} + 1` })
    .where(eq(schema.loyaltyEarnRule.id, rule.id));
  await emit(jobContext(environment), 'loyalty.earn_rule.budget_exhausted', rule.id, {
    earn_rule_id: ler(rule.id),
    budget_points_total: row.budget_points_total,
  });
}

/**
 * BR-F20-13 `return_window`: the pending purchase lots of the order become available at
 * max(paid_at + pending_days, anchor + return window). Delivery sets the anchor; fulfilment sets
 * a fallback (fulfilled_at + delivery_fallback_days) only while no delivery anchored it.
 */
export async function anchorOrderLots(
  program: Program,
  order: Order,
  kind: 'delivered' | 'fulfilled',
  occurredAt: Date,
  returnWindowDays: number,
): Promise<number> {
  if (program.pending_mode !== 'return_window') return 0;
  const orderId = decodePublicId('ord', order.id);
  if (!orderId) return 0;
  const paidAt = order.paid_at ? new Date(order.paid_at) : occurredAt;
  const anchor =
    kind === 'delivered'
      ? occurredAt
      : new Date(
          (order.fulfilled_at ? new Date(order.fulfilled_at) : occurredAt).getTime() +
            program.delivery_fallback_days * DAY_MS,
        );
  const availableAt = new Date(
    Math.max(
      paidAt.getTime() + program.pending_days * DAY_MS,
      anchor.getTime() + returnWindowDays * DAY_MS,
    ),
  );
  const updated = await db
    .update(schema.loyaltyPointsLot)
    .set({ available_at: availableAt })
    .where(
      and(
        eq(schema.loyaltyPointsLot.order_id, orderId),
        eq(schema.loyaltyPointsLot.source_type, 'order'),
        eq(schema.loyaltyPointsLot.status, 'pending'),
        kind === 'fulfilled' ? isNull(schema.loyaltyPointsLot.available_at) : undefined,
      ),
    )
    .returning({ id: schema.loyaltyPointsLot.id });
  return updated.length;
}

/** The units of a line that are still part of the order (cancelled and edited out units are not). */
const openUnits = (line: Pick<Order['lines'][number], 'quantity' | 'quantity_cancelled'>) =>
  line.quantity - line.quantity_cancelled;

/**
 * The share (0–1) of a line given back in money: refunded units of those still ordered, plus
 * refunds of an amount without units (01: a partial price refund of the line).
 */
export function refundedShare(order: Order, line: Order['lines'][number]): number {
  const open = openUnits(line);
  if (open <= 0) return 0;
  const units = Math.min(open, line.quantity_refunded) / open;
  const gross = toMinor(line.total_price.gross);
  const amount = order.refunds
    .filter((refund) => refund.status === 'succeeded')
    .flatMap((refund) => refund.lines)
    .filter(
      (entry) => entry.order_line_id === line.id && entry.quantity === 0 && !entry.is_cancellation,
    )
    .reduce((sum, entry) => sum + toMinor(entry.amount), 0);
  return Math.min(1, units + (gross > 0 ? Math.max(0, amount) / gross : 0));
}

/**
 * Money given back on the order as a whole (goodwill, price adjustment) as a share of its total.
 * The settlement of an edit is not one (the lines already carry the new prices), nor is a
 * duplicate charge.
 */
export function adjustedShare(order: Order): number {
  const total = toMinor(order.totals.total.gross);
  if (total <= 0) return 0;
  const amount = order.refunds
    .filter(
      (refund) =>
        refund.status === 'succeeded' &&
        !refund.is_settlement &&
        refund.reason_code !== 'duplicate_charge',
    )
    .reduce((sum, refund) => sum + toMinor(refund.adjustment_amount), 0);
  return Math.min(1, Math.max(0, amount) / total);
}

/**
 * §8.4 / E9: what an earn entry's basis has lost, in minor units, against the order as it is now:
 * per line the smaller total after cancelled units and edits, then the refunded share; shipping by
 * the part refunded; then refunds of the order as a whole. A larger order adds nothing.
 */
export function lostBasis(order: Order, breakdown: EarnBreakdown): number {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  let kept = 0;
  let original = 0;
  for (const line of breakdown.lines) {
    original += line.basis_minor;
    const current = byId.get(line.line_id);
    if (!current || line.basis_minor === 0) {
      kept += line.basis_minor;
      continue;
    }
    // Entries from before F20.3 part 2 carry no `total_minor`: only their refunds count.
    const now = toMinor(
      breakdown.tax_mode === 'gross' ? current.total_price.gross : current.total_price.net,
    );
    const still =
      line.total_minor === undefined || line.total_minor === 0
        ? 1
        : Math.min(1, Math.max(0, now) / line.total_minor);
    kept += Math.round(line.basis_minor * still * (1 - refundedShare(order, current)));
  }
  if (breakdown.shipping) {
    original += breakdown.shipping.basis_minor;
    const gross = toMinor(order.totals.shipping.gross);
    const refunded = order.refunds
      .filter((refund) => refund.status === 'succeeded')
      .reduce((sum, refund) => sum + toMinor(refund.shipping_amount), 0);
    const share = gross > 0 ? Math.min(1, Math.max(0, refunded) / gross) : 0;
    kept += Math.round(breakdown.shipping.basis_minor * (1 - share));
  }
  const adjusted = Math.round(original * adjustedShare(order));
  return Math.min(original, original - kept + adjusted);
}

/**
 * §8.10: the share of the loyalty discount given back, per redemption (`source_id`): its
 * allocation on each line times that line's refunded share, or the refund of the whole order.
 */
export function redemptionShare(order: Order): (redemptionId: string) => number {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  const overall = adjustedShare(order);
  const everything = order.payment.refund_status === 'full' ? 1 : 0;
  return (redemptionId) => {
    let total = 0;
    let refunded = 0;
    for (const discount of order.discounts) {
      if (discount.source !== 'loyalty' || discount.source_id !== redemptionId) continue;
      // Free delivery and a free product come back only with the whole order.
      if (discount.scope !== 'order') return everything;
      for (const { line_id, amount } of discount.allocations) {
        const line = byId.get(line_id);
        const minor = toMinor(amount);
        total += minor;
        if (line) refunded += minor * refundedShare(order, line);
      }
    }
    return total > 0 ? Math.min(1, refunded / total + overall) : 0;
  };
}

/**
 * §8.4: purchase points of the order reversed to the cumulative target (cancel: everything;
 * refund, edit: pro rata to the lost basis, ROUND_HALF_UP), less what earlier reversals took.
 */
export async function reverseOrder(
  environment: Environment,
  program: Program,
  order: Order,
  trigger:
    | { kind: 'cancelled' }
    | { kind: 'refunded'; refundId: string }
    | { kind: 'edited'; ref: string },
): Promise<number> {
  const orderId = decodePublicId('ord', order.id);
  if (!orderId) return 0;
  const earned = await db
    .select()
    .from(schema.loyaltyPointsLedger)
    .where(
      and(
        eq(schema.loyaltyPointsLedger.order_id, orderId),
        eq(schema.loyaltyPointsLedger.entry_type, 'earn'),
      ),
    )
    .orderBy(asc(schema.loyaltyPointsLedger.occurred_at));
  let reversed = 0;
  for (const entry of earned) {
    let target = entry.points;
    if (trigger.kind !== 'cancelled') {
      const breakdown = entry.breakdown as EarnBreakdown | null;
      const original = breakdown?.basis_total_minor ?? 0;
      if (!breakdown || original <= 0) continue;
      const lost = Math.min(original, lostBasis(order, breakdown));
      target = Math.floor((2 * entry.points * lost + original) / (2 * original));
    }
    const [already] = await db
      .select({
        points: sql<number>`coalesce(-sum(${schema.loyaltyPointsLedger.points}), 0)::int`,
      })
      .from(schema.loyaltyPointsLedger)
      .where(
        and(
          eq(schema.loyaltyPointsLedger.related_entry_id, entry.id),
          eq(schema.loyaltyPointsLedger.entry_type, 'earn_reversal'),
        ),
      );
    const delta = target - (already?.points ?? 0);
    if (delta <= 0) continue;
    const reason = REVERSAL_REASONS[trigger.kind];
    const ref =
      trigger.kind === 'cancelled'
        ? 'cancel'
        : trigger.kind === 'refunded'
          ? trigger.refundId
          : `edit:${trigger.ref}`;
    const movement = await debitPoints({
      program,
      memberId: entry.member_id,
      points: delta,
      allowDebt: true,
      preferLotId: entry.lot_id,
      entryType: 'earn_reversal',
      sourceType: 'order',
      sourceId: orderId,
      orderId,
      relatedEntryId: entry.id,
      ruleType: entry.rule_type,
      reasonCode: reason,
      key: `rev:order:${orderId}:${ref}:${entry.id}`,
      actor: SYSTEM,
    });
    if (!movement.created) continue;
    reversed += delta;
    await emit(jobContext(environment), 'loyalty.points_reversed', entry.member_id, {
      member_id: lmb(entry.member_id),
      customer_id: cus(entry.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      related_entry_id: lle(entry.id),
      points: delta,
      direction: 'earn_reversed',
      reason,
      order_id: ord(orderId),
      refund_id: trigger.kind === 'refunded' ? trigger.refundId : null,
      debt_after: movement.member.points_debt,
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
      },
    });
  }
  return reversed;
}

/** `ref` of order work queued after the fact: a guest claim (BR-F20-16) and the activation (BR-F20-03). */
const GUEST_CLAIM = 'guest_claim';
const ORDER_HISTORY = 'order_history';

/** An order that earns after the fact may have been refunded before: those refunds count too. */
async function reverseEarlier(
  environment: Environment,
  program: Program,
  order: Order,
  ref: string,
): Promise<void> {
  if (ref !== GUEST_CLAIM && ref !== ORDER_HISTORY) return;
  if (!order.refunds.some((refund) => refund.status === 'succeeded')) return;
  await reverseOrder(environment, program, order, { kind: 'refunded', refundId: ref });
}

/** One queued order event against the order as it is now. */
export async function applyOrderWork(
  environment: Environment,
  program: Program,
  work: Pick<WorkRow, 'kind' | 'ref' | 'occurred_at'>,
  order: Order,
  returnWindowDays: number,
  now: Date,
  facts: () => Promise<EarnFacts> = () => Promise.resolve({}),
): Promise<void> {
  switch (work.kind) {
    case 'paid': {
      const historical = work.ref === ORDER_HISTORY;
      if (historical && (!order.paid_at || order.status === 'cancelled')) return;
      if (program.earn_trigger === 'order_paid' || (historical && order.fulfilled_at !== null)) {
        await earnOrder(environment, program, order, now, await facts(), historical);
        await reverseEarlier(environment, program, order, work.ref);
      }
      return;
    }
    case 'fulfilled':
      if (program.earn_trigger === 'order_fulfilled') {
        await earnOrder(environment, program, order, now, await facts());
        await reverseEarlier(environment, program, order, work.ref);
      }
      await anchorOrderLots(program, order, 'fulfilled', work.occurred_at, returnWindowDays);
      return;
    case 'delivered':
      await anchorOrderLots(program, order, 'delivered', work.occurred_at, returnWindowDays);
      return;
    case 'cancelled':
      await reverseOrder(environment, program, order, { kind: 'cancelled' });
      return;
    case 'refunded':
      await reverseOrder(environment, program, order, { kind: 'refunded', refundId: work.ref });
      return;
    case 'edited':
      await reverseOrder(environment, program, order, { kind: 'edited', ref: work.ref });
      return;
  }
}

/** Drains the order work of one environment (inside its scope). */
export async function drainOrderWork(
  handlers: OperationHandlers,
  environment: Environment,
  program: Program,
  now: Date,
  deps?: Pick<LoyaltyDependencies, 'catalogue'>,
): Promise<number> {
  const rows = await db
    .select()
    .from(schema.loyaltyOrderWork)
    .where(isNull(schema.loyaltyOrderWork.processed_at))
    // Orders of the time before the program's start give way to new events.
    .orderBy(
      sql`${schema.loyaltyOrderWork.ref} = ${ORDER_HISTORY}`,
      asc(schema.loyaltyOrderWork.created_at),
      // Steps queued together: in the order they happened, the payment first.
      asc(schema.loyaltyOrderWork.occurred_at),
      sql`${schema.loyaltyOrderWork.kind} <> 'paid'`,
    )
    .limit(1_000);
  const context = readerContext(environment, ['orders:read', 'channels:read']);
  const windows = new Map<string, number>();
  let done = 0;
  for (const row of rows) {
    try {
      await db.transaction(async () => {
        const order = await invoke(handlers, orderGet, { id: ord(row.order_id) }, context);
        let window = windows.get(order.channel.id);
        if (window === undefined) {
          const settings = await invoke(
            handlers,
            channelOrderSettingsGet,
            { channel_id: order.channel.id },
            context,
          );
          window = settings.return_window_days;
          windows.set(order.channel.id, window);
        }
        await applyOrderWork(environment, program, row, order, window, now, () =>
          earnFacts(handlers, context, program, order, deps),
        );
        // F20.9 AC-F20-09, §8.10: points spent at checkout come back with the order's money.
        if (row.kind === 'cancelled') {
          await restoreCheckoutPoints(context, program, row.order_id, { kind: 'cancelled' });
        } else if (row.kind === 'refunded') {
          await restoreCheckoutPoints(context, program, row.order_id, {
            kind: 'refunded',
            refundId: row.ref,
            share: redemptionShare(order),
          });
        }
        // F20.11 §8.12: the referral steps of the same order event.
        if (row.ref !== ORDER_HISTORY) {
          await referralOrderWork(handlers, context, row.kind, row.occurred_at, order, window, now);
        }
        await db
          .update(schema.loyaltyOrderWork)
          .set({ processed_at: now, attempts: row.attempts + 1 })
          .where(eq(schema.loyaltyOrderWork.id, row.id));
      });
      done += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      await db
        .update(schema.loyaltyOrderWork)
        .set({
          attempts,
          last_error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          ...(attempts >= MAX_ATTEMPTS ? { processed_at: now } : {}),
        })
        .where(eq(schema.loyaltyOrderWork.id, row.id));
    }
  }
  return done;
}

/**
 * The customer's number of this order (F18 `order.list`: earlier orders not cancelled, + 1; at
 * most 101) and, when a live purchase rule selects by category, brand, collection or tag, the F13
 * catalogue facts of its lines.
 */
export async function earnFacts(
  handlers: OperationHandlers,
  context: OperationContext,
  program: Program,
  order: Order,
  deps?: Pick<LoyaltyDependencies, 'catalogue'>,
  /** Rules considered next to the live ones (a preview). */
  extra: RuleRow[] = [],
): Promise<EarnFacts> {
  const facts: EarnFacts = {};
  if (order.customer?.id) {
    const placed = order.placed_at ?? order.created_at;
    const earlier = await invoke(
      handlers,
      orderList,
      {
        first: 100,
        filter: JSON.stringify({
          and: [{ customer_id: { eq: order.customer.id } }, { placed_at: { lt: placed } }],
        }),
      },
      context,
    );
    facts.orderNumber =
      earlier.items.filter((item) => item.id !== order.id && item.status !== 'cancelled').length +
      1;
  }
  const lines = deps && (await lineFacts(program, order, deps, extra));
  if (lines) facts.lines = lines;
  return facts;
}

/** The F13 catalogue facts of the lines, when a live purchase rule (or `extra`) selects by them. */
export async function lineFacts(
  program: Program,
  order: Pick<EarnOrder, 'lines'>,
  deps: Pick<LoyaltyDependencies, 'catalogue'>,
  extra: RuleRow[] = [],
): Promise<Map<string, Line> | undefined> {
  const { rules } = await purchaseRules(program.id);
  if ([...rules, ...extra].some(needsLineFacts)) {
    const variants = order.lines.flatMap((line) => {
      const id = line.variant_id ? decodePublicId('var', line.variant_id) : undefined;
      return id ? [id] : [];
    });
    const byVariant = await deps.catalogue.forVariants(variants);
    return new Map(
      order.lines.map((line) => {
        const raw = line.variant_id ? decodePublicId('var', line.variant_id) : undefined;
        const known = raw ? byVariant.get(raw) : undefined;
        return [
          line.id,
          {
            product_id: line.product_id,
            variant_id: line.variant_id,
            category_ids: (known?.category_tree_ids ?? []).map((id) => encodePublicId('cat', id)),
            brand_id: known?.brand_id ? encodePublicId('brd', known.brand_id) : null,
            collection_ids: (known?.collection_ids ?? []).map((id) => encodePublicId('col', id)),
            tag_ids: (known?.tag_ids ?? []).map((id) => encodePublicId('tag', id)),
          },
        ];
      }),
    );
  }
  return undefined;
}

/**
 * F20.3 guest claim (BR-F20-16, AC-F20-32): for each queued `guest_claim` of a member, the
 * customer's orders placed since `enrolled_at − guest_claim_lookback_days` that are paid and not
 * cancelled are queued as order work (`ref` `guest_claim`), so the normal earn path credits them
 * once (ledger keys per order); a fulfilled order is anchored from its fulfilment, so points
 * whose return window has passed become available on the same run.
 */
export type GuestOrder = Pick<Order, 'id' | 'status' | 'paid_at' | 'fulfilled_at' | 'delivered_at'>;
/** A claimed customer's orders: paid and fulfilment times of those placed since `since`. */
export type GuestOrders = (customerId: string, since: Date) => Promise<GuestOrder[]>;

/** The F18 reader of `GuestOrders`: `order.list` by customer and placement, then `order.get`. */
export function guestOrdersOf(handlers: OperationHandlers, context: OperationContext): GuestOrders {
  return async (customerId, since) => {
    const listed = await invoke(
      handlers,
      orderList,
      {
        first: 100,
        filter: JSON.stringify({
          and: [
            { customer_id: { eq: cus(customerId) } },
            { placed_at: { gte: since.toISOString() } },
          ],
        }),
      },
      context,
    );
    const found = [];
    for (const item of listed.items) {
      if (item.status === 'cancelled') continue;
      const full = await invoke(handlers, orderGet, { id: item.id }, context);
      found.push({
        id: full.id,
        status: full.status,
        paid_at: full.paid_at,
        fulfilled_at: full.fulfilled_at,
        delivered_at: full.delivered_at,
      });
    }
    return found;
  };
}

export async function drainGuestClaims(
  ordersOf: GuestOrders,
  program: Program,
  now: Date,
): Promise<number> {
  const rows = await db
    .select()
    .from(schema.loyaltyEventWork)
    .where(
      and(
        isNull(schema.loyaltyEventWork.processed_at),
        eq(schema.loyaltyEventWork.kind, 'guest_claim'),
      ),
    )
    .orderBy(asc(schema.loyaltyEventWork.created_at))
    .limit(50);
  let queued = 0;
  for (const row of rows) {
    const member = await memberOfCustomer(row.subject_id);
    if (member?.status === 'active' && program.allow_guest_earning_claim) {
      const since = new Date(
        member.enrolled_at.getTime() - program.guest_claim_lookback_days * DAY_MS,
      );
      for (const item of await ordersOf(row.subject_id, since)) {
        const orderId = decodePublicId('ord', item.id);
        if (!orderId || item.status === 'cancelled' || !item.paid_at) continue;
        const steps: [string, string][] = [['paid', item.paid_at]];
        if (item.fulfilled_at) steps.push(['fulfilled', item.fulfilled_at]);
        if (item.delivered_at) steps.push(['delivered', item.delivered_at]);
        for (const [kind, at] of steps) {
          const inserted = await db.execute(sql`
            insert into loyalty_order_work (id, order_id, kind, ref, occurred_at)
            values (gen_random_uuid(), ${orderId}::uuid, ${kind}, ${GUEST_CLAIM}, ${at}::timestamptz)
            on conflict (environment_id, order_id, kind, ref) do nothing`);
          queued += inserted.rowCount ?? 0;
        }
      }
    }
    await db
      .update(schema.loyaltyEventWork)
      .set({ processed_at: now, attempts: row.attempts + 1 })
      .where(eq(schema.loyaltyEventWork.id, row.id));
  }
  return queued;
}

/** Pages of `order.list` one run of the points job queues for `order_history`. */
const HISTORY_PAGES = 20;

/**
 * BR-F20-03 `backfill_historical_orders_days`: the orders placed between `payload.from` and
 * `payload.to` (the activation) are queued as order work (`ref` `order_history`), a few thousand
 * per run; the next run goes on from the last one. They earn like any order, available at once.
 */
export async function drainOrderHistory(
  handlers: OperationHandlers,
  context: ReturnType<typeof readerContext>,
  now: Date,
): Promise<number> {
  const [work] = await db
    .select()
    .from(schema.loyaltyEventWork)
    .where(
      and(
        isNull(schema.loyaltyEventWork.processed_at),
        eq(schema.loyaltyEventWork.kind, 'order_history'),
      ),
    )
    .limit(1);
  if (!work) return 0;
  const { from, to } = work.payload as { from: string; to: string };
  let queued = 0;
  let after: string | null = null;
  let last = from;
  for (let page = 0; page < HISTORY_PAGES; page += 1) {
    const listed: OrderPage = await invoke(
      handlers,
      orderList,
      {
        first: 100,
        sort: [{ field: 'placed_at', direction: 'asc' }],
        filter: JSON.stringify({
          and: [{ placed_at: { gte: from } }, { placed_at: { lt: to } }],
        }),
        ...(after ? { after } : {}),
      },
      context,
    );
    for (const item of listed.items) {
      const orderId = decodePublicId('ord', item.id);
      if (item.placed_at) last = item.placed_at;
      if (!orderId || item.status === 'cancelled') continue;
      const inserted = await db.execute(sql`
        insert into loyalty_order_work (id, order_id, kind, ref, occurred_at)
        values (gen_random_uuid(), ${orderId}::uuid, 'paid', ${ORDER_HISTORY},
                ${item.placed_at ?? from}::timestamptz)
        on conflict (environment_id, order_id, kind, ref) do nothing`);
      queued += inserted.rowCount ?? 0;
    }
    after = listed.page_info.has_next_page ? listed.page_info.end_cursor : null;
    if (!after) break;
  }
  await db
    .update(schema.loyaltyEventWork)
    .set(
      after ? { payload: { from: last, to } } : { processed_at: now, attempts: work.attempts + 1 },
    )
    .where(eq(schema.loyaltyEventWork.id, work.id));
  return queued;
}
type OrderPage = ReturnType<typeof orderList.output.parse>;
