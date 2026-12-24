import {
  channelOrderSettingsGet,
  decodePublicId,
  encodePublicId,
  orderGet,
  type Order,
} from '@commerce/contracts';
import { and, asc, db, eq, isNull, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { ler } from './earn-rules.js';
import { referralOrderWork } from './referrals.js';
import { creditPoints, debitPoints, lle } from './points.js';
import {
  MULT,
  purchaseRules,
  ratePurchase,
  roundScaled,
  ruleMatchesOrder,
  scaled,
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
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const ord = (id: string) => encodePublicId('ord', id);

/** "412.50" → 41250 (minor units, 2 decimals; amounts of F18 are strings with 2 decimals). */
export const toMinor = (value: string): number => Math.round(Number(value) * 100);
const fromMinor = (minor: number) => (minor / 100).toFixed(2);

export type EarnLine = { line_id: string; basis: string; basis_minor: number; quantity: number };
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
  campaign_mult: string;
  tier: { tier_id: string; multiplier: string } | null;
  caps_applied: string[];
  applied_rule_ids?: string[];
};

/** §8.1 earn basis: the lines that earn (net or gross after discounts) and shipping if included. */
export function earnBasis(program: Program, order: Order) {
  const excluded = new Set(program.earn_excluded_product_kinds);
  const lines: EarnLine[] = order.lines
    .filter((line) => !line.is_gift && !line.is_gift_card && !excluded.has(line.product_type_kind))
    .map((line) => {
      const amount =
        program.earn_basis_tax_mode === 'net' ? line.total_price.net : line.total_price.gross;
      const minor = Math.max(0, toMinor(amount));
      return {
        line_id: line.id,
        basis: fromMinor(minor),
        basis_minor: minor,
        quantity: line.quantity,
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
  const shipping =
    program.earn_include_shipping && shippingMinor > 0
      ? { basis: fromMinor(shippingMinor), basis_minor: shippingMinor }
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

/** §8.2 (purchase rules, campaign and tier multipliers) and §8.3: the `earn` entries of an order. */
export async function earnOrder(
  environment: Environment,
  program: Program,
  order: Order,
  now: Date,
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

  const { lines, shipping } = earnBasis(program, order);
  const totalMinor =
    lines.reduce((sum, line) => sum + line.basis_minor, 0) + (shipping?.basis_minor ?? 0);
  const placedAt = new Date(order.placed_at ?? order.paid_at ?? now.toISOString());
  // §8.2: the member's tier at earning time multiplies the base points (F20.6).
  const tier = await tierOfMember(member);
  const tierMult = tier ? scaled(tier.earn_multiplier, MULT) : MULT;
  const { system, rules } = await purchaseRules(program.id);
  const applicable = rules.filter((rule) =>
    ruleMatchesOrder(rule, order, totalMinor, placedAt, tier ? ltr(tier.id) : null),
  );
  const byLine = new Map(order.lines.map((line) => [line.id, line]));
  const rated = ratePurchase(
    applicable.filter((rule) => rule.award_mode !== 'fixed'),
    programChannel.earn_points_per_unit,
    lines.map((line) => ({
      ...line,
      line: {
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
  type Entry = { rule: RuleRow | null; points: number; key: string; caps: string[] };
  const entries: Entry[] = [
    { rule: system, points: basePoints, key: `earn:order:${orderId}:purchase`, caps: [] },
    ...applicable
      .filter((rule) => rule.award_mode === 'fixed' && rule.points_fixed !== null)
      .sort((a, b) => a.priority - b.priority)
      .map((rule) => ({
        rule,
        points: rule.points_fixed ?? 0,
        key: `earn:order:${orderId}:rule:${rule.id}`,
        caps: [] as string[],
      })),
  ];
  for (const entry of entries) {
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
      Math.max(0, program.max_balance - member.balance_available - member.balance_pending),
      'max_balance',
    );
  }

  const paidAt = order.paid_at ? new Date(order.paid_at) : now;
  let pendingStatus: 'available' | 'pending' = 'pending';
  let pendingUntil: Date | null = null;
  if (program.pending_mode === 'immediate') pendingStatus = 'available';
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
    lines: rated.lines,
    shipping,
    rounding_mode: program.rounding_mode,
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
    const immediate = entry.rule?.pending_override === 'immediate' && !isBase;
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
      ruleType: 'purchase',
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
      rule_type: 'purchase',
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

/** The refunded share of an earn entry's basis, in minor units, from the order as it is now. */
function refundedBasis(order: Order, breakdown: EarnBreakdown): number {
  const byId = new Map(order.lines.map((line) => [line.id, line]));
  let refunded = 0;
  for (const line of breakdown.lines) {
    const current = byId.get(line.line_id);
    if (!current || line.quantity === 0) continue;
    const quantity = Math.min(line.quantity, current.quantity_refunded);
    refunded += Math.round((line.basis_minor * quantity) / line.quantity);
  }
  if (breakdown.shipping) {
    const shippingGross = toMinor(order.totals.shipping.gross);
    const shippingRefunded = order.refunds
      .filter((refund) => refund.status === 'succeeded')
      .reduce((sum, refund) => sum + toMinor(refund.shipping_amount), 0);
    if (shippingGross > 0 && shippingRefunded > 0) {
      refunded += Math.round(
        (breakdown.shipping.basis_minor * Math.min(shippingRefunded, shippingGross)) /
          shippingGross,
      );
    }
  }
  return refunded;
}

/**
 * §8.4: purchase points of the order reversed to the cumulative target (cancel: everything;
 * refund: pro rata to the refunded basis, ROUND_HALF_UP), less what earlier reversals took.
 */
export async function reverseOrder(
  environment: Environment,
  program: Program,
  order: Order,
  trigger: { kind: 'cancelled' } | { kind: 'refunded'; refundId: string },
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
    if (trigger.kind === 'refunded') {
      const breakdown = entry.breakdown as EarnBreakdown | null;
      const original = breakdown?.basis_total_minor ?? 0;
      if (!breakdown || original <= 0) continue;
      const refunded = Math.min(original, refundedBasis(order, breakdown));
      target = Math.floor((2 * entry.points * refunded + original) / (2 * original));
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
    const reason = trigger.kind === 'cancelled' ? 'order_cancelled' : 'order_refunded';
    const ref = trigger.kind === 'cancelled' ? 'cancel' : trigger.refundId;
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

/** One queued order event against the order as it is now. */
export async function applyOrderWork(
  environment: Environment,
  program: Program,
  work: Pick<WorkRow, 'kind' | 'ref' | 'occurred_at'>,
  order: Order,
  returnWindowDays: number,
  now: Date,
): Promise<void> {
  switch (work.kind) {
    case 'paid':
      if (program.earn_trigger === 'order_paid') await earnOrder(environment, program, order, now);
      return;
    case 'fulfilled':
      if (program.earn_trigger === 'order_fulfilled') {
        await earnOrder(environment, program, order, now);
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
  }
}

/** Drains the order work of one environment (inside its scope). */
export async function drainOrderWork(
  handlers: OperationHandlers,
  environment: Environment,
  program: Program,
  now: Date,
): Promise<number> {
  const rows = await db
    .select()
    .from(schema.loyaltyOrderWork)
    .where(isNull(schema.loyaltyOrderWork.processed_at))
    .orderBy(asc(schema.loyaltyOrderWork.created_at))
    .limit(200);
  const context = jobContext(environment);
  context.principal.permissions = new Set(['orders:read', 'channels:read']);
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
        await applyOrderWork(environment, program, row, order, window, now);
        // F20.9 AC-F20-09: points spent at checkout come back when the order is cancelled.
        if (row.kind === 'cancelled') await restoreCheckoutPoints(context, program, row.order_id);
        // F20.11 §8.12: the referral steps of the same order event.
        await referralOrderWork(handlers, context, row.kind, row.occurred_at, order, window, now);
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
