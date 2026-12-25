import { decodePublicId, loyaltyError } from '@commerce/contracts';
import { and, asc, db, eq, newId, schema, sql } from '@commerce/db';
import type { CheckoutLoyaltyRewardOffer } from '../checkout/ports.js';
import {
  unitsOf,
  type LoyaltyRewardDiscount,
  type LoyaltyRewards,
  type PricingContext,
} from '../checkout/pricing/steps.js';
import type { OperationContext } from '../gateway/handlers.js';
import { formatDecimal, roundCurrency } from '../taxes/engine/money.js';
import {
  eligibilityOf,
  freeProducts,
  giftVariant,
  liveIn,
  liveRewards,
  lrd,
  lrw,
  storefrontReward,
  valueIn,
} from './rewards.js';
import { localized } from './texts.js';

// F20 BR-F20-32 rewards at checkout: a `held` `checkout_reward` redemption per reward, counted in the
// member's `balance_held` and in the reward's stock like any redemption (BR-F20-38). The price
// calculation turns it into a discount (F15 step 4b, shipping, or a gift line); the order commits
// it and a released hold gives the points and the stock back.

type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type ChannelRow = schema.LoyaltyProgramChannelRow;
type RedemptionRow = schema.LoyaltyRedemptionRow;
type RewardRow = schema.LoyaltyRewardRow;
/** The program, its channel and the member of a checkout that may use the program. */
export type RewardSetup = { program: ProgramRow; channel: ChannelRow; member: MemberRow | null };

const HUNDRED_PERCENT = unitsOf('100');

/** The rewards held for the checkout, in the order they were added. */
export async function heldRewards(checkoutId: string, lock = false) {
  const query = db
    .select({ redemption: schema.loyaltyRedemption, reward: schema.loyaltyReward })
    .from(schema.loyaltyRedemption)
    .innerJoin(
      schema.loyaltyReward,
      eq(schema.loyaltyReward.id, schema.loyaltyRedemption.reward_id),
    )
    .where(
      and(
        eq(schema.loyaltyRedemption.checkout_id, checkoutId),
        eq(schema.loyaltyRedemption.redemption_type, 'checkout_reward'),
        eq(schema.loyaltyRedemption.status, 'held'),
      ),
    )
    .orderBy(asc(schema.loyaltyRedemption.created_at), asc(schema.loyaltyRedemption.id));
  return lock ? query.for('update', { of: schema.loyaltyRedemption }) : query;
}

/** Whether `discountable` reaches the reward's minimum order in the currency. */
const reachesMinimum = (reward: RewardRow, currency: string, discountable: bigint): boolean => {
  const minimum = reward.min_order_by_currency?.[currency];
  return minimum === undefined || discountable >= unitsOf(minimum);
};

/** Whether the reward has something to give in the currency (an amount off needs its value). */
const hasValue = (reward: RewardRow, currency: string): boolean =>
  reward.reward_type !== 'fixed_amount_off' || valueIn(reward, currency) !== null;

/** What a held reward gives on `left` (4-decimal units) of merchandise. */
function discountOf(
  held: RedemptionRow,
  reward: RewardRow,
  ctx: PricingContext,
  left: bigint,
): LoyaltyRewardDiscount | null {
  const base = { redemptionId: held.id, name: reward.name };
  switch (reward.reward_type) {
    case 'fixed_amount_off': {
      const value = unitsOf(valueIn(reward, ctx.currency) ?? '0');
      const amount = value > left ? left : value;
      return { ...base, kind: 'order', valueType: 'fixed', value: amount, amount };
    }
    case 'percent_off': {
      const percent = unitsOf(reward.percent_value ?? '0');
      let amount = roundCurrency(left * percent, HUNDRED_PERCENT, ctx.decimals);
      const cap = reward.max_discount_by_currency?.[ctx.currency];
      if (cap !== undefined && amount > unitsOf(cap)) amount = unitsOf(cap);
      return { ...base, kind: 'order', valueType: 'percentage', value: percent, amount };
    }
    case 'free_shipping':
      return { ...base, kind: 'shipping', valueType: 'percentage', value: HUNDRED_PERCENT };
    case 'free_product':
      return held.selected_variant_id === null
        ? null
        : {
            ...base,
            kind: 'gift',
            valueType: 'percentage',
            value: HUNDRED_PERCENT,
            variantId: held.selected_variant_id,
          };
    case 'gift_card':
    case 'store_credit':
    case 'custom':
      return null;
  }
}

/**
 * The checkout's held rewards against `discountable`; one that no longer applies is released. The
 * member's own hold is not checked again (stock, limit and balance were taken when it was added).
 */
export async function rewardsOf(
  ctx: PricingContext,
  setup: RewardSetup | null,
  discountable: bigint,
  release: (row: RedemptionRow, reason: string) => Promise<void>,
): Promise<LoyaltyRewards> {
  const rewards: LoyaltyRewardDiscount[] = [];
  const released: string[] = [];
  let left = discountable;
  for (const { redemption, reward } of await heldRewards(ctx.checkoutId, true)) {
    const member = setup?.member;
    let reason: string | null = null;
    if (!setup || !member) reason = 'program_inactive';
    else if (member.id !== redemption.member_id) reason = 'customer_changed';
    else if (!liveIn(reward, ctx.channelId, ctx.now) || !hasValue(reward, ctx.currency)) {
      reason = 'not_live';
    } else if (member.points_debt > 0) reason = 'points_debt';
    else if (!reachesMinimum(reward, ctx.currency, discountable)) reason = 'below_minimum_order';
    else {
      const eligibility = await eligibilityOf(reward, member, setup.program, ctx.now, 'checkout');
      if (eligibility.reason !== null && !['stock', 'limit'].includes(eligibility.reason)) {
        reason = eligibility.reason;
      }
    }
    const discount = reason === null ? discountOf(redemption, reward, ctx, left) : null;
    if (discount === null) {
      await release(redemption, reason ?? 'not_live');
      released.push(reward.name);
      continue;
    }
    if (discount.kind === 'order') {
      left -= discount.amount;
      const amount = formatDecimal(discount.amount, 4);
      if (redemption.discount_amount !== amount) {
        await db
          .update(schema.loyaltyRedemption)
          .set({ discount_amount: amount })
          .where(eq(schema.loyaltyRedemption.id, redemption.id));
      }
    }
    rewards.push(discount);
  }
  return { rewards, released };
}

/** Validates and holds a reward for the checkout; the same reward again changes only its variant. */
export async function holdReward(
  context: OperationContext,
  ctx: PricingContext,
  setup: RewardSetup & { member: MemberRow },
  input: { rewardId: string; variantId: string | null },
  until: Date,
): Promise<void> {
  const { program, member } = setup;
  const id = decodePublicId('lrw', input.rewardId);
  const [reward] = id
    ? await db
        .select()
        .from(schema.loyaltyReward)
        .where(
          and(eq(schema.loyaltyReward.id, id), eq(schema.loyaltyReward.program_id, program.id)),
        )
        .limit(1)
        .for('update')
    : [];
  if (!reward || !liveIn(reward, ctx.channelId, ctx.now) || !hasValue(reward, ctx.currency)) {
    throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'reward_id', { reason: 'not_live' });
  }
  const variant = giftVariant(reward, input.variantId);
  const held = await heldRewards(ctx.checkoutId, true);
  const same = held.find((entry) => entry.reward.id === reward.id);
  if (same && same.redemption.member_id === member.id) {
    if (same.redemption.selected_variant_id === variant) return;
    await db
      .update(schema.loyaltyRedemption)
      .set({ selected_variant_id: variant, version: sql`version + 1` })
      .where(eq(schema.loyaltyRedemption.id, same.redemption.id));
    return;
  }
  // BR-F20-32: one reward of a type per checkout.
  if (held.some((entry) => entry.reward.reward_type === reward.reward_type)) {
    throw loyaltyError('LOYALTY_REDEMPTION_LIMIT', 'reward_id', { reason: 'one_per_type' });
  }
  const { reason } = await eligibilityOf(reward, member, program, ctx.now, 'checkout');
  if (reason === 'limit') throw loyaltyError('LOYALTY_REDEMPTION_LIMIT', 'reward_id');
  if (reason !== null) throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'reward_id', { reason });
  const spendable = member.balance_available - member.balance_held;
  if (member.points_debt > 0 || spendable < reward.points_cost) {
    throw loyaltyError('LOYALTY_INSUFFICIENT_POINTS', 'reward_id', {
      available: Math.max(0, spendable),
      requested: reward.points_cost,
      points_debt: member.points_debt,
    });
  }
  const redemptionId = newId();
  const { actor } = context.principal;
  await db.insert(schema.loyaltyRedemption).values({
    id: redemptionId,
    environment_id: program.environment_id,
    program_id: program.id,
    member_id: member.id,
    customer_id: member.customer_id,
    reward_id: reward.id,
    redemption_type: 'checkout_reward',
    status: 'held',
    points: reward.points_cost,
    channel_id: ctx.channelId,
    currency: ctx.currency,
    point_value_amount: setup.channel.point_value_amount,
    checkout_id: ctx.checkoutId,
    selected_variant_id: variant,
    hold_expires_at: until,
    idempotency_key: `checkout_reward:${ctx.checkoutId}:${redemptionId}`,
    created_by_type: actor.type,
    created_by_id: actor.id,
    updated_by_type: actor.type,
    updated_by_id: actor.id,
  } as typeof schema.loyaltyRedemption.$inferInsert);
  await db
    .update(schema.loyaltyReward)
    .set({ redeemed_count: sql`${schema.loyaltyReward.redeemed_count} + 1` })
    .where(eq(schema.loyaltyReward.id, reward.id));
}

/** The rewards a shopper can use on this checkout, with the ones already on it (`applied`). */
export async function rewardOffers(
  ctx: PricingContext,
  setup: RewardSetup,
  discountable: bigint,
  locale: string | undefined,
): Promise<CheckoutLoyaltyRewardOffer[]> {
  const { member, program } = setup;
  if (!member) return [];
  const held = await heldRewards(ctx.checkoutId);
  const live = (await liveRewards(program.id, ctx.channelId, ctx.now)).filter(
    (reward) => reward.redeem_in !== 'account' && hasValue(reward, ctx.currency),
  );
  const spendable =
    member.points_debt > 0 ? 0 : Math.max(0, member.balance_available - member.balance_held);
  const offers: CheckoutLoyaltyRewardOffer[] = [];
  const products = await freeProducts(live, locale);
  for (const reward of await localized('reward', live, locale)) {
    const own = held.find((entry) => entry.reward.id === reward.id)?.redemption;
    const { reason } = await eligibilityOf(reward, member, program, ctx.now, 'checkout');
    const missing = own ? 0 : Math.max(0, reward.points_cost - spendable);
    const why = own
      ? null
      : (reason ??
        (reachesMinimum(reward, ctx.currency, discountable) ? null : 'below_minimum_order') ??
        (held.some((entry) => entry.reward.reward_type === reward.reward_type)
          ? 'one_per_type'
          : null) ??
        (missing > 0 ? 'not_enough_points' : null));
    offers.push({
      reward: storefrontReward(reward, ctx.currency, products),
      applied: own !== undefined,
      selectedVariantId: own?.selected_variant_id ?? null,
      eligible: why === null,
      reason: why,
      pointsMissing: missing,
    });
  }
  return offers;
}

/** The public ids of a redemption and its reward for `loyalty.points_redeemed`. */
export async function rewardFacts(row: RedemptionRow) {
  if (row.reward_id === null)
    return { redemption_id: lrd(row.id), reward_id: null, reward_type: null };
  const [reward] = await db
    .select({ type: schema.loyaltyReward.reward_type })
    .from(schema.loyaltyReward)
    .where(eq(schema.loyaltyReward.id, row.reward_id))
    .limit(1);
  return {
    redemption_id: lrd(row.id),
    reward_id: lrw(row.reward_id),
    reward_type: reward?.type ?? null,
  };
}
