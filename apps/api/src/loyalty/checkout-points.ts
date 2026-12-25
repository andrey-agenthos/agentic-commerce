import { encodePublicId, loyaltyError } from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { CheckoutLoyalty, CheckoutLoyaltyQuote } from '../checkout/ports.js';
import { unitsOf, type LoyaltyDiscount, type PricingContext } from '../checkout/pricing/steps.js';
import type { OperationContext } from '../gateway/handlers.js';
import { roundCurrency, formatDecimal } from '../taxes/engine/money.js';
import { creditPoints, debitPoints, lle } from './points.js';

// F20 §8.9 points at checkout (slice F20.9): the quote, the hold of a checkout (a `held`
// `checkout_points` redemption counted in the member's `balance_held`), the requote of every
// F15 price calculation, the commit with the order (FIFO debit, BR-F20-34) and the release
// (removed, expired or another customer). F15 calls these through its `CheckoutLoyalty` port.

type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type ChannelRow = schema.LoyaltyProgramChannelRow;
type RedemptionRow = schema.LoyaltyRedemptionRow;

const lmb = (id: string) => encodePublicId('lmb', id);
const lrd = (id: string) => encodePublicId('lrd', id);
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

async function releaseRow(row: RedemptionRow, reason: string): Promise<void> {
  await db
    .update(schema.loyaltyRedemption)
    .set({ status: 'released', cancel_reason: reason, version: sql`version + 1` })
    .where(eq(schema.loyaltyRedemption.id, row.id));
  await refreshHeld(row.member_id);
}

export class LoyaltyCheckoutService implements CheckoutLoyalty {
  async version(ctx: PricingContext): Promise<string> {
    const held = await heldOf(ctx.checkoutId);
    return held ? `${held.id}:${String(held.points)}` : '';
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
    const setup = await setupOf(ctx);
    if (setup === 'program_inactive') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    if (typeof setup === 'string') throw loyaltyError('LOYALTY_CHANNEL_DISABLED', 'points');
    const member = setup.member;
    if (!member) throw loyaltyError('LOYALTY_NOT_MEMBER');
    if (member.status !== 'active') throw loyaltyError('LOYALTY_MEMBER_SUSPENDED');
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
    const now = new Date();
    const until = new Date(Math.max(expiresAt?.getTime() ?? 0, now.getTime() + HOLD_MIN_MS));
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
  async requote(ctx: PricingContext, discountable: bigint): Promise<LoyaltyDiscount | null> {
    const held = await heldOf(ctx.checkoutId, true);
    if (!held) return null;
    const setup = await setupOf(ctx);
    if (typeof setup === 'string' || setup.member?.id !== held.member_id) {
      await releaseRow(held, typeof setup === 'string' ? setup : 'customer_changed');
      return null;
    }
    const bounds = boundsOf(setup, discountable, held.points);
    if (bounds.reason !== null) {
      await releaseRow(held, bounds.reason);
      return null;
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
      redemptionId: held.id,
      points,
      amount: valueOf(points, setup.channel, ctx.decimals),
      name: `${String(points)} ${setup.program.points_name}`,
    };
  }

  async release(_context: OperationContext, checkoutId: string): Promise<void> {
    const held = await heldOf(checkoutId, true);
    if (held) await releaseRow(held, 'released');
  }

  /** BR-F20-34: held → committed with a FIFO `redeem` debit; a shortfall becomes debt. */
  async commit(context: OperationContext, checkoutId: string, orderId: string): Promise<void> {
    const held = await heldOf(checkoutId, true);
    if (!held) return;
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
      redemption_id: lrd(held.id),
      reward_id: null,
      reward_type: null,
      redemption_type: 'checkout_points',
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
        eq(schema.loyaltyRedemption.redemption_type, 'checkout_points'),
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
