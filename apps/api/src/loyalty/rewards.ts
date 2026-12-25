import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  giftCardCreate,
  loyaltyError,
  resolveList,
  storeCreditCredit,
  voucherCodeUpdate,
  voucherCreate,
  voucherIssuePersonalCode,
  type LoyaltyRedemption,
  type LoyaltyReward,
  type Operation,
  type loyaltyRedemptionCancel,
  type loyaltyRedemptionCreateForMember,
  type loyaltyRedemptionGet,
  type loyaltyRedemptionList,
  type loyaltyRedemptionMarkFulfilled,
  type loyaltyRewardArchive,
  type loyaltyRewardCreate,
  type loyaltyRewardGet,
  type loyaltyRewardList,
  type loyaltyRewardReorder,
  type loyaltyRewardUpdate,
  type storefrontLoyaltyRedeem,
  type storefrontLoyaltyRedemptions,
  type StorefrontLoyaltyReward,
  type storefrontLoyaltyRewards,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { imageAsset } from '../categories/rules.js';
import { jobContext } from '../checkout/auto-complete.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { syncAssetUsages } from '../media/usages.js';
import { creditPoints, debitPoints, lle } from './points.js';
import type { LoyaltyDependencies } from './ports.js';
import { serviceCall } from './service-call.js';
import { localeOf, localized, localizedOne } from './texts.js';
import { ltr } from './tiers.js';

// F20.8 (part 1): the rewards catalog (§5.7) and account redemption (§5.10, §8.8). A redemption
// spends the points and has F13 issue what the reward gives through F13's own operations, in the
// same transaction: when F13 refuses, nothing is spent (LOYALTY_REWARD_ISSUE_FAILED). Code
// rewards are personal single-use codes of one F13 voucher per reward, created on first use.

type ProgramRow = schema.LoyaltyProgramRow;
type MemberRow = schema.LoyaltyMemberRow;
type RewardRow = schema.LoyaltyRewardRow;
type RedemptionRow = schema.LoyaltyRedemptionRow;
type ProgramChannelRow = schema.LoyaltyProgramChannelRow;
type RewardType = schema.LoyaltyRewardType;
type Ineligible =
  'tier' | 'limit' | 'stock' | 'not_in_account' | 'not_in_checkout' | 'program' | 'member';

export const lrw = (id: string) => encodePublicId('lrw', id);
export const lrd = (id: string) => encodePublicId('lrd', id);
const lmb = (id: string) => encodePublicId('lmb', id);
const cus = (id: string) => encodePublicId('cus', id);
const chn = (id: string) => encodePublicId('chn', id);
const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const SINGLE_PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};
const CODE_TYPES: readonly RewardType[] = [
  'fixed_amount_off',
  'percent_off',
  'free_shipping',
  'free_product',
];
const ACCOUNT_ONLY: readonly RewardType[] = ['gift_card', 'store_credit', 'custom'];
/** Fields whose change needs a new F13 voucher: codes issued before keep the old terms. */
const TEMPLATE_FIELDS = [
  'reward_type',
  'value_by_currency',
  'percent_value',
  'max_discount_by_currency',
  'free_product_variant_ids',
  'min_order_by_currency',
  'voucher_validity_days',
  'channel_ids',
] as const;
const REDEMPTION_SORT: SortColumns = { id: sql`r.id`, created_at: sql`r.created_at` };

/** The raw uuid of a public id of any prefix. */
function rawOf(publicId: string): string | undefined {
  const prefix = publicId.split('_')[0] ?? '';
  return decodePublicId(prefix, publicId);
}

export function presentReward(row: RewardRow): LoyaltyReward {
  return {
    id: lrw(row.id),
    name: row.name,
    description: row.description,
    reward_type: row.reward_type,
    points_cost: row.points_cost,
    value_by_currency: row.value_by_currency ?? null,
    percent_value: row.percent_value,
    max_discount_by_currency: row.max_discount_by_currency ?? null,
    free_product_variant_ids: (row.free_product_variant_ids ?? []).map((id) =>
      encodePublicId('var', id),
    ),
    voucher_template_id: row.voucher_template_id
      ? encodePublicId('vch', row.voucher_template_id)
      : null,
    voucher_validity_days: row.voucher_validity_days,
    min_order_by_currency: row.min_order_by_currency ?? null,
    redeem_in: row.redeem_in,
    channel_ids: row.channel_ids ? row.channel_ids.map(chn) : null,
    tier_ids: row.tier_ids ? row.tier_ids.map(ltr) : null,
    min_tier_rank: row.min_tier_rank,
    max_per_member: row.max_per_member,
    limit_period: row.limit_period ?? null,
    stock_total: row.stock_total,
    redeemed_count: row.redeemed_count,
    refund_points_on_expiry: row.refund_points_on_expiry,
    status: row.status,
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
    sort: row.sort,
    fulfillment_instructions: row.fulfillment_instructions,
    image_asset_id: row.image_asset_id ? encodePublicId('ast', row.image_asset_id) : null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function presentRedemption(row: RedemptionRow, rewardName: string | null): LoyaltyRedemption {
  return {
    id: lrd(row.id),
    member_id: lmb(row.member_id),
    customer_id: cus(row.customer_id),
    reward_id: row.reward_id ? lrw(row.reward_id) : null,
    reward_name: rewardName,
    redemption_type: row.redemption_type,
    status: row.status,
    points: row.points,
    points_restored: row.points_restored,
    channel_id: row.channel_id ? chn(row.channel_id) : null,
    currency: row.currency ? row.currency.trim() : null,
    discount_amount: row.discount_amount,
    checkout_id: row.checkout_id ? encodePublicId('chk', row.checkout_id) : null,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    voucher_code_id: row.voucher_code_id ? encodePublicId('vcc', row.voucher_code_id) : null,
    gift_card_id: row.gift_card_id ? encodePublicId('gc', row.gift_card_id) : null,
    store_credit_account_id: row.store_credit_account_id
      ? encodePublicId('sca', row.store_credit_account_id)
      : null,
    issued_expires_at: iso(row.issued_expires_at),
    ledger_entry_id: row.ledger_entry_id ? lle(row.ledger_entry_id) : null,
    fulfilled_note: row.fulfilled_note,
    cancel_reason: row.cancel_reason,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function rewardEventData(row: RewardRow) {
  return {
    id: lrw(row.id),
    name: row.name,
    reward_type: row.reward_type,
    points_cost: row.points_cost,
    status: row.status,
  };
}

async function rewardNames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.loyaltyReward.id, name: schema.loyaltyReward.name })
    .from(schema.loyaltyReward)
    .where(inArray(schema.loyaltyReward.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function programOf(environmentId: string): Promise<ProgramRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.loyaltyProgram)
    .where(eq(schema.loyaltyProgram.environment_id, environmentId))
    .limit(1);
  return row;
}

async function requireProgram(environmentId: string): Promise<ProgramRow> {
  const program = await programOf(environmentId);
  if (!program) throw notFound('program');
  return program;
}

async function programChannels(programId: string): Promise<ProgramChannelRow[]> {
  return db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(eq(schema.loyaltyProgramChannel.program_id, programId));
}

/** Start of the current `period` (UTC) for per-member limits; null for lifetime. */
function periodStart(period: RewardRow['limit_period'], now: Date): Date | null {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  switch (period) {
    case 'day':
      return start;
    case 'week': {
      const weekday = (start.getUTCDay() + 6) % 7;
      return new Date(start.getTime() - weekday * 86_400_000);
    }
    case 'month':
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    case 'year':
      return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    case 'lifetime':
    case null:
      return null;
  }
}

/** Redemptions of a reward by a member that count toward its limit (not released, cancelled or reversed). */
async function redeemedByMember(reward: RewardRow, memberId: string, now: Date): Promise<number> {
  const since = periodStart(reward.limit_period ?? 'lifetime', now);
  const result = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from loyalty_redemption
    where reward_id = ${reward.id} and member_id = ${memberId}
      and status not in ('released', 'cancelled', 'reversed')
      ${since ? sql`and created_at >= ${since.toISOString()}` : sql``}`);
  return result.rows[0]?.n ?? 0;
}

async function tierRankOf(member: MemberRow): Promise<number | null> {
  if (!member.tier_id) return null;
  const [tier] = await db
    .select({ rank: schema.loyaltyTier.rank })
    .from(schema.loyaltyTier)
    .where(eq(schema.loyaltyTier.id, member.tier_id))
    .limit(1);
  return tier?.rank ?? null;
}

/** Whether the reward is live in the channel at `now` (status, window, channel). */
export function liveIn(reward: RewardRow, channelId: string, now: Date): boolean {
  if (reward.status !== 'active') return false;
  if (reward.starts_at && reward.starts_at > now) return false;
  if (reward.ends_at && reward.ends_at <= now) return false;
  return reward.channel_ids === null || reward.channel_ids.includes(channelId);
}

type Eligibility = { reason: Ineligible | null; remaining: number | null };

/** BR-F20-30 for one member and a reward that is live in the channel. */
export async function eligibilityOf(
  reward: RewardRow,
  member: MemberRow,
  program: ProgramRow,
  now: Date,
  /** Where the shopper wants to use it (`redeem_in`). */
  where: 'account' | 'checkout' = 'account',
): Promise<Eligibility> {
  let remaining: number | null = null;
  if (reward.max_per_member !== null) {
    remaining = Math.max(
      0,
      reward.max_per_member - (await redeemedByMember(reward, member.id, now)),
    );
  }
  if (program.status !== 'active') return { reason: 'program', remaining };
  if (member.status !== 'active') return { reason: 'member', remaining };
  if (where === 'account' && reward.redeem_in === 'checkout') {
    return { reason: 'not_in_account', remaining };
  }
  if (where === 'checkout' && reward.redeem_in === 'account') {
    return { reason: 'not_in_checkout', remaining };
  }
  if (reward.stock_total !== null && reward.redeemed_count >= reward.stock_total) {
    return { reason: 'stock', remaining };
  }
  if (reward.tier_ids !== null || reward.min_tier_rank !== null) {
    const inTier =
      reward.tier_ids === null ||
      (member.tier_id !== null && reward.tier_ids.includes(member.tier_id));
    const rank = reward.min_tier_rank === null ? null : await tierRankOf(member);
    const ranked = reward.min_tier_rank === null || (rank !== null && rank >= reward.min_tier_rank);
    if (!inTier || !ranked) return { reason: 'tier', remaining };
  }
  if (remaining === 0) return { reason: 'limit', remaining };
  return { reason: null, remaining };
}

/** The value of a reward in a currency, from `value_by_currency`. */
export function valueIn(reward: RewardRow, currency: string): string | null {
  return reward.value_by_currency?.[currency.trim()] ?? null;
}

/** The products of free-product rewards by variant id, named in `locale` when translated. */
export async function freeProducts(
  rewards: readonly RewardRow[],
  locale: string | undefined,
): Promise<Map<string, StorefrontLoyaltyReward['free_products'][number]>> {
  const ids = [
    ...new Set(
      rewards.flatMap((reward) =>
        reward.reward_type === 'free_product' ? (reward.free_product_variant_ids ?? []) : [],
      ),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{
    id: string;
    product_id: string;
    product: string;
    variant: string | null;
  }>(sql`
    select v.id::text as id, p.id::text as product_id, coalesce(pt.name, p.name) as product,
           coalesce(vt.name, v.name) as variant
      from product_variant v
      join product p on p.id = v.product_id
      left join product_translation pt on pt.product_id = p.id and pt.locale = ${locale ?? null}
        and pt.status = 'published'
      left join product_variant_translation vt on vt.variant_id = v.id
        and vt.locale = ${locale ?? null} and vt.status = 'published'
     where ${inArray(sql`v.id`, ids)} and v.deleted_at is null and p.deleted_at is null`);
  return new Map(
    rows.rows.map((row) => [
      row.id,
      {
        variant_id: encodePublicId('var', row.id),
        product_id: encodePublicId('prd', row.product_id),
        product_name: row.product,
        variant_name: row.variant,
      },
    ]),
  );
}

/** The product a shopper gets: the one chosen, or the only one. */
export function giftVariant(reward: RewardRow, chosen: string | null): string | null {
  if (reward.reward_type !== 'free_product') return null;
  const variants = reward.free_product_variant_ids ?? [];
  const id = chosen === null ? null : (decodePublicId('var', chosen) ?? '');
  if (id === null && variants.length === 1) return variants[0] ?? null;
  if (id === null || !variants.includes(id)) {
    throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'selected_variant_id', {
      reason: id === null ? 'variant_required' : 'variant_not_in_reward',
    });
  }
  return id;
}

export function storefrontReward(
  reward: RewardRow,
  currency: string,
  products: ReadonlyMap<string, StorefrontLoyaltyReward['free_products'][number]>,
): StorefrontLoyaltyReward {
  const value = valueIn(reward, currency);
  const minOrder = reward.min_order_by_currency?.[currency.trim()] ?? null;
  return {
    id: lrw(reward.id),
    name: reward.name,
    description: reward.description,
    reward_type: reward.reward_type,
    points_cost: reward.points_cost,
    value: value === null ? null : { amount: value, currency: currency.trim() },
    percent_value: reward.percent_value,
    min_order: minOrder === null ? null : { amount: minOrder, currency: currency.trim() },
    min_tier_rank: reward.min_tier_rank,
    tier_ids: reward.tier_ids ? reward.tier_ids.map(ltr) : null,
    redeem_in: reward.redeem_in,
    image_asset_id: reward.image_asset_id ? encodePublicId('ast', reward.image_asset_id) : null,
    ends_at: iso(reward.ends_at),
    free_products:
      reward.reward_type === 'free_product'
        ? (reward.free_product_variant_ids ?? []).flatMap((id) => products.get(id) ?? [])
        : [],
  };
}

/** The rewards of the program that are live in the channel now, in catalog order. */
export async function liveRewards(programId: string, channelId: string, now: Date) {
  const rows = await db
    .select()
    .from(schema.loyaltyReward)
    .where(
      and(
        eq(schema.loyaltyReward.program_id, programId),
        eq(schema.loyaltyReward.status, 'active'),
      ),
    )
    .orderBy(asc(schema.loyaltyReward.sort), asc(schema.loyaltyReward.points_cost));
  return rows.filter((row) => liveIn(row, channelId, now));
}

/** §9.6 `rewards_available` of the summary: live account rewards the member can redeem now. */
export async function rewardsAvailable(
  program: ProgramRow,
  member: MemberRow,
  channelId: string | null,
) {
  if (channelId === null) return [];
  const now = new Date();
  const spendable = member.points_debt > 0 ? 0 : member.balance_available - member.balance_held;
  const out: { id: string; name: string; points_cost: number }[] = [];
  for (const reward of await liveRewards(program.id, channelId, now)) {
    if (reward.points_cost > spendable) continue;
    if ((await eligibilityOf(reward, member, program, now)).reason !== null) continue;
    out.push({ id: lrw(reward.id), name: reward.name, points_cost: reward.points_cost });
  }
  return out;
}

/** Points of a redemption back to the member as a new available lot (BR-F20-37), once. */
async function restorePoints(
  context: OperationContext,
  program: ProgramRow,
  row: RedemptionRow,
  reason: 'redemption_cancelled' | 'voucher_expired',
): Promise<MemberRow | null> {
  if (row.ledger_entry_id === null) return null;
  const movement = await creditPoints({
    program,
    memberId: row.member_id,
    entryType: 'redeem_reversal',
    sourceType: 'redemption',
    sourceId: row.id,
    relatedEntryId: row.ledger_entry_id,
    points: row.points,
    status: 'available',
    availableAt: null,
    countsAsEarned: false,
    key: `redeem_reversal:${row.id}`,
    actor: context.principal.actor,
  });
  if (movement.created) {
    await emit(context, 'loyalty.points_reversed', row.member_id, {
      member_id: lmb(row.member_id),
      customer_id: cus(row.customer_id),
      ledger_entry_id: lle(movement.entry.id),
      related_entry_id: lle(row.ledger_entry_id),
      points: row.points,
      direction: 'redemption_restored',
      reason,
      order_id: null,
      refund_id: null,
      debt_after: movement.member.points_debt,
      balance_after: {
        available: movement.member.balance_available,
        pending: movement.member.balance_pending,
      },
    });
  }
  return movement.member;
}

/**
 * §5.10 `issued → expired`: personal codes past their end that were not used. A reward with
 * `refund_points_on_expiry` gives the points back. Idempotent (status and the ledger key).
 */
export async function expireRedemptions(
  environment: { id: string; organization_id: string; store_id: string; type: string },
  program: ProgramRow,
  now: Date,
): Promise<number> {
  const due = await db
    .select()
    .from(schema.loyaltyRedemption)
    .where(
      and(
        eq(schema.loyaltyRedemption.program_id, program.id),
        eq(schema.loyaltyRedemption.status, 'issued'),
        eq(schema.loyaltyRedemption.redemption_type, 'account_voucher'),
        sql`${schema.loyaltyRedemption.issued_expires_at} <= ${now}`,
      ),
    )
    .limit(500);
  if (due.length === 0) return 0;
  const context = jobContext(environment);
  const rewardIds = [...new Set(due.flatMap((row) => (row.reward_id ? [row.reward_id] : [])))];
  const rewards =
    rewardIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.loyaltyReward)
          .where(inArray(schema.loyaltyReward.id, rewardIds));
  const refund = new Set(rewards.filter((r) => r.refund_points_on_expiry).map((r) => r.id));
  let expired = 0;
  for (const row of due) {
    const restored =
      row.reward_id && refund.has(row.reward_id)
        ? await restorePoints(context, program, row, 'voucher_expired')
        : null;
    const [updated] = await db
      .update(schema.loyaltyRedemption)
      .set({
        status: 'expired',
        points_restored: restored ? row.points : 0,
        version: row.version + 1,
        updated_at: now,
        updated_by_type: 'system',
        updated_by_id: null,
      })
      .where(
        and(eq(schema.loyaltyRedemption.id, row.id), eq(schema.loyaltyRedemption.status, 'issued')),
      )
      .returning({ id: schema.loyaltyRedemption.id });
    if (updated) expired += 1;
  }
  return expired;
}

export function rewardHandlers(deps: LoyaltyDependencies, handlers: OperationHandlers) {
  /** Runs an F13 operation as the loyalty module (§9.5 service call), with its own permission. */
  function f13<O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    context: OperationContext,
  ): Promise<z.output<O['output']>> {
    return serviceCall(handlers, operation, input, context, {
      grant:
        operation.name === voucherCreate.name
          ? ['discounts:publish']
          : operation.name === storeCreditCredit.name
            ? ['store_credit:approve']
            : [],
      fail: (failure) =>
        loyaltyError(
          'LOYALTY_REWARD_ISSUE_FAILED',
          undefined,
          failure ? { operation: operation.name, code: failure.code } : undefined,
        ),
    });
  }

  async function findReward(programId: string, ref: string, lock = false): Promise<RewardRow> {
    const id = decodePublicId('lrw', ref);
    if (!id) throw notFound('id');
    const query = db
      .select()
      .from(schema.loyaltyReward)
      .where(and(eq(schema.loyaltyReward.id, id), eq(schema.loyaltyReward.program_id, programId)))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  async function findRedemption(ref: string, lock = false): Promise<RedemptionRow> {
    const id = decodePublicId('lrd', ref);
    if (!id) throw notFound('id');
    const query = db
      .select()
      .from(schema.loyaltyRedemption)
      .where(eq(schema.loyaltyRedemption.id, id))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  /** F09 §8.9: the usage of the reward's image in the media library. */
  async function syncImage(row: RewardRow): Promise<void> {
    await syncAssetUsages({
      entityType: 'loyalty_reward',
      entityId: row.id,
      field: 'image',
      refs: row.image_asset_id ? [{ assetId: row.image_asset_id }] : [],
    });
  }

  type RewardOutput = z.output<typeof loyaltyRewardCreate.input>;
  type RewardInput = { [K in keyof RewardOutput]?: RewardOutput[K] | undefined };

  /** §5.7 constraints on the reward as it will be stored. */
  async function rewardValues(
    program: ProgramRow,
    input: RewardInput,
    before: RewardRow | null,
  ): Promise<Partial<RewardRow>> {
    const type = input.reward_type ?? before?.reward_type;
    if (!type) throw invalid('reward_type', 'required');
    const values: Partial<RewardRow> = {};
    const set = <K extends keyof RewardRow>(key: K, value: RewardRow[K] | undefined) => {
      if (value !== undefined) values[key] = value;
    };
    set('name', input.name);
    set('description', input.description);
    set('reward_type', input.reward_type);
    set('points_cost', input.points_cost);
    set('value_by_currency', input.value_by_currency);
    set('percent_value', input.percent_value);
    set('max_discount_by_currency', input.max_discount_by_currency);
    set('voucher_validity_days', input.voucher_validity_days);
    set('min_order_by_currency', input.min_order_by_currency);
    set('min_tier_rank', input.min_tier_rank);
    set('max_per_member', input.max_per_member);
    set('limit_period', input.limit_period);
    set('stock_total', input.stock_total);
    set('refund_points_on_expiry', input.refund_points_on_expiry);
    set('status', input.status);
    set('sort', input.sort);
    set('fulfillment_instructions', input.fulfillment_instructions);
    if (input.image_asset_id !== undefined) {
      values.image_asset_id = (await imageAsset(input.image_asset_id, 'image_asset_id')) ?? null;
    }
    if (input.starts_at !== undefined)
      values.starts_at = input.starts_at === null ? null : new Date(input.starts_at);
    if (input.ends_at !== undefined)
      values.ends_at = input.ends_at === null ? null : new Date(input.ends_at);
    if (input.free_product_variant_ids !== undefined) {
      values.free_product_variant_ids = input.free_product_variant_ids.map((ref) => {
        const id = decodePublicId('var', ref);
        if (!id) throw invalid('free_product_variant_ids', 'invalid_reference');
        return id;
      });
    }
    const channels = await programChannels(program.id);
    if (input.channel_ids !== undefined) {
      values.channel_ids =
        input.channel_ids === null
          ? null
          : input.channel_ids.map((ref) => {
              const id = decodePublicId('chn', ref);
              if (!id || !channels.some((row) => row.channel_id === id)) {
                throw invalid('channel_ids', 'not_a_program_channel');
              }
              return id;
            });
    }
    if (input.tier_ids !== undefined) {
      if (input.tier_ids === null) values.tier_ids = null;
      else {
        const ids = input.tier_ids.map((ref) => decodePublicId('ltr', ref));
        if (ids.some((id) => id === undefined)) throw invalid('tier_ids', 'invalid_reference');
        const found = await db
          .select({ id: schema.loyaltyTier.id })
          .from(schema.loyaltyTier)
          .where(
            and(
              eq(schema.loyaltyTier.program_id, program.id),
              inArray(schema.loyaltyTier.id, ids as string[]),
            ),
          );
        if (found.length !== new Set(ids).size) throw invalid('tier_ids', 'unknown_tier');
        values.tier_ids = ids as string[];
      }
    }
    const merged = { ...before, ...values } as Partial<RewardRow>;
    const positive = (record: Record<string, string> | null | undefined) =>
      record !== null &&
      record !== undefined &&
      Object.keys(record).length > 0 &&
      Object.values(record).every((value) => Number(value) > 0);
    if (
      ['fixed_amount_off', 'gift_card', 'store_credit'].includes(type) &&
      !positive(merged.value_by_currency)
    ) {
      throw invalid('value_by_currency', 'required');
    }
    if (type === 'percent_off') {
      const percent = Number(merged.percent_value ?? 0);
      if (!(percent >= 0.01 && percent <= 100)) throw invalid('percent_value', 'out_of_range');
    }
    if (type === 'free_product' && (merged.free_product_variant_ids ?? []).length === 0) {
      throw invalid('free_product_variant_ids', 'required');
    }
    if (ACCOUNT_ONLY.includes(type)) {
      if (input.redeem_in !== undefined && input.redeem_in !== 'account') {
        throw invalid('redeem_in', 'account_only');
      }
      values.redeem_in = 'account';
    } else if (input.redeem_in !== undefined) values.redeem_in = input.redeem_in;
    if (merged.starts_at && merged.ends_at && merged.starts_at >= merged.ends_at) {
      throw invalid('ends_at', 'before_start');
    }
    if (merged.limit_period && merged.max_per_member === null) {
      throw invalid('max_per_member', 'required');
    }
    if (
      merged.max_per_member !== null &&
      merged.max_per_member !== undefined &&
      !merged.limit_period
    ) {
      values.limit_period = 'lifetime';
    }
    if (
      before &&
      merged.stock_total !== null &&
      merged.stock_total !== undefined &&
      merged.stock_total < before.redeemed_count
    ) {
      throw invalid('stock_total', 'below_redeemed', { redeemed_count: before.redeemed_count });
    }
    return values;
  }

  /** §8.8 `ensure_template`: the F13 voucher whose personal codes the reward issues. */
  async function ensureTemplate(
    reward: RewardRow,
    program: ProgramRow,
    context: OperationContext,
    /** The product chosen among several: each has a voucher of its own. */
    variantId: string | null,
  ): Promise<string> {
    const choice = (reward.free_product_variant_ids ?? []).length > 1 ? variantId : null;
    const reference = `loyalty_reward:${lrw(reward.id)}:${String(reward.version)}${
      choice === null ? '' : `:${encodePublicId('var', choice)}`
    }`;
    if (choice !== null) {
      const [known] = await db
        .select({ id: schema.voucher.id })
        .from(schema.voucher)
        .where(eq(schema.voucher.external_reference, reference))
        .limit(1);
      if (known) return known.id;
    } else if (reward.voucher_template_id) return reward.voucher_template_id;
    const channels = (await programChannels(program.id)).filter(
      (row) =>
        row.is_enabled &&
        (reward.channel_ids === null || reward.channel_ids.includes(row.channel_id)),
    );
    type Listing = {
      channel_id: string;
      reward_value: string | null;
      max_discount_amount?: string | null;
      min_spent_amount: string | null;
    };
    const listings = channels.flatMap((row): Listing[] => {
      const currency = row.currency.trim();
      const min = reward.min_order_by_currency?.[currency] ?? null;
      if (reward.reward_type === 'fixed_amount_off') {
        const value = valueIn(reward, currency);
        if (value === null) return [];
        return [{ channel_id: chn(row.channel_id), reward_value: value, min_spent_amount: min }];
      }
      return [
        {
          channel_id: chn(row.channel_id),
          reward_value:
            reward.reward_type === 'percent_off'
              ? reward.percent_value
              : reward.reward_type === 'free_shipping'
                ? '100'
                : null,
          max_discount_amount: reward.max_discount_by_currency?.[currency] ?? null,
          min_spent_amount: min,
        },
      ];
    });
    if (listings.length === 0) throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'channel');
    const type =
      reward.reward_type === 'free_shipping'
        ? 'shipping'
        : reward.reward_type === 'free_product'
          ? 'free_gift'
          : 'entire_order';
    const created = await f13(
      voucherCreate,
      {
        name: reward.name,
        type,
        source: 'loyalty',
        code_mode: 'unique',
        reward_value_type:
          reward.reward_type === 'fixed_amount_off'
            ? 'fixed'
            : reward.reward_type === 'free_product'
              ? null
              : 'percentage',
        ...(reward.reward_type === 'free_product'
          ? {
              gift_variant_ids: (choice === null
                ? (reward.free_product_variant_ids ?? [])
                : [choice]
              ).map((id) => encodePublicId('var', id)),
              gift_quantity: 1,
            }
          : {}),
        requires_login: true,
        default_code_max_uses: 1,
        personal_code_settings: {
          prefix: 'LOY',
          validity_days: reward.voucher_validity_days,
          max_uses: 1,
          max_codes_per_customer: 100,
        },
        external_reference: reference,
        channel_listings: listings,
        activate: true,
      },
      context,
    );
    const voucherId = decodePublicId('vch', created.id);
    if (!voucherId) throw loyaltyError('LOYALTY_REWARD_ISSUE_FAILED');
    if (choice === null) {
      await db
        .update(schema.loyaltyReward)
        .set({ voucher_template_id: voucherId })
        .where(eq(schema.loyaltyReward.id, reward.id));
    }
    return voucherId;
  }

  type Issued = {
    row: RedemptionRow;
    voucherCode: { code: string; expires_at: string | null } | null;
    giftCardCode: string | null;
    member: MemberRow;
  };

  /** §8.8 `redeem_reward` (account): validate, spend, issue, count. */
  async function redeem(
    context: OperationContext,
    input: {
      program: ProgramRow;
      member: MemberRow;
      reward: RewardRow;
      channelId: string;
      key: string;
      waive: boolean;
      /** Public id of the free product the shopper chose. */
      selectedVariant: string | null;
    },
  ): Promise<Issued> {
    const { program, reward } = input;
    const [existing] = await db
      .select()
      .from(schema.loyaltyRedemption)
      .where(eq(schema.loyaltyRedemption.idempotency_key, input.key))
      .limit(1);
    if (existing) {
      const [member] = await db
        .select()
        .from(schema.loyaltyMember)
        .where(eq(schema.loyaltyMember.id, existing.member_id));
      return {
        row: existing,
        voucherCode: null,
        giftCardCode: null,
        member: member ?? input.member,
      };
    }
    if (program.status !== 'active') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
    if (input.member.status !== 'active') throw loyaltyError('LOYALTY_MEMBER_SUSPENDED');
    const [programChannel] = await db
      .select()
      .from(schema.loyaltyProgramChannel)
      .where(
        and(
          eq(schema.loyaltyProgramChannel.program_id, program.id),
          eq(schema.loyaltyProgramChannel.channel_id, input.channelId),
        ),
      )
      .limit(1);
    if (!programChannel?.is_enabled || !programChannel.is_redemption_enabled) {
      throw loyaltyError('LOYALTY_CHANNEL_DISABLED', 'channel');
    }
    const now = new Date();
    if (!liveIn(reward, input.channelId, now)) {
      throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'reward_id', { reason: 'not_live' });
    }
    const selected = giftVariant(reward, input.selectedVariant);
    const { reason } = await eligibilityOf(reward, input.member, program, now);
    if (reason === 'limit') throw loyaltyError('LOYALTY_REDEMPTION_LIMIT', 'reward_id');
    if (reason !== null) {
      throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'reward_id', { reason });
    }
    const currency = programChannel.currency.trim();
    if (
      ['fixed_amount_off', 'gift_card', 'store_credit'].includes(reward.reward_type) &&
      valueIn(reward, currency) === null
    ) {
      throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'channel', { reason: 'no_value' });
    }
    if (!input.waive) {
      const spendable = input.member.balance_available - input.member.balance_held;
      if (input.member.points_debt > 0 || spendable < reward.points_cost) {
        throw loyaltyError('LOYALTY_INSUFFICIENT_POINTS', 'reward_id', {
          available: Math.max(0, spendable),
          requested: reward.points_cost,
          points_debt: input.member.points_debt,
        });
      }
    }
    const redemptionType = CODE_TYPES.includes(reward.reward_type)
      ? 'account_voucher'
      : (reward.reward_type as 'gift_card' | 'store_credit' | 'custom');
    const id = newId();
    const [inserted] = await db
      .insert(schema.loyaltyRedemption)
      .values({
        id,
        environment_id: program.environment_id,
        program_id: program.id,
        member_id: input.member.id,
        customer_id: input.member.customer_id,
        reward_id: reward.id,
        redemption_type: redemptionType,
        status: redemptionType === 'custom' ? 'pending_fulfillment' : 'issued',
        points: reward.points_cost,
        channel_id: input.channelId,
        currency,
        point_value_amount: programChannel.point_value_amount,
        selected_variant_id: selected,
        idempotency_key: input.key,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      } as typeof schema.loyaltyRedemption.$inferInsert)
      .returning();
    if (!inserted) throw loyaltyError('LOYALTY_REWARD_ISSUE_FAILED');
    let member = input.member;
    let ledgerEntryId: string | null = null;
    if (!input.waive) {
      const movement = await debitPoints({
        program,
        memberId: member.id,
        entryType: 'redeem',
        sourceType: 'redemption',
        sourceId: id,
        points: reward.points_cost,
        allowDebt: false,
        countsAsRedeemed: true,
        key: `redeem:${id}`,
        actor: context.principal.actor,
      });
      member = movement.member;
      ledgerEntryId = movement.entry.id;
    }
    const changes: Partial<RedemptionRow> = { ledger_entry_id: ledgerEntryId };
    let voucherCode: Issued['voucherCode'] = null;
    let giftCardCode: string | null = null;
    const customer = cus(member.customer_id);
    if (redemptionType === 'account_voucher') {
      const voucherId = await ensureTemplate(reward, program, context, selected);
      const issued = await f13(
        voucherIssuePersonalCode,
        {
          id: encodePublicId('vch', voucherId),
          customer_id: customer,
          issue_reference: `lrd:${lrd(id)}`,
          overrides: { validity_days: reward.voucher_validity_days, max_uses: 1, prefix: 'LOY' },
        },
        context,
      );
      changes.voucher_code_id = decodePublicId('vcc', issued.voucher_code_id) ?? null;
      changes.issued_code = issued.code;
      changes.issued_expires_at = issued.expires_at ? new Date(issued.expires_at) : null;
      voucherCode = { code: issued.code, expires_at: issued.expires_at };
    } else if (redemptionType === 'gift_card') {
      const card = await f13(
        giftCardCreate,
        {
          currency,
          initial_balance: valueIn(reward, currency) ?? '0',
          source: 'loyalty',
          is_promotional: true,
          issued_to_customer_id: customer,
          external_reference: lrd(id),
        },
        context,
      );
      changes.gift_card_id = rawOf(card.id) ?? null;
      changes.issued_expires_at = card.expires_at ? new Date(card.expires_at) : null;
      giftCardCode = card.code;
    } else if (redemptionType === 'store_credit') {
      const credit = await f13(
        storeCreditCredit,
        {
          customer_id: customer,
          currency,
          amount: valueIn(reward, currency) ?? '0',
          source: 'loyalty_conversion',
          idempotency_key: `lrd:${lrd(id)}`,
        },
        context,
      );
      changes.store_credit_account_id = rawOf(credit.account_id) ?? null;
    }
    const [row] = await db
      .update(schema.loyaltyRedemption)
      .set(changes)
      .where(eq(schema.loyaltyRedemption.id, id))
      .returning();
    await db
      .update(schema.loyaltyReward)
      .set({ redeemed_count: sql`${schema.loyaltyReward.redeemed_count} + 1` })
      .where(eq(schema.loyaltyReward.id, reward.id));
    const final = row ?? inserted;
    await writeAudit(deps.audit, context, {
      operation: context.operation,
      action: 'create',
      resource: { type: 'loyalty_redemption', id, display: reward.name },
      after: final,
    });
    await emit(context, 'loyalty.points_redeemed', member.id, {
      member_id: lmb(member.id),
      customer_id: customer,
      redemption_id: lrd(id),
      reward_id: lrw(reward.id),
      reward_type: reward.reward_type,
      redemption_type: redemptionType,
      points: input.waive ? 0 : reward.points_cost,
      discount_amount: null,
      voucher_code_id: final.voucher_code_id ? encodePublicId('vcc', final.voucher_code_id) : null,
      voucher_code: voucherCode?.code ?? null,
      checkout_id: null,
      order_id: null,
      balance_after: {
        available: member.balance_available,
        pending: member.balance_pending,
        held: member.balance_held,
      },
    });
    return { row: final, voucherCode, giftCardCode, member };
  }

  async function memberOfCustomer(program: ProgramRow, customerId: string) {
    const [member] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(
        and(
          eq(schema.loyaltyMember.program_id, program.id),
          eq(schema.loyaltyMember.customer_id, customerId),
        ),
      )
      .limit(1);
    return member;
  }

  function shopper(context: OperationContext): string {
    const customerId = context.customer?.customerId;
    if (!customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
    return customerId;
  }

  async function channelOf(environmentId: string, ref: string, field: string): Promise<string> {
    const id = await deps.channels.resolve(environmentId, ref);
    if (!id) throw notFound(field);
    return id;
  }

  function mine(row: RedemptionRow, reward: RewardRow | undefined) {
    return {
      id: lrd(row.id),
      reward_id: row.reward_id ? lrw(row.reward_id) : null,
      reward_name: reward?.name ?? null,
      reward_type: reward?.reward_type ?? null,
      points: row.points,
      status: row.status,
      code: row.issued_code,
      expires_at: iso(row.issued_expires_at),
      created_at: row.created_at.toISOString(),
    };
  }

  const redemptionList = (async (input, context) => {
    const environment = environmentOf(context);
    const program = await programOf(environment.id);
    if (!program) return { items: [], page_info: SINGLE_PAGE };
    const resolved = resolveList(input, {
      sortable: ['created_at'],
      defaultSort: [{ field: 'created_at', direction: 'desc' }],
    });
    const memberId = input.member_id ? decodePublicId('lmb', input.member_id) : null;
    if (input.member_id && !memberId) throw invalid('member_id', 'invalid_reference');
    const rewardId = input.reward_id ? decodePublicId('lrw', input.reward_id) : null;
    if (input.reward_id && !rewardId) throw invalid('reward_id', 'invalid_reference');
    const cursorQuery = {
      op: 'loyalty_redemption.list',
      filter: {
        member: memberId,
        status: input.status ?? null,
        type: input.redemption_type ?? null,
        reward: rewardId,
        from: input.created_from ?? null,
        to: input.created_to ?? null,
      },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{ id: string; created_at: Date }>(sql`
        select r.id, r.created_at from loyalty_redemption r
        where r.program_id = ${program.id}
          ${memberId ? sql`and r.member_id = ${memberId}` : sql``}
          ${input.status ? sql`and r.status = ${input.status}` : sql``}
          ${input.redemption_type ? sql`and r.redemption_type = ${input.redemption_type}` : sql``}
          ${rewardId ? sql`and r.reward_id = ${rewardId}` : sql``}
          ${input.created_from ? sql`and r.created_at >= ${input.created_from}` : sql``}
          ${input.created_to ? sql`and r.created_at < ${input.created_to}` : sql``}
          ${after ? sql`and ${keysetWhere(resolved.sort, after, REDEMPTION_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, REDEMPTION_SORT)}
        limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.loyaltyRedemption)
            .where(inArray(schema.loyaltyRedemption.id, ids));
    const names = await rewardNames(rows.map((row) => row.reward_id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: ids.flatMap((id) => {
        const row = byId.get(id);
        return row
          ? [presentRedemption(row, row.reward_id ? (names.get(row.reward_id) ?? null) : null)]
          : [];
      }),
      page_info: page.page_info,
    };
  }) satisfies OperationHandler<typeof loyaltyRedemptionList>;

  return {
    rewardList: (async (input, context) => {
      const program = await programOf(environmentOf(context).id);
      if (!program) return { items: [], page_info: SINGLE_PAGE };
      const tierId = input.tier_id ? decodePublicId('ltr', input.tier_id) : undefined;
      if (input.tier_id && !tierId) throw invalid('tier_id', 'invalid_reference');
      const rows = await db
        .select()
        .from(schema.loyaltyReward)
        .where(
          and(
            eq(schema.loyaltyReward.program_id, program.id),
            input.status
              ? eq(schema.loyaltyReward.status, input.status)
              : sql`${schema.loyaltyReward.status} <> 'archived'`,
            input.reward_type ? eq(schema.loyaltyReward.reward_type, input.reward_type) : undefined,
            tierId
              ? sql`(${schema.loyaltyReward.tier_ids} is null or ${tierId}::uuid = any(${schema.loyaltyReward.tier_ids}))`
              : undefined,
          ),
        )
        .orderBy(
          asc(schema.loyaltyReward.sort),
          asc(schema.loyaltyReward.points_cost),
          asc(schema.loyaltyReward.id),
        )
        .limit(500);
      return { items: rows.map(presentReward), page_info: SINGLE_PAGE };
    }) satisfies OperationHandler<typeof loyaltyRewardList>,

    rewardGet: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      return presentReward(await findReward(program.id, input.id));
    }) satisfies OperationHandler<typeof loyaltyRewardGet>,

    rewardCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await requireProgram(environment.id);
      const values = await rewardValues(program, input, null);
      const [row] = await db
        .insert(schema.loyaltyReward)
        .values({
          ...values,
          id: newId(),
          environment_id: environment.id,
          program_id: program.id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        } as typeof schema.loyaltyReward.$inferInsert)
        .returning();
      if (!row) throw notFound('id');
      if (row.image_asset_id) await syncImage(row);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_reward.create',
        action: 'create',
        resource: { type: 'loyalty_reward', id: row.id, display: row.name },
        after: row,
      });
      await emit(context, 'loyalty.reward.created', row.id, rewardEventData(row));
      return presentReward(row);
    }) satisfies OperationHandler<typeof loyaltyRewardCreate>,

    rewardUpdate: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      const before = await findReward(program.id, input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      if (before.status === 'archived') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { from: 'archived' } });
      }
      const values = await rewardValues(
        program,
        Object.fromEntries(
          Object.entries(input).filter(([key]) => key !== 'id' && key !== 'expected_version'),
        ),
        before,
      );
      const merged = { ...before, ...values };
      const templateChanged = TEMPLATE_FIELDS.some(
        (field) => JSON.stringify(merged[field]) !== JSON.stringify(before[field]),
      );
      const [row] = await db
        .update(schema.loyaltyReward)
        .set({
          ...values,
          ...(templateChanged ? { voucher_template_id: null } : {}),
          version: before.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.loyaltyReward.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      if (row.image_asset_id !== before.image_asset_id) await syncImage(row);
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_reward.update',
        action: 'update',
        resource: { type: 'loyalty_reward', id: row.id, display: row.name },
        before,
        after: row,
      });
      await emit(
        context,
        'loyalty.reward.updated',
        row.id,
        rewardEventData(row),
        diffFields(before, row, Object.keys(values)),
      );
      return presentReward(row);
    }) satisfies OperationHandler<typeof loyaltyRewardUpdate>,

    rewardArchive: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      const before = await findReward(program.id, input.id, true);
      if (before.status === 'archived') return presentReward(before);
      const [row] = await db
        .update(schema.loyaltyReward)
        .set({
          status: 'archived',
          version: before.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.loyaltyReward.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_reward.archive',
        action: 'update',
        resource: { type: 'loyalty_reward', id: row.id, display: row.name },
        before,
        after: row,
      });
      await emit(context, 'loyalty.reward.updated', row.id, rewardEventData(row));
      return presentReward(row);
    }) satisfies OperationHandler<typeof loyaltyRewardArchive>,

    rewardReorder: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      const ids = input.ids.map((ref) => {
        const id = decodePublicId('lrw', ref);
        if (!id) throw invalid('ids', 'invalid_reference');
        return id;
      });
      if (new Set(ids).size !== ids.length) throw invalid('ids', 'duplicate');
      const found = await db
        .select({ id: schema.loyaltyReward.id })
        .from(schema.loyaltyReward)
        .where(
          and(
            eq(schema.loyaltyReward.program_id, program.id),
            inArray(schema.loyaltyReward.id, ids),
          ),
        );
      if (found.length !== ids.length) throw notFound('ids');
      const last = ids.length * 10;
      await db
        .update(schema.loyaltyReward)
        .set({ sort: sql`${schema.loyaltyReward.sort} + ${last}` })
        .where(
          and(
            eq(schema.loyaltyReward.program_id, program.id),
            sql`not (${schema.loyaltyReward.id} = any(${sql.raw(`array[${ids.map((id) => `'${id}'::uuid`).join(',')}]`)}))`,
          ),
        );
      for (const [index, id] of ids.entries()) {
        await db
          .update(schema.loyaltyReward)
          .set({ sort: index * 10 })
          .where(eq(schema.loyaltyReward.id, id));
      }
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_reward.reorder',
        action: 'update',
        resource: { type: 'loyalty_program', id: program.id },
        after: { ids: input.ids },
      });
      return { ok: true as const };
    }) satisfies OperationHandler<typeof loyaltyRewardReorder>,

    redemptionList,

    redemptionGet: (async (input) => {
      const row = await findRedemption(input.id);
      const names = await rewardNames([row.reward_id]);
      return presentRedemption(row, row.reward_id ? (names.get(row.reward_id) ?? null) : null);
    }) satisfies OperationHandler<typeof loyaltyRedemptionGet>,

    redemptionCreateForMember: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await requireProgram(environment.id);
      const customerId = decodePublicId('cus', input.customer_id);
      if (!customerId) throw invalid('customer_id', 'invalid_reference');
      const member = await memberOfCustomer(program, customerId);
      if (!member) throw loyaltyError('LOYALTY_NOT_MEMBER', 'customer_id');
      const reward = await findReward(program.id, input.reward_id, true);
      const channelId = await channelOf(environment.id, input.channel_id, 'channel_id');
      const result = await redeem(context, {
        program,
        member,
        reward,
        channelId,
        key: input.idempotency_key ? `admin:${input.idempotency_key}` : `admin:${newId()}`,
        waive: input.waive_points,
        selectedVariant: input.selected_variant_id ?? null,
      });
      return {
        redemption: presentRedemption(result.row, reward.name),
        voucher_code: result.voucherCode,
        gift_card_code: result.giftCardCode,
        balance_after: {
          available: result.member.balance_available,
          pending: result.member.balance_pending,
          held: result.member.balance_held,
        },
      };
    }) satisfies OperationHandler<typeof loyaltyRedemptionCreateForMember>,

    redemptionCancel: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      const before = await findRedemption(input.id, true);
      const cancellable =
        (before.status === 'issued' && before.redemption_type === 'account_voucher') ||
        before.status === 'pending_fulfillment';
      if (!cancellable) {
        throw loyaltyError('LOYALTY_REDEMPTION_STATE', 'id', {
          status: before.status,
          redemption_type: before.redemption_type,
        });
      }
      if (before.voucher_code_id) {
        const code = await f13(
          voucherCodeUpdate,
          { id: encodePublicId('vcc', before.voucher_code_id), is_active: false },
          context,
        );
        if (code.use_count > 0) {
          throw loyaltyError('LOYALTY_REDEMPTION_STATE', 'id', { reason: 'code_used' });
        }
      }
      const restored = input.restore_points
        ? await restorePoints(context, program, before, 'redemption_cancelled')
        : null;
      const [row] = await db
        .update(schema.loyaltyRedemption)
        .set({
          status: 'cancelled',
          cancel_reason: input.reason,
          points_restored: restored ? before.points : 0,
          version: before.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.loyaltyRedemption.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      if (row.reward_id) {
        await db
          .update(schema.loyaltyReward)
          .set({ redeemed_count: sql`greatest(${schema.loyaltyReward.redeemed_count} - 1, 0)` })
          .where(eq(schema.loyaltyReward.id, row.reward_id));
      }
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_redemption.cancel',
        action: 'update',
        resource: { type: 'loyalty_redemption', id: row.id },
        before,
        after: row,
      });
      await emit(context, 'loyalty.redemption.cancelled', row.member_id, {
        redemption_id: lrd(row.id),
        member_id: lmb(row.member_id),
        customer_id: cus(row.customer_id),
        reward_id: row.reward_id ? lrw(row.reward_id) : null,
        points: row.points,
        points_restored: row.points_restored,
      });
      const names = await rewardNames([row.reward_id]);
      return presentRedemption(row, row.reward_id ? (names.get(row.reward_id) ?? null) : null);
    }) satisfies OperationHandler<typeof loyaltyRedemptionCancel>,

    redemptionMarkFulfilled: (async (input, context) => {
      const before = await findRedemption(input.id, true);
      if (before.status !== 'pending_fulfillment') {
        throw loyaltyError('LOYALTY_REDEMPTION_STATE', 'id', { status: before.status });
      }
      const [row] = await db
        .update(schema.loyaltyRedemption)
        .set({
          status: 'fulfilled',
          fulfilled_note: input.note ?? null,
          version: before.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.loyaltyRedemption.id, before.id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'loyalty_redemption.mark_fulfilled',
        action: 'update',
        resource: { type: 'loyalty_redemption', id: row.id },
        before,
        after: row,
      });
      await emit(context, 'loyalty.redemption.fulfilled', row.member_id, {
        redemption_id: lrd(row.id),
        member_id: lmb(row.member_id),
        customer_id: cus(row.customer_id),
        reward_id: row.reward_id ? lrw(row.reward_id) : null,
        points: row.points,
        points_restored: row.points_restored,
      });
      const names = await rewardNames([row.reward_id]);
      return presentRedemption(row, row.reward_id ? (names.get(row.reward_id) ?? null) : null);
    }) satisfies OperationHandler<typeof loyaltyRedemptionMarkFulfilled>,

    storefrontRewards: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      if (!program || program.status === 'archived') throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const member = await memberOfCustomer(program, shopper(context));
      if (!member || member.status === 'closed' || member.status === 'opted_out') {
        throw loyaltyError('LOYALTY_NOT_MEMBER');
      }
      const channelId = await channelOf(environment.id, input.channel, 'channel');
      const [programChannel] = await db
        .select()
        .from(schema.loyaltyProgramChannel)
        .where(
          and(
            eq(schema.loyaltyProgramChannel.program_id, program.id),
            eq(schema.loyaltyProgramChannel.channel_id, channelId),
          ),
        )
        .limit(1);
      if (!programChannel?.is_enabled) throw loyaltyError('LOYALTY_CHANNEL_DISABLED', 'channel');
      const now = new Date();
      const spendable = member.points_debt > 0 ? 0 : member.balance_available - member.balance_held;
      const items = [];
      const rewards = await liveRewards(program.id, channelId, now);
      const products = await freeProducts(rewards, localeOf(context));
      for (const reward of await localized('reward', rewards, localeOf(context))) {
        const { reason, remaining } = await eligibilityOf(reward, member, program, now);
        items.push({
          ...storefrontReward(reward, programChannel.currency, products),
          affordable: spendable >= reward.points_cost,
          points_missing: Math.max(0, reward.points_cost - spendable),
          eligible: reason === null,
          ineligible_reason: reason,
          remaining_limit: remaining,
        });
      }
      return { items };
    }) satisfies OperationHandler<typeof storefrontLoyaltyRewards>,

    storefrontRedeem: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      if (!program) throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const customerId = shopper(context);
      const member = await memberOfCustomer(program, customerId);
      if (!member || member.status === 'closed' || member.status === 'opted_out') {
        throw loyaltyError('LOYALTY_NOT_MEMBER');
      }
      const reward = await findReward(program.id, input.reward_id, true);
      const channelId = await channelOf(environment.id, input.channel, 'channel');
      const result = await redeem(context, {
        program,
        member,
        reward,
        channelId,
        key: `customer:${customerId}:${input.idempotency_key}`,
        waive: false,
        selectedVariant: input.selected_variant_id ?? null,
      });
      return {
        redemption: mine(result.row, await localizedOne('reward', reward, localeOf(context))),
        voucher_code: result.voucherCode,
        gift_card_code: result.giftCardCode,
        balance_after: {
          available: result.member.balance_available,
          pending: result.member.balance_pending,
          held: result.member.balance_held,
        },
      };
    }) satisfies OperationHandler<typeof storefrontLoyaltyRedeem>,

    storefrontRedemptions: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await programOf(environment.id);
      if (!program) throw loyaltyError('LOYALTY_PROGRAM_INACTIVE');
      const member = await memberOfCustomer(program, shopper(context));
      if (!member) throw loyaltyError('LOYALTY_NOT_MEMBER');
      const page = await redemptionList({ ...input, member_id: lmb(member.id) }, context);
      const rows =
        page.items.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyRedemption)
              .where(
                inArray(
                  schema.loyaltyRedemption.id,
                  page.items.flatMap((item) => decodePublicId('lrd', item.id) ?? []),
                ),
              );
      const byId = new Map(rows.map((row) => [lrd(row.id), row]));
      const rewardIds = rows.flatMap((row) => (row.reward_id ? [row.reward_id] : []));
      const rewards =
        rewardIds.length === 0
          ? []
          : await db
              .select()
              .from(schema.loyaltyReward)
              .where(inArray(schema.loyaltyReward.id, rewardIds));
      const texts = await localized('reward', rewards, localeOf(context));
      const rewardById = new Map(texts.map((reward) => [reward.id, reward]));
      return {
        items: page.items.flatMap((item) => {
          const row = byId.get(item.id);
          if (!row) return [];
          return [mine(row, row.reward_id ? rewardById.get(row.reward_id) : undefined)];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof storefrontLoyaltyRedemptions>,
  };
}
