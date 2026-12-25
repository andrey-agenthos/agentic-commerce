import { encodePublicId, loyaltyError, type Checkout } from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type {
  CheckoutLoyalty,
  CheckoutLoyaltyQuote,
  CheckoutLoyaltyRewardOffer,
  CheckoutVariant,
} from '../checkout/ports.js';
import {
  unitsOf,
  type LoyaltyRequote,
  type LoyaltyRewards,
  type PricingContext,
} from '../checkout/pricing/steps.js';
import type { OperationContext } from '../gateway/handlers.js';
import { roundCurrency, formatDecimal } from '../taxes/engine/money.js';
import {
  heldRewards,
  holdReward,
  rewardFacts,
  rewardOffers,
  rewardsOf,
  type RewardSetup,
} from './checkout-rewards.js';
import { placedOrderCount } from '../orders/loyalty-links.js';
import { lineFacts, previewCheckoutEarn, type EarnOrder } from './order-earn.js';
import { creditPoints, debitPoints, lle } from './points.js';
import type { LoyaltyDependencies } from './ports.js';
import { lrw } from './rewards.js';

// F20 §8.9 points at checkout (slice F20.9): the quote, the hold of a checkout (a `held`
// `checkout_points` redemption counted in the member's `balance_held`), the requote of every
// F15 price calculation, the commit with the order (FIFO debit, BR-F20-34) and the release
// (removed, expired or another customer). F15 calls these through its `CheckoutLoyalty` port.

type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type ChannelRow = schema.LoyaltyProgramChannelRow;
type RedemptionRow = schema.LoyaltyRedemptionRow;

const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const ord = (id: string) => encodePublicId('ord', id);
const chk = (id: string) => encodePublicId('chk', id);

/** Holds are a safety net past the checkout's own expiry (F15 releases them when it expires). */
const HOLD_MIN_MS = 7 * 86_400_000;
const UNIT = 10_000n;

type Setup = { program: ProgramRow; channel: ChannelRow; member: MemberRow | null };
type Reason = NonNullable<CheckoutLoyaltyQuote['reason']>;

async function setupOf(ctx: PricingContext): Promise<Setup | Reason> {
  const [program] = await db
    .select()
    .from(schema.loyaltyProgram)
    .where(eq(schema.loyaltyProgram.environment_id, ctx.environmentId))
    .limit(1);
  if (program?.status !== 'active') return 'program_inactive';
  const [channel] = await db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(
      and(
        eq(schema.loyaltyProgramChannel.program_id, program.id),
        eq(schema.loyaltyProgramChannel.channel_id, ctx.channelId),
      ),
    )
    .limit(1);
  if (!channel?.is_enabled || !channel.is_redemption_enabled) return 'channel_disabled';
  if (channel.currency.trim() !== ctx.currency) return 'channel_disabled';
  if (ctx.customerId === null) return { program, channel, member: null };
  const [member] = await db
    .select()
    .from(schema.loyaltyMember)
    .where(
      and(
        eq(schema.loyaltyMember.program_id, program.id),
        eq(schema.loyaltyMember.customer_id, ctx.customerId),
      ),
    )
    .limit(1);
  return { program, channel, member: member ?? null };
}

async function heldOf(checkoutId: string, lock = false): Promise<RedemptionRow | undefined> {
  const query = db
    .select()
    .from(schema.loyaltyRedemption)
    .where(
      and(
        eq(schema.loyaltyRedemption.checkout_id, checkoutId),
        eq(schema.loyaltyRedemption.redemption_type, 'checkout_points'),
        eq(schema.loyaltyRedemption.status, 'held'),
      ),
    )
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

/** `balance_held` = Σ points of the member's held redemptions (never drifts). */
async function refreshHeld(memberId: string): Promise<MemberRow | undefined> {
  const [row] = await db
    .update(schema.loyaltyMember)
    .set({
      balance_held: sql`coalesce((select sum(r.points) from ${schema.loyaltyRedemption} r where r.member_id = ${memberId} and r.status = 'held'), 0)::int`,
      version: sql`${schema.loyaltyMember.version} + 1`,
    })
    .where(eq(schema.loyaltyMember.id, memberId))
    .returning();
  return row;
}

/** BR-F20-31 money of `points` in the channel currency, HALF_UP to the minor unit (4-dec units). */
function valueOf(points: number, channel: ChannelRow, decimals: number): bigint {
  return roundCurrency(BigInt(points) * unitsOf(channel.point_value_amount), 1n, decimals);
}

type Bounds = {
  reason: Reason | null;
  minPoints: number;
  maxPoints: number;
  step: number;
  spendable: number;
};

/** §8.9 `checkout_quote`: the slider of a member for `discountable` (4-decimal units). */
function boundsOf(setup: Setup, discountable: bigint, ownHeld: number): Bounds {
  const { channel, member } = setup;
  const step = Math.max(1, channel.redeem_step_points);
  const minPoints = Math.max(channel.min_redeem_points, step);
  const spendable = member
    ? Math.max(0, member.balance_available - member.balance_held + ownHeld)
    : 0;
  const pct = unitsOf(channel.max_redeem_percent_of_order);
  const maxByPct = (discountable * pct) / (100n * UNIT);
  const value = unitsOf(channel.point_value_amount);
  const pointsByPct = value > 0n ? Number(maxByPct / value) : 0;
  const maxPoints = Math.floor(Math.min(spendable, pointsByPct) / step) * step;
  let reason: Reason | null = null;
  if (!member) reason = 'not_member';
  else if (member.status !== 'active') reason = 'member_suspended';
  else if (member.points_debt > 0) reason = 'points_debt';
  else if (
    channel.min_order_amount_for_redeem !== null &&
    discountable < unitsOf(channel.min_order_amount_for_redeem)
  ) {
    reason = 'below_minimum_order';
  } else if (maxPoints < minPoints) reason = 'not_enough_points';
  return { reason, minPoints, maxPoints: reason === null ? maxPoints : 0, step, spendable };
}

/** BR-F20-38: the reward of a released or reversed redemption is back in stock. */
async function restock(row: RedemptionRow): Promise<void> {
  if (row.reward_id === null) return;
  await db
    .update(schema.loyaltyReward)
    .set({ redeemed_count: sql`greatest(0, ${schema.loyaltyReward.redeemed_count} - 1)` })
    .where(eq(schema.loyaltyReward.id, row.reward_id));
}

async function releaseRow(row: RedemptionRow, reason: string): Promise<void> {
  await db
    .update(schema.loyaltyRedemption)
    .set({ status: 'released', cancel_reason: reason, version: sql`version + 1` })
    .where(eq(schema.loyaltyRedemption.id, row.id));
  await restock(row);
  await refreshHeld(row.member_id);
}

const holdUntil = (expiresAt: Date | null) =>
  new Date(Math.max(expiresAt?.getTime() ?? 0, Date.now() + HOLD_MIN_MS));

/** The setup of an active member, or the error that says why there is none. */
function memberSetup(setup: Setup | Reason, field: string): RewardSetup & { member: MemberRow } {
  if (setup === 'program_inactive') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
  if (typeof setup === 'string') throw loyaltyError('LOYALTY_CHANNEL_DISABLED', field);
  if (!setup.member) throw loyaltyError('LOYALTY_NOT_MEMBER');
  if (setup.member.status !== 'active') throw loyaltyError('LOYALTY_MEMBER_SUSPENDED');
  return { ...setup, member: setup.member };
}

export class LoyaltyCheckoutService implements CheckoutLoyalty {
  constructor(private readonly deps: Pick<LoyaltyDependencies, 'catalogue'>) {}

  /** §9.6 `earn_points`: the checkout read as the order it would become. */
  async earnPoints(
    ctx: PricingContext,
    checkout: Checkout,
    kinds: ReadonlyMap<string, CheckoutVariant['productKind']>,
  ): Promise<number | null> {
    const [program] = await db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.environment_id, ctx.environmentId))
      .limit(1);
    if (program?.status !== 'active') return null;
    const order: EarnOrder = {
      id: checkout.id,
      channel: { id: encodePublicId('chn', ctx.channelId) } as EarnOrder['channel'],
      currency: checkout.currency,
      placed_at: null,
      paid_at: null,
      lines: checkout.lines.map((line) => {
        const kind = (line.variant && kinds.get(line.variant.id)) ?? 'standard';
        return {
          id: line.id,
          product_id: line.variant?.product.id ?? null,
          variant_id: line.variant?.id ?? null,
          product_type_kind: kind,
          is_gift: line.is_gift,
          is_gift_card: kind === 'gift_card',
          bundle_parent_line_id: line.bundle_parent_line_id,
          quantity: line.quantity,
          quantity_cancelled: 0,
          total_price: line.total,
        };
      }),
      totals: { shipping: checkout.totals.shipping },
      payment: {
        gift_card_tender: checkout.totals.gift_card_applied,
        store_credit_tender: checkout.totals.store_credit_applied,
      },
    };
    const lines = await lineFacts(program, order, this.deps);
    return previewCheckoutEarn(
      program,
      order,
      ctx.customerId,
      {
        orderNumber: ctx.customerId === null ? null : (await placedOrderCount(ctx.customerId)) + 1,
        ...(lines ? { lines } : {}),
      },
      new Date(),
    );
  }

  async version(ctx: PricingContext): Promise<string> {
    const held = await heldOf(ctx.checkoutId);
    const rewards = await heldRewards(ctx.checkoutId);
    return [
      ...(held ? [`${held.id}:${String(held.points)}`] : []),
      ...rewards.map(
        ({ redemption }) => `${redemption.id}:${redemption.selected_variant_id ?? ''}`,
      ),
    ].join(',');
  }

  async quote(ctx: PricingContext, discountable: bigint): Promise<CheckoutLoyaltyQuote> {
    const setup = await setupOf(ctx);
    if (typeof setup === 'string') {
      return {
        eligible: false,
        reason: setup,
        minPoints: 0,
        maxPoints: 0,
        step: 1,
        pointValue: '0',
        spendable: 0,
        appliedPoints: 0,
      };
    }
    const held = await heldOf(ctx.checkoutId);
    const own = held && held.member_id === setup.member?.id ? held.points : 0;
    const bounds = boundsOf(setup, discountable, own);
    return {
      eligible: bounds.reason === null,
      reason: bounds.reason,
      minPoints: bounds.minPoints,
      maxPoints: bounds.maxPoints,
      step: bounds.step,
      pointValue: formatDecimal(unitsOf(setup.channel.point_value_amount), ctx.decimals + 2),
      spendable: bounds.spendable,
      appliedPoints: own,
    };
  }

  async hold(
    context: OperationContext,
    ctx: PricingContext,
    points: number,
    expiresAt: Date | null,
  ): Promise<void> {
    const setup = memberSetup(await setupOf(ctx), 'points');
    const { member } = setup;
    const held = await heldOf(ctx.checkoutId, true);
    const own = held && held.member_id === member.id ? held.points : 0;
    const spendable = member.balance_available - member.balance_held + own;
    if (member.points_debt > 0 || spendable < points) {
      throw loyaltyError('LOYALTY_INSUFFICIENT_POINTS', 'points', {
        available: Math.max(0, spendable),
        requested: points,
        points_debt: member.points_debt,
      });
    }
    const step = Math.max(1, setup.channel.redeem_step_points);
    if (points < Math.max(setup.channel.min_redeem_points, step) || points % step !== 0) {
      throw loyaltyError('LOYALTY_REDEMPTION_LIMIT', 'points', {
        min_points: Math.max(setup.channel.min_redeem_points, step),
        step,
      });
    }
    const until = holdUntil(expiresAt);
    const amount = valueOf(points, setup.channel, ctx.decimals);
    if (held) {
      if (held.member_id !== member.id) {
        await releaseRow(held, 'customer_changed');
      } else {
        await db
          .update(schema.loyaltyRedemption)
          .set({
            points,
            discount_amount: formatDecimal(amount, 4),
            hold_expires_at: until,
            version: sql`version + 1`,
            updated_by_type: context.principal.actor.type,
            updated_by_id: context.principal.actor.id,
          })
          .where(eq(schema.loyaltyRedemption.id, held.id));
        await refreshHeld(member.id);
        return;
      }
    }
    const id = newId();
    await db.insert(schema.loyaltyRedemption).values({
      id,
      environment_id: setup.program.environment_id,
      program_id: setup.program.id,
      member_id: member.id,
      customer_id: member.customer_id,
      redemption_type: 'checkout_points',
      status: 'held',
      points,
      channel_id: ctx.channelId,
      currency: ctx.currency,
      discount_amount: formatDecimal(amount, 4),
      point_value_amount: setup.channel.point_value_amount,
      checkout_id: ctx.checkoutId,
      hold_expires_at: until,
      idempotency_key: `checkout_points:${ctx.checkoutId}:${id}`,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    } as typeof schema.loyaltyRedemption.$inferInsert);
    await refreshHeld(member.id);
  }

  /**
   * §8.9 requote: the hold against the new discountable subtotal. Another customer, a program or
   * channel turned off, or a member no longer allowed releases it; a cap below it lowers it to the
   * cap (to nothing below the minimum). Never raises it.
   */
  async requote(ctx: PricingContext, discountable: bigint): Promise<LoyaltyRequote | null> {
    const held = await heldOf(ctx.checkoutId, true);
    if (!held) return null;
    const setup = await setupOf(ctx);
    if (typeof setup === 'string' || setup.member?.id !== held.member_id) {
      await releaseRow(held, typeof setup === 'string' ? setup : 'customer_changed');
      return { discount: null, previousPoints: held.points };
    }
    const bounds = boundsOf(setup, discountable, held.points);
    if (bounds.reason !== null) {
      await releaseRow(held, bounds.reason);
      return { discount: null, previousPoints: held.points };
    }
    let points = held.points;
    if (points > bounds.maxPoints) {
      points = bounds.maxPoints;
      const amount = valueOf(points, setup.channel, ctx.decimals);
      await db
        .update(schema.loyaltyRedemption)
        .set({ points, discount_amount: formatDecimal(amount, 4), version: sql`version + 1` })
        .where(eq(schema.loyaltyRedemption.id, held.id));
      await refreshHeld(held.member_id);
    }
    return {
      discount: {
        redemptionId: held.id,
        points,
        amount: valueOf(points, setup.channel, ctx.decimals),
        name: `${String(points)} ${setup.program.points_name}`,
      },
      previousPoints: held.points,
    };
  }

  async rewards(ctx: PricingContext, discountable: bigint): Promise<LoyaltyRewards> {
    const setup = await setupOf(ctx);
    return rewardsOf(ctx, typeof setup === 'string' ? null : setup, discountable, releaseRow);
  }

  async rewardOffers(
    ctx: PricingContext,
    discountable: bigint,
    locale: string | undefined,
  ): Promise<CheckoutLoyaltyRewardOffer[]> {
    const setup = await setupOf(ctx);
    return typeof setup === 'string' ? [] : rewardOffers(ctx, setup, discountable, locale);
  }

  async holdReward(
    context: OperationContext,
    ctx: PricingContext,
    input: { rewardId: string; variantId: string | null },
    expiresAt: Date | null,
  ): Promise<void> {
    const setup = memberSetup(await setupOf(ctx), 'reward_id');
    await holdReward(context, ctx, setup, input, holdUntil(expiresAt));
    await refreshHeld(setup.member.id);
  }

  async releaseReward(checkoutId: string, rewardId: string): Promise<boolean> {
    const held = (await heldRewards(checkoutId, true)).find(
      (entry) => lrw(entry.reward.id) === rewardId,
    );
    if (held) await releaseRow(held.redemption, 'released');
    return held !== undefined;
  }

  async release(_context: OperationContext, checkoutId: string, all = false): Promise<void> {
    const held = await heldOf(checkoutId, true);
    if (held) await releaseRow(held, 'released');
    if (!all) return;
    for (const { redemption } of await heldRewards(checkoutId, true)) {
      await releaseRow(redemption, 'released');
    }
  }

  /** BR-F20-34: held → committed with a FIFO `redeem` debit; a shortfall becomes debt. */
  async commit(context: OperationContext, checkoutId: string, orderId: string): Promise<void> {
    const points = await heldOf(checkoutId, true);
    const rewards = (await heldRewards(checkoutId, true)).map((entry) => entry.redemption);
    for (const held of [...(points ? [points] : []), ...rewards]) {
      await this.#commitHold(context, held, checkoutId, orderId);
    }
  }

  async #commitHold(
    context: OperationContext,
    held: RedemptionRow,
    checkoutId: string,
    orderId: string,
  ): Promise<void> {
    const [program] = await db
      .select()
      .from(schema.loyaltyProgram)
      .where(eq(schema.loyaltyProgram.id, held.program_id))
      .limit(1);
    if (!program) return;
    const movement = await debitPoints({
      program,
      memberId: held.member_id,
      entryType: 'redeem',
      sourceType: 'redemption',
      sourceId: held.id,
      orderId,
      points: held.points,
      allowDebt: true,
      countsAsRedeemed: true,
      key: `redeem:${held.id}`,
      actor: context.principal.actor,
    });
    await db
      .update(schema.loyaltyRedemption)
      .set({
        status: 'committed',
        order_id: orderId,
        ledger_entry_id: movement.entry.id,
        hold_expires_at: null,
        version: sql`version + 1`,
      })
      .where(eq(schema.loyaltyRedemption.id, held.id));
    const member = (await refreshHeld(held.member_id)) ?? movement.member;
    await emit(context, 'loyalty.points_redeemed', held.member_id, {
      member_id: lmb(held.member_id),
      customer_id: cus(held.customer_id),
      ...(await rewardFacts(held)),
      redemption_type: held.redemption_type,
      points: held.points,
      discount_amount:
        held.discount_amount === null
          ? null
          : { amount: held.discount_amount, currency: held.currency?.trim() ?? '' },
      voucher_code_id: null,
      voucher_code: null,
      checkout_id: chk(checkoutId),
      order_id: ord(orderId),
      balance_after: {
        available: member.balance_available,
        pending: member.balance_pending,
        held: member.balance_held,
      },
    });
  }
}

/**
 * AC-F20-09: a cancelled order gives back the points spent on it at checkout (a new available
 * lot, as the other restores do), when the program restores on cancellation. Idempotent.
 */
export async function restoreCheckoutPoints(
  context: OperationContext,
  program: ProgramRow,
  orderId: string,
  trigger:
    | { kind: 'cancelled' }
    | {
        kind: 'refunded';
        refundId: string;
        /** The refunded share (0–1, all refunds so far) of a redemption's discount. */
        share: (redemptionId: string) => number;
      },
): Promise<void> {
  const restores =
    trigger.kind === 'cancelled'
      ? program.restore_points_on_order_cancel
      : program.restore_points_on_refund;
  if (!restores) return;
  const rows = await db
    .select()
    .from(schema.loyaltyRedemption)
    .where(
      and(
        eq(schema.loyaltyRedemption.order_id, orderId),
        inArray(schema.loyaltyRedemption.redemption_type, ['checkout_points', 'checkout_reward']),
        inArray(schema.loyaltyRedemption.status, ['committed', 'partially_reversed']),
      ),
    )
    .for('update');
  for (const row of rows) {
    const target =
      trigger.kind === 'cancelled' ? row.points : Math.round(row.points * trigger.share(row.id));
    const points = target - row.points_restored;
    if (points <= 0 || row.ledger_entry_id === null) continue;
    const movement = await creditPoints({
      program,
      memberId: row.member_id,
      entryType: 'redeem_reversal',
      sourceType: 'redemption',
      sourceId: row.id,
      relatedEntryId: row.ledger_entry_id,
      orderId,
      points,
      status: 'available',
      availableAt: null,
      countsAsEarned: false,
      key:
        trigger.kind === 'cancelled'
          ? `redeem_reversal:${row.id}`
          : `redeem_reversal:${row.id}:${trigger.refundId}`,
      actor: context.principal.actor,
    });
    await db
      .update(schema.loyaltyRedemption)
      .set({
        status: target === row.points ? 'reversed' : 'partially_reversed',
        points_restored: target,
        version: sql`version + 1`,
      })
      .where(eq(schema.loyaltyRedemption.id, row.id));
    if (!movement.created) continue;
    if (target === row.points) await restock(row);
    await emit(context, 'loyalty.points_reversed', row.member_id, {
      member_id: lmb(row.member_id),
      customer_id: cus(row.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      related_entry_id: lle(row.ledger_entry_id),
      points,
      direction: 'redemption_restored',
      reason: trigger.kind === 'cancelled' ? 'order_cancelled' : 'order_refunded',
      order_id: ord(orderId),
      refund_id: trigger.kind === 'refunded' ? trigger.refundId : null,
      debt_after: movement.member.points_debt,
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
      },
    });
  }
}

/** BR-F20-33 safety net: holds past `hold_expires_at` (F15 normally releases them first). */
export async function releaseExpiredHolds(now: Date): Promise<number> {
  const rows = await db
    .select()
    .from(schema.loyaltyRedemption)
    .where(
      and(
        eq(schema.loyaltyRedemption.status, 'held'),
        sql`${schema.loyaltyRedemption.hold_expires_at} < ${now}`,
      ),
    )
    .limit(500)
    .for('update', { skipLocked: true });
  for (const row of rows) await releaseRow(row, 'hold_expired');
  return rows.length;
}
