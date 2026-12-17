import { randomUUID } from 'node:crypto';
import { discountError, encodePublicId } from '@commerce/contracts';
import { and, db, eq, inArray, newId, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { isLive } from './engine/engine.js';
import type { EngineContext, EngineResult } from './engine/types.js';
import { creditBackOrder, debitGiftCard } from './gift-cards.js';
import { identityOf, type Identity } from './identity.js';
import { numeric, units } from './money.js';
import { presentPromotions } from './promotion.handlers.js';
import { enqueueRefresh } from './refresh-queue.js';
import { loadSettings } from './settings.js';
import { debitStoreCredit, reverseOrderStoreCredit } from './store-credit.js';
import { codeUsage, promotionUsage, voucherUsage } from './usage.js';
import { omit } from './util.js';
import { voucherSnapshot } from './voucher.handlers.js';

// F13 §7.3, §8.16 redemption accounting (slice F13.10). F15 calls `reserveDiscounts` when a
// checkout enters payment, `commitDiscounts` inside the order-creation transaction and
// `releaseCheckout` when a code is removed; F18 calls `releaseOrder` on cancellation or expiry.
// Gift card (F13.12) and store credit (F13.14) tenders are debited by `commitDiscounts` and
// credited back by `releaseOrder`.
// Everything runs in the caller's scoped transaction.
//
// Over-redemption is impossible because `commitDiscounts` locks the promotion, voucher and code
// rows (in id order, so two commits never deadlock) before it counts live usage: a second commit
// for the last unit waits for the first and then sees its `redeemed` row.

const PROMOTION_SOURCES = new Set(['promotion', 'bundle_offer']);

export type ReleaseReason =
  | 'checkout_expired'
  | 'discount_removed'
  | 'order_cancelled'
  | 'order_expired'
  | 'payment_failed'
  | 'manual'
  | 'draft_deleted';

/** One applied discount as F15 stores it (`checkout_discount`, F13 §8.1.3), with raw ids. */
export type RedeemedDiscount = {
  source: string;
  /** The promotion (sources `promotion`, `bundle_offer`) or voucher. */
  source_id: string | null;
  promotion_rule_id: string | null;
  voucher_code_id: string | null;
  /** 4-decimal units. */
  amount: bigint;
  application_count: number | null;
};

/** What is reserved or redeemed for one checkout. */
export type RedemptionTarget = {
  checkoutId: string | null;
  channelId: string;
  currency: string;
  customer: { id: string | null; email: string | null } | null;
  /** The applied discounts of the result, the shipping discount included. */
  applied: readonly RedeemedDiscount[];
  /** Every `applied` code, also those without an amount of their own (promotion and shipping vouchers). */
  codeIds: readonly string[];
  now: Date;
};

/** The target of an engine result (`discount.evaluate`) for the checkout of `ctx`. */
export function targetOf(ctx: EngineContext, result: EngineResult): RedemptionTarget {
  const applied = [
    ...result.applied_discounts,
    ...(result.shipping_discount ? [result.shipping_discount] : []),
  ];
  const codeIds = result.voucher_code_states.flatMap((state) =>
    state.status === 'applied' && state.voucher_code_id ? [state.voucher_code_id] : [],
  );
  return {
    checkoutId: ctx.checkout_id,
    channelId: ctx.channel.id,
    currency: ctx.channel.currency,
    customer: ctx.customer ? { id: ctx.customer.id, email: ctx.customer.email } : null,
    applied: applied.map((d) => ({
      source: d.source,
      source_id: d.source_id,
      promotion_rule_id: d.promotion_rule_id,
      voucher_code_id: d.voucher_code_id,
      amount: d.amount,
      application_count: d.application_count,
    })),
    codeIds,
    now: ctx.now,
  };
}

type PromotionPlan = { amount: bigint; ruleId: string | null; count: number };

function planOf(target: RedemptionTarget) {
  const promotions = new Map<string, PromotionPlan>();
  const codes = new Map<string, bigint>();
  for (const d of target.applied) {
    if (PROMOTION_SOURCES.has(d.source) && d.source_id) {
      const entry = promotions.get(d.source_id) ?? {
        amount: 0n,
        ruleId: d.promotion_rule_id,
        count: 0,
      };
      entry.amount += d.amount;
      entry.count += d.application_count ?? 1;
      promotions.set(d.source_id, entry);
    }
    if (d.source === 'voucher' && d.voucher_code_id) {
      codes.set(d.voucher_code_id, (codes.get(d.voucher_code_id) ?? 0n) + d.amount);
    }
  }
  for (const id of target.codeIds) if (!codes.has(id)) codes.set(id, 0n);
  return { promotions, codes };
}

const limited = (p: schema.PromotionRow) =>
  p.max_redemptions !== null ||
  p.max_redemptions_per_customer !== null ||
  p.first_order_only ||
  Object.keys(p.budget_amounts).length > 0;

const gone = (sourceType: 'promotion' | 'voucher', id: string, code?: string) =>
  discountError('DISCOUNT_NO_LONGER_AVAILABLE', undefined, {
    source_type: sourceType,
    source_id: encodePublicId(sourceType === 'promotion' ? 'prm' : 'vch', id),
    ...(code === undefined ? {} : { code }),
  });

/** What is left of a channel budget after redeemed totals and other checkouts' reservations. */
function remainingBudget(
  d: { budget_amounts: Record<string, string>; discount_totals: Record<string, string> },
  channelId: string,
  reserved: string | undefined,
): bigint | null {
  const budget = units(d.budget_amounts[channelId]);
  if (budget === null) return null;
  return budget - (units(d.discount_totals[channelId]) ?? 0n) - (units(reserved) ?? 0n);
}

type CodeRows = { code: schema.VoucherCodeRow; voucher: schema.VoucherRow }[];

async function codesOf(ids: readonly string[], lock: boolean): Promise<CodeRows> {
  if (ids.length === 0) return [];
  if (lock) {
    const voucherIds = await db
      .selectDistinct({ id: schema.voucherCode.voucher_id })
      .from(schema.voucherCode)
      .where(inArray(schema.voucherCode.id, [...ids]));
    await db
      .select({ id: schema.voucher.id })
      .from(schema.voucher)
      .where(
        inArray(
          schema.voucher.id,
          voucherIds.map((row) => row.id),
        ),
      )
      .orderBy(schema.voucher.id)
      .for('update');
    await db
      .select({ id: schema.voucherCode.id })
      .from(schema.voucherCode)
      .where(inArray(schema.voucherCode.id, [...ids]))
      .orderBy(schema.voucherCode.id)
      .for('update');
  }
  return db
    .select({ code: schema.voucherCode, voucher: schema.voucher })
    .from(schema.voucherCode)
    .innerJoin(schema.voucher, eq(schema.voucher.id, schema.voucherCode.voucher_id))
    .where(inArray(schema.voucherCode.id, [...ids]))
    .orderBy(schema.voucherCode.id);
}

/**
 * Limits of a promotion against live usage without `checkoutId`'s reservations: `adding` is the
 * redemption about to be counted. Throws DISCOUNT_NO_LONGER_AVAILABLE.
 */
async function checkPromotion(
  p: schema.PromotionRow,
  plan: PromotionPlan,
  target: RedemptionTarget,
  identity: Identity | null,
): Promise<void> {
  if (!isLive(p, target.now)) throw gone('promotion', p.id);
  if (!limited(p)) return;
  const usage = (await promotionUsage([p.id], target.now, target.checkoutId, identity)).get(p.id);
  if (p.max_redemptions !== null && (usage?.count ?? 0) + 1 > p.max_redemptions) {
    throw gone('promotion', p.id);
  }
  if (
    p.max_redemptions_per_customer !== null &&
    identity !== null &&
    (usage?.customer_count ?? 0) + 1 > p.max_redemptions_per_customer
  ) {
    throw gone('promotion', p.id);
  }
  const remaining = remainingBudget(p, target.channelId, usage?.reserved[target.channelId]);
  if (remaining !== null && plan.amount > remaining) throw gone('promotion', p.id);
}

async function checkCode(
  row: CodeRows[number],
  amount: bigint,
  target: RedemptionTarget,
  identity: Identity | null,
): Promise<void> {
  const { code: c, voucher: v } = row;
  const live =
    isLive(v, target.now) &&
    c.is_active &&
    (c.starts_at === null || c.starts_at.getTime() <= target.now.getTime()) &&
    (c.expires_at === null || target.now.getTime() < c.expires_at.getTime());
  if (!live) throw gone('voucher', v.id, c.code);
  const usage = (await voucherUsage([v.id], target.now, target.checkoutId, identity)).get(v.id);
  if (v.usage_limit !== null && (usage?.count ?? 0) + 1 > v.usage_limit) {
    throw gone('voucher', v.id, c.code);
  }
  if (c.max_uses !== null) {
    const used = (await codeUsage([c.id], target.now, target.checkoutId)).get(c.id) ?? 0;
    if (used + 1 > c.max_uses) throw gone('voucher', v.id, c.code);
  }
  if (
    v.max_uses_per_customer !== null &&
    identity !== null &&
    (usage?.customer_count ?? 0) + 1 > v.max_uses_per_customer
  ) {
    throw gone('voucher', v.id, c.code);
  }
  const remaining = remainingBudget(v, target.channelId, usage?.reserved[target.channelId]);
  if (remaining !== null && amount > remaining) throw gone('voucher', v.id, c.code);
}

const customerColumns = (identity: Identity | null) => ({
  customer_id: identity?.customerId ?? null,
  customer_email: identity?.email ?? null,
});

/** The environment of the scoped transaction (`runInScope`). */
async function scopedEnvironmentId(): Promise<string> {
  const rows = await db.execute<{ id: string }>(
    sql`select current_setting('app.environment_id') as id`,
  );
  return rows.rows[0]?.id as string;
}

const systemContext = (): EventContext => ({
  requestId: randomUUID(),
  principal: { actor: { type: 'system', id: null } },
});

function redemptionEventData(row: schema.VoucherRedemptionRow) {
  return {
    voucher_id: encodePublicId('vch', row.voucher_id),
    voucher_code_id: encodePublicId('vcc', row.voucher_code_id),
    code: row.code,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    checkout_id: row.checkout_id ? encodePublicId('chk', row.checkout_id) : null,
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    email: row.customer_email,
    channel_id: encodePublicId('chn', row.channel_id),
    discount_amount: row.discount_amount,
    currency: row.currency,
  };
}

async function emitReleased(
  context: EventContext,
  rows: readonly schema.VoucherRedemptionRow[],
  previous: 'reserved' | 'redeemed',
): Promise<void> {
  for (const row of rows) {
    await emit(context, 'voucher.code_released', row.voucher_id, {
      ...redemptionEventData(row),
      previous_status: previous,
      release_reason: row.release_reason,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Reserve (§8.16 `reserve`, BR-F13-28)

/**
 * Reserves the limited promotions and the applied codes of a checkout for the reservation TTL
 * (refreshing its own reservations), after a soft check of the limits. Reservations of this
 * checkout that the result no longer needs are released (`discount_removed`).
 */
export async function reserveDiscounts(
  target: RedemptionTarget,
  context: EventContext = systemContext(),
): Promise<{ reserved_until: Date }> {
  const checkoutId = target.checkoutId;
  if (checkoutId === null) throw new Error('reserveDiscounts needs a checkout');
  const settings = await loadSettings(await scopedEnvironmentId());
  const until = new Date(target.now.getTime() + settings.voucher_reservation_ttl_minutes * 60_000);
  const identity = identityOf(target.customer);
  const plan = planOf(target);
  const promotionIds = [...plan.promotions.keys()];
  const promotions =
    promotionIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotion)
          .where(inArray(schema.promotion.id, promotionIds))
          .orderBy(schema.promotion.id);
  const reservedPromotions: string[] = [];
  for (const p of promotions) {
    if (!limited(p)) continue;
    const entry = plan.promotions.get(p.id) as PromotionPlan;
    await checkPromotion(p, entry, target, identity);
    reservedPromotions.push(p.id);
    await db.execute(sql`
      insert into promotion_redemption (id, promotion_id, promotion_rule_id, channel_id, currency,
        checkout_id, customer_id, customer_email, discount_amount, application_count, status, reserved_until)
      values (${newId()}, ${p.id}, ${entry.ruleId}, ${target.channelId}, ${target.currency},
        ${checkoutId}, ${identity?.customerId ?? null}, ${identity?.email ?? null},
        ${numeric(entry.amount)}, ${Math.max(1, entry.count)}, 'reserved', ${until})
      on conflict (environment_id, promotion_id, checkout_id) where status = 'reserved'
      do update set reserved_until = excluded.reserved_until, discount_amount = excluded.discount_amount,
        application_count = excluded.application_count, channel_id = excluded.channel_id,
        currency = excluded.currency, customer_id = excluded.customer_id,
        customer_email = excluded.customer_email`);
  }
  const codes = await codesOf([...plan.codes.keys()], false);
  for (const row of codes) {
    const amount = plan.codes.get(row.code.id) ?? 0n;
    await checkCode(row, amount, target, identity);
    await db.execute(sql`
      insert into voucher_redemption (id, voucher_id, voucher_code_id, code, channel_id, currency,
        checkout_id, customer_id, customer_email, discount_amount, status, reserved_until)
      values (${newId()}, ${row.voucher.id}, ${row.code.id}, ${row.code.code}, ${target.channelId},
        ${target.currency}, ${checkoutId}, ${identity?.customerId ?? null}, ${identity?.email ?? null},
        ${numeric(amount)}, 'reserved', ${until})
      on conflict (environment_id, voucher_code_id, checkout_id) where status = 'reserved'
      do update set reserved_until = excluded.reserved_until, discount_amount = excluded.discount_amount,
        channel_id = excluded.channel_id, currency = excluded.currency,
        customer_id = excluded.customer_id, customer_email = excluded.customer_email`);
  }
  await releaseCheckout(
    checkoutId,
    'discount_removed',
    {
      keepPromotionIds: reservedPromotions,
      keepCodeIds: codes.map((row) => row.code.id),
    },
    context,
  );
  return { reserved_until: until };
}

// ---------------------------------------------------------------------------------------------
// Commit (§8.16 `commit_discounts`, BR-F13-21)

export type CommitResult = {
  promotion_redemption_ids: string[];
  voucher_redemption_ids: string[];
  /** The `used_in_order` ledger entries of the gift card tenders (§8.11.6). */
  gift_card_event_ids: string[];
  /** The `debit` ledger entry of the store credit tender (§8.15), when there was one. */
  store_credit_transaction_id: string | null;
};

/** A gift card tender of the order (`apply_tenders`, §8.11.3): raw card id and 4-decimal units. */
export type GiftCardDebit = { giftCardId: string; amount: bigint };
/** The store credit tender of the order (§8.11.3): the paying customer (raw id) and 4-decimal units. */
export type StoreCreditDebit = { customerId: string; amount: bigint };

/**
 * Turns the checkout's discounts into redemptions of `orderId`, inside the order-creation
 * transaction: locks the promotion, voucher and code rows, re-checks every limit and budget
 * against live usage (hard check), writes `redeemed` rows (the checkout's reservations become
 * them), increments the counters and the channel totals, ends promotions and vouchers whose
 * limit or budget is now used up, and emits `voucher.code_redeemed`. Throws
 * DISCOUNT_NO_LONGER_AVAILABLE (`details.source_type`, `source_id`, `code`) when a discount is
 * gone; F15 rolls back, prices again and answers CHECKOUT_PRICE_CHANGED.
 */
export async function commitDiscounts(
  target: RedemptionTarget & {
    orderId: string;
    isDraftOrder?: boolean;
    /** Gift card tenders, debited after the discounts (BR-F13-37). */
    giftCards?: readonly GiftCardDebit[];
    /** The store credit tender, debited after the gift cards in the order currency (§8.15). */
    storeCredit?: StoreCreditDebit | null;
  },
  context: EventContext = systemContext(),
): Promise<CommitResult> {
  const identity = identityOf(target.customer);
  const plan = planOf(target);
  const now = target.now;
  // Locks in a fixed order (promotions, vouchers, codes; each by id): no deadlocks.
  const promotionIds = [...plan.promotions.keys()].sort();
  const promotions =
    promotionIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotion)
          .where(inArray(schema.promotion.id, promotionIds))
          .orderBy(schema.promotion.id)
          .for('update');
  const codes = await codesOf([...plan.codes.keys()].sort(), true);
  for (const p of promotions) {
    await checkPromotion(p, plan.promotions.get(p.id) as PromotionPlan, target, identity);
  }
  for (const row of codes) {
    await checkCode(row, plan.codes.get(row.code.id) ?? 0n, target, identity);
  }

  const out: CommitResult = {
    promotion_redemption_ids: [],
    voucher_redemption_ids: [],
    gift_card_event_ids: [],
    store_credit_transaction_id: null,
  };
  for (const p of promotions) {
    const entry = plan.promotions.get(p.id) as PromotionPlan;
    const values = {
      status: 'redeemed' as const,
      order_id: target.orderId,
      redeemed_at: now,
      reserved_until: null,
      discount_amount: numeric(entry.amount),
      application_count: Math.max(1, entry.count),
      promotion_rule_id: entry.ruleId,
      ...customerColumns(identity),
    };
    const [updated] =
      target.checkoutId === null
        ? []
        : await db
            .update(schema.promotionRedemption)
            .set(values)
            .where(
              and(
                eq(schema.promotionRedemption.promotion_id, p.id),
                eq(schema.promotionRedemption.checkout_id, target.checkoutId),
                eq(schema.promotionRedemption.status, 'reserved'),
              ),
            )
            .returning({ id: schema.promotionRedemption.id });
    const id =
      updated?.id ??
      (
        await db
          .insert(schema.promotionRedemption)
          .values({
            ...values,
            promotion_id: p.id,
            channel_id: target.channelId,
            currency: target.currency,
            checkout_id: target.checkoutId,
          })
          .returning({ id: schema.promotionRedemption.id })
      )[0]?.id;
    if (id) out.promotion_redemption_ids.push(id);
    const totals = addTotal(p.discount_totals, target.channelId, entry.amount);
    const count = p.redemption_count + 1;
    await db
      .update(schema.promotion)
      .set({ redemption_count: count, discount_totals: totals })
      .where(eq(schema.promotion.id, p.id));
    await endPromotionIfUsedUp(
      { ...p, redemption_count: count, discount_totals: totals },
      target,
      context,
    );
  }

  const voucherCounts = new Map<string, { row: schema.VoucherRow; uses: number; amount: bigint }>();
  for (const row of codes) {
    const amount = plan.codes.get(row.code.id) ?? 0n;
    const values = {
      status: 'redeemed' as const,
      order_id: target.orderId,
      redeemed_at: now,
      reserved_until: null,
      discount_amount: numeric(amount),
      is_draft_order: target.isDraftOrder ?? false,
      ...customerColumns(identity),
    };
    const [updated] =
      target.checkoutId === null
        ? []
        : await db
            .update(schema.voucherRedemption)
            .set(values)
            .where(
              and(
                eq(schema.voucherRedemption.voucher_code_id, row.code.id),
                eq(schema.voucherRedemption.checkout_id, target.checkoutId),
                eq(schema.voucherRedemption.status, 'reserved'),
              ),
            )
            .returning();
    const redemption =
      updated ??
      (
        await db
          .insert(schema.voucherRedemption)
          .values({
            ...values,
            voucher_id: row.voucher.id,
            voucher_code_id: row.code.id,
            code: row.code.code,
            channel_id: target.channelId,
            currency: target.currency,
            checkout_id: target.checkoutId,
          })
          .returning()
      )[0];
    if (!redemption) continue;
    out.voucher_redemption_ids.push(redemption.id);
    await db
      .update(schema.voucherCode)
      .set({
        use_count: sql`${schema.voucherCode.use_count} + 1`,
        first_used_at: sql`coalesce(${schema.voucherCode.first_used_at}, ${now})`,
        last_used_at: now,
      })
      .where(eq(schema.voucherCode.id, row.code.id));
    const tally = voucherCounts.get(row.voucher.id) ?? { row: row.voucher, uses: 0, amount: 0n };
    tally.uses += 1;
    tally.amount += amount;
    voucherCounts.set(row.voucher.id, tally);
    await emit(context, 'voucher.code_redeemed', row.voucher.id, redemptionEventData(redemption));
  }
  for (const { row, uses, amount } of voucherCounts.values()) {
    const totals = addTotal(row.discount_totals, target.channelId, amount);
    const usageCount = row.usage_count + uses;
    await db
      .update(schema.voucher)
      .set({ usage_count: usageCount, discount_totals: totals })
      .where(eq(schema.voucher.id, row.id));
    await endVoucherIfUsedUp(
      { ...row, usage_count: usageCount, discount_totals: totals },
      target,
      context,
    );
  }
  // §8.16: gift card tenders are debited in the same transaction, cards locked in id order. A
  // card that cannot pay any more throws GIFT_CARD_INSUFFICIENT_BALANCE / GIFT_CARD_NOT_USABLE and
  // F15 prices again.
  const debits = [...(target.giftCards ?? [])]
    .filter((debit) => debit.amount > 0n)
    .sort((a, b) => a.giftCardId.localeCompare(b.giftCardId));
  for (const debit of debits) {
    const event = await debitGiftCard(
      {
        giftCardId: debit.giftCardId,
        amount: debit.amount,
        orderId: target.orderId,
        checkoutId: target.checkoutId,
        currency: target.currency,
        channelId: target.channelId,
        now,
      },
      context,
    );
    out.gift_card_event_ids.push(event.id);
  }
  // §8.15: the store credit tender; STORE_CREDIT_INSUFFICIENT / _ACCOUNT_FROZEN / _UNAVAILABLE make
  // F15 price again (§13 E25, E26).
  if (target.storeCredit && target.storeCredit.amount > 0n) {
    const debit = await debitStoreCredit(
      {
        customerId: target.storeCredit.customerId,
        currency: target.currency,
        amount: target.storeCredit.amount,
        orderId: target.orderId,
        checkoutId: target.checkoutId,
        now,
      },
      context,
    );
    out.store_credit_transaction_id = debit.id;
  }
  if (target.checkoutId !== null) {
    await releaseCheckout(target.checkoutId, 'discount_removed', {}, context);
  }
  return out;
}

function addTotal(
  totals: Record<string, string>,
  channelId: string,
  delta: bigint,
): Record<string, string> {
  const next = (units(totals[channelId]) ?? 0n) + delta;
  return { ...totals, [channelId]: numeric(next < 0n ? 0n : next) };
}

/** BR-F13-20: a promotion whose redemption cap or channel budget is used up ends. */
async function endPromotionIfUsedUp(
  p: schema.PromotionRow,
  target: RedemptionTarget,
  context: EventContext,
): Promise<void> {
  let reason: 'redemption_limit_reached' | 'budget_exhausted';
  let event: { channel_id: string | null; limit_kind: 'amount' | 'redemptions'; used: string };
  const budget = units(p.budget_amounts[target.channelId]);
  const total = units(p.discount_totals[target.channelId]) ?? 0n;
  if (p.max_redemptions !== null && p.redemption_count >= p.max_redemptions) {
    reason = 'redemption_limit_reached';
    event = { channel_id: null, limit_kind: 'redemptions', used: String(p.redemption_count) };
  } else if (budget !== null && total >= budget) {
    reason = 'budget_exhausted';
    event = {
      channel_id: encodePublicId('chn', target.channelId),
      limit_kind: 'amount',
      used: numeric(total),
    };
  } else {
    return;
  }
  if (p.status !== 'active' && p.status !== 'scheduled' && p.status !== 'paused') return;
  const [ended] = await db
    .update(schema.promotion)
    .set({
      status: 'ended',
      end_reason: reason,
      ended_at: target.now,
      version: sql`${schema.promotion.version} + 1`,
      updated_at: target.now,
    })
    .where(eq(schema.promotion.id, p.id))
    .returning();
  if (!ended) return;
  await emit(context, 'promotion.budget_exhausted', p.id, {
    promotion_id: encodePublicId('prm', p.id),
    ...event,
  });
  const [presented] = await presentPromotions([ended]);
  if (presented) {
    const snapshot = omit(presented, 'private_metadata');
    await emit(context, 'promotion.ended', p.id, {
      promotion: snapshot,
      end_reason: reason,
      channel_ids: snapshot.channel_ids,
    });
  }
  await enqueueRefresh('promotion', [p.id]);
}

/** A voucher whose usage limit or channel budget is used up ends (as promotions, BR-F13-20). */
async function endVoucherIfUsedUp(
  v: schema.VoucherRow,
  target: RedemptionTarget,
  context: EventContext,
): Promise<void> {
  const budget = units(v.budget_amounts[target.channelId]);
  const total = units(v.discount_totals[target.channelId]) ?? 0n;
  const reason =
    v.usage_limit !== null && v.usage_count >= v.usage_limit
      ? ('redemption_limit_reached' as const)
      : budget !== null && total >= budget
        ? ('budget_exhausted' as const)
        : null;
  if (reason === null) return;
  if (v.status !== 'active' && v.status !== 'scheduled' && v.status !== 'paused') return;
  const [ended] = await db
    .update(schema.voucher)
    .set({
      status: 'ended',
      end_reason: reason,
      ended_at: target.now,
      version: sql`${schema.voucher.version} + 1`,
      updated_at: target.now,
    })
    .where(eq(schema.voucher.id, v.id))
    .returning();
  if (ended) {
    await emit(context, 'voucher.ended', v.id, {
      voucher: await voucherSnapshot(ended),
      end_reason: reason,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Release (§8.16 `release`, §7.3)

/**
 * Releases the live reservations of a checkout (code removed, discount no longer applied after
 * repricing, checkout expired), except those named in `keep`; `codeIds` limits it to codes.
 */
export async function releaseCheckout(
  checkoutId: string,
  reason: ReleaseReason,
  keep: {
    keepPromotionIds?: readonly string[];
    keepCodeIds?: readonly string[];
    codeIds?: readonly string[];
  } = {},
  context: EventContext = systemContext(),
): Promise<number> {
  const now = new Date();
  const set = { status: 'released' as const, released_at: now, release_reason: reason };
  let count = 0;
  if (keep.codeIds === undefined) {
    const promotions = await db
      .update(schema.promotionRedemption)
      .set(set)
      .where(
        and(
          eq(schema.promotionRedemption.checkout_id, checkoutId),
          eq(schema.promotionRedemption.status, 'reserved'),
          keep.keepPromotionIds && keep.keepPromotionIds.length > 0
            ? sql`${schema.promotionRedemption.promotion_id} not in (${sql.join(
                keep.keepPromotionIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`
            : sql`true`,
        ),
      )
      .returning({ id: schema.promotionRedemption.id });
    count += promotions.length;
  }
  const released = await db
    .update(schema.voucherRedemption)
    .set(set)
    .where(
      and(
        eq(schema.voucherRedemption.checkout_id, checkoutId),
        eq(schema.voucherRedemption.status, 'reserved'),
        keep.keepCodeIds && keep.keepCodeIds.length > 0
          ? sql`${schema.voucherRedemption.voucher_code_id} not in (${sql.join(
              keep.keepCodeIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
          : sql`true`,
        keep.codeIds === undefined
          ? sql`true`
          : keep.codeIds.length === 0
            ? sql`false`
            : inArray(schema.voucherRedemption.voucher_code_id, [...keep.codeIds]),
      ),
    )
    .returning();
  await emitReleased(context, released, 'reserved');
  return count + released.length;
}

/** Gives a redeemed row's use back to the counters and the channel total. */
async function uncountPromotion(row: schema.PromotionRedemptionRow): Promise<void> {
  const [p] = await db
    .select()
    .from(schema.promotion)
    .where(eq(schema.promotion.id, row.promotion_id))
    .for('update');
  if (!p) return;
  await db
    .update(schema.promotion)
    .set({
      redemption_count: Math.max(0, p.redemption_count - 1),
      discount_totals: addTotal(
        p.discount_totals,
        row.channel_id,
        -(units(row.discount_amount) ?? 0n),
      ),
    })
    .where(eq(schema.promotion.id, p.id));
}

async function uncountVoucher(row: schema.VoucherRedemptionRow): Promise<void> {
  const [v] = await db
    .select()
    .from(schema.voucher)
    .where(eq(schema.voucher.id, row.voucher_id))
    .for('update');
  if (!v) return;
  await db
    .update(schema.voucher)
    .set({
      usage_count: Math.max(0, v.usage_count - 1),
      discount_totals: addTotal(
        v.discount_totals,
        row.channel_id,
        -(units(row.discount_amount) ?? 0n),
      ),
    })
    .where(eq(schema.voucher.id, v.id));
  await db
    .update(schema.voucherCode)
    .set({ use_count: sql`greatest(${schema.voucherCode.use_count} - 1, 0)` })
    .where(eq(schema.voucherCode.id, row.voucher_code_id));
}

/**
 * F18 calls this when an order is cancelled or expires (with
 * `release_redemption_on_order_cancel`) or a draft order is deleted: its redemptions become
 * `released` and the counters and totals give the use back. Ended promotions and vouchers stay
 * ended (BR-F13-20: only `promotion.resume` reopens them). Gift card tenders are credited back
 * to their cards first, whatever the setting (`refunded_in_order`, key `order:<id>:cancel`), and
 * store credit debits are reversed to their lots (`reverse_debit`, §8.15).
 */
export async function releaseOrder(
  orderId: string,
  reason: 'order_cancelled' | 'order_expired' | 'draft_deleted' | 'manual',
  context: EventContext = systemContext(),
): Promise<number> {
  // Gift card tenders go back to their cards whatever the redemption setting (§8.16, AC-F13-34).
  const credited =
    (await creditBackOrder(orderId, context)) + (await reverseOrderStoreCredit(orderId, context));
  if (reason === 'order_cancelled' || reason === 'order_expired') {
    const settings = await loadSettings(await scopedEnvironmentId());
    if (!settings.release_redemption_on_order_cancel) return credited;
  }
  const now = new Date();
  const set = { status: 'released' as const, released_at: now, release_reason: reason };
  const promotions = await db
    .update(schema.promotionRedemption)
    .set(set)
    .where(
      and(
        eq(schema.promotionRedemption.order_id, orderId),
        eq(schema.promotionRedemption.status, 'redeemed'),
      ),
    )
    .returning();
  for (const row of [...promotions].sort((a, b) => a.promotion_id.localeCompare(b.promotion_id))) {
    await uncountPromotion(row);
  }
  const vouchers = await db
    .update(schema.voucherRedemption)
    .set(set)
    .where(
      and(
        eq(schema.voucherRedemption.order_id, orderId),
        eq(schema.voucherRedemption.status, 'redeemed'),
      ),
    )
    .returning();
  for (const row of [...vouchers].sort((a, b) => a.voucher_id.localeCompare(b.voucher_id))) {
    await uncountVoucher(row);
  }
  await emitReleased(context, vouchers, 'redeemed');
  return credited + promotions.length + vouchers.length;
}

/** `voucher_redemption.release`: one row; null when it does not exist, false when already released. */
export async function releaseVoucherRedemption(
  id: string,
  reason: ReleaseReason,
  context: EventContext,
): Promise<schema.VoucherRedemptionRow | null | false> {
  const [row] = await db
    .select()
    .from(schema.voucherRedemption)
    .where(eq(schema.voucherRedemption.id, id))
    .for('update');
  if (!row) return null;
  if (row.status === 'released') return false;
  const [released] = await db
    .update(schema.voucherRedemption)
    .set({ status: 'released', released_at: new Date(), release_reason: reason })
    .where(eq(schema.voucherRedemption.id, id))
    .returning();
  if (!released) return null;
  if (row.status === 'redeemed') await uncountVoucher(row);
  await emitReleased(context, [released], row.status);
  return released;
}

// ---------------------------------------------------------------------------------------------
// Sweeper (§7.3: expired reservations flipped to released every 5 minutes)

export const DISCOUNTS_SWEEP_JOB = 'discounts.sweep';

/**
 * Expired reservations already count as nothing (BR-F13-18); the sweeper marks them `released`
 * (`checkout_expired`) so lists and statistics show what happened.
 */
export function reservationSweeper(now: () => Date = () => new Date()) {
  return {
    async tick(): Promise<number> {
      const at = now();
      const due = await runCrossEnv('discount_reservation_sweep', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct r.environment_id, e.organization_id from (
            select environment_id from promotion_redemption
              where status = 'reserved' and reserved_until <= ${at}
            union
            select environment_id from voucher_redemption
              where status = 'reserved' and reserved_until <= ${at}
          ) r join environment e on e.id = r.environment_id`);
        return rows.rows;
      });
      let swept = 0;
      for (const item of due) {
        swept += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const set = {
              status: 'released' as const,
              released_at: at,
              release_reason: 'checkout_expired',
            };
            const promotions = await db
              .update(schema.promotionRedemption)
              .set(set)
              .where(
                sql`${schema.promotionRedemption.status} = 'reserved' and ${schema.promotionRedemption.reserved_until} <= ${at}`,
              )
              .returning({ id: schema.promotionRedemption.id });
            const vouchers = await db
              .update(schema.voucherRedemption)
              .set(set)
              .where(
                sql`${schema.voucherRedemption.status} = 'reserved' and ${schema.voucherRedemption.reserved_until} <= ${at}`,
              )
              .returning();
            await emitReleased(systemContext(), vouchers, 'reserved');
            return promotions.length + vouchers.length;
          },
        );
      }
      return swept;
    },
  };
}
