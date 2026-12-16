import { randomUUID } from 'node:crypto';
import { ApiError, discountError, encodePublicId, type GiftCardEvent } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { codeCandidates, type GiftCardKeys } from './gift-card-codes.js';
import { numeric, units } from './money.js';
import type { DiscountDependencies } from './ports.js';

// F13 §6.4, §8.11.2 – §8.11.6 gift card services (slice F13.12): the ledger, usability, lookup by
// code with the brute-force limits, tender application (F15 step 8), debit at order creation and
// credit back on cancellation or refund (F15/F18). They run in the caller's scoped transaction.

export type CardRow = schema.GiftCardRow;
type EventRow = schema.GiftCardEventRow;

export const gcId = (id: string) => encodePublicId('gc', id);
export const gceId = (id: string) => encodePublicId('gce', id);

const systemContext = (): EventContext => ({
  requestId: randomUUID(),
  principal: { actor: { type: 'system', id: null } },
});

// ---------------------------------------------------------------------------------------------
// Ledger (§5.15, BR-F13-40)

export type LedgerEntry = {
  type: schema.GiftCardEventType;
  /** Signed 4-decimal units; only for balance-affecting types. */
  delta?: bigint;
  orderId?: string | null;
  checkoutId?: string | null;
  orderRefundId?: string | null;
  reason?: string | null;
  note?: string | null;
  data?: Record<string, unknown>;
  idempotencyKey?: string | null;
};

const actorColumns = (context: EventContext) => {
  const actor = context.principal.actor as {
    type: schema.GiftCardEventRow['actor_type'];
    id: string | null;
  };
  return { actor_type: actor.type, actor_id: actor.id };
};

/**
 * Appends one ledger entry to a card the caller has locked. A balance-affecting entry moves the
 * cached balance in the same statement order (update, then insert with `balance_after`), so
 * `current_balance_amount = Σ balance_delta_amount` always holds; it never goes below zero.
 */
export async function postLedger(
  card: CardRow,
  entry: LedgerEntry,
  context: EventContext,
  changes: Partial<typeof schema.giftCard.$inferInsert> = {},
): Promise<{ card: CardRow; event: EventRow }> {
  let updated = card;
  let after: string | null = null;
  if (entry.delta !== undefined) {
    const balance = (units(card.current_balance_amount) ?? 0n) + entry.delta;
    if (balance < 0n) throw discountError('GIFT_CARD_INSUFFICIENT_BALANCE', 'amount');
    after = numeric(balance);
    changes = { ...changes, current_balance_amount: after };
  }
  if (Object.keys(changes).length > 0) {
    const [row] = await db
      .update(schema.giftCard)
      .set({ ...changes, version: sql`${schema.giftCard.version} + 1` })
      .where(eq(schema.giftCard.id, card.id))
      .returning();
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    updated = row;
  }
  const [event] = await db
    .insert(schema.giftCardEvent)
    .values({
      environment_id: card.environment_id,
      gift_card_id: card.id,
      type: entry.type,
      balance_delta_amount: entry.delta === undefined ? null : numeric(entry.delta),
      balance_after_amount: after,
      currency: card.currency,
      order_id: entry.orderId ?? null,
      checkout_id: entry.checkoutId ?? null,
      order_refund_id: entry.orderRefundId ?? null,
      reason: entry.reason ?? null,
      note: entry.note ?? null,
      data: entry.data ?? {},
      idempotency_key: entry.idempotencyKey ?? null,
      ...actorColumns(context),
    })
    .returning();
  if (!event) throw new ApiError({ code: 'INTERNAL' });
  return { card: updated, event };
}

export function presentEvent(row: EventRow): GiftCardEvent {
  return {
    id: gceId(row.id),
    gift_card_id: gcId(row.gift_card_id),
    type: row.type,
    balance_delta: row.balance_delta_amount,
    balance_after: row.balance_after_amount,
    currency: row.currency,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    checkout_id: row.checkout_id ? encodePublicId('chk', row.checkout_id) : null,
    order_refund_id: row.order_refund_id ? encodePublicId('rfd', row.order_refund_id) : null,
    actor: row.actor_type ? { type: row.actor_type, id: row.actor_id } : null,
    reason: row.reason,
    note: row.note,
    data: row.data,
    occurred_at: row.occurred_at.toISOString(),
  };
}

/** `gift_card.balance_changed` for a balance-affecting ledger entry. */
export async function emitBalanceChanged(
  context: EventContext,
  card: CardRow,
  event: EventRow,
): Promise<void> {
  if (event.balance_delta_amount === null) return;
  await emit(context, 'gift_card.balance_changed', card.id, {
    gift_card_id: gcId(card.id),
    delta: event.balance_delta_amount,
    balance_after: event.balance_after_amount ?? card.current_balance_amount,
    currency: card.currency,
    event_type: event.type,
  });
}

export async function lockCard(id: string): Promise<CardRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.giftCard)
    .where(eq(schema.giftCard.id, id))
    .limit(1)
    .for('update');
  return row;
}

// ---------------------------------------------------------------------------------------------
// Usability (BR-F13-35)

export type UnusableReason =
  | 'not_active'
  | 'expired'
  | 'no_balance'
  | 'currency_mismatch'
  | 'channel_not_allowed'
  | 'locked'
  | 'pin_required';

export const isExpired = (card: CardRow, now: Date) =>
  card.status === 'expired' || (card.expires_at !== null && card.expires_at <= now);

/** Why a card cannot pay in `currency` and channel now; null when it can. */
export function unusableReason(
  card: CardRow,
  at: { currency?: string; channelId?: string | null; now: Date; pinVerified?: boolean },
): UnusableReason | null {
  if (card.status !== 'active' && card.status !== 'expired') return 'not_active';
  if (isExpired(card, at.now)) return 'expired';
  if (card.locked_until !== null && card.locked_until > at.now) return 'locked';
  if ((units(card.current_balance_amount) ?? 0n) <= 0n) return 'no_balance';
  if (at.currency !== undefined && card.currency !== at.currency) return 'currency_mismatch';
  if (
    at.channelId &&
    card.usable_channel_ids.length > 0 &&
    !card.usable_channel_ids.includes(at.channelId)
  ) {
    return 'channel_not_allowed';
  }
  if (card.pin_hash !== null && at.pinVerified === false) return 'pin_required';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Lookup by code (§8.11.1) and brute-force limits (§8.11.2)

/** The card of a typed code (any status), or undefined. */
export async function findCardByCode(
  keys: GiftCardKeys,
  environmentId: string,
  code: string,
  storePrefix: string | null,
  options: { lock?: boolean } = {},
): Promise<CardRow | undefined> {
  const hashes = codeCandidates(code, [storePrefix]).map((candidate) =>
    keys.hash(environmentId, candidate),
  );
  if (hashes.length === 0) return undefined;
  const query = db
    .select()
    .from(schema.giftCard)
    .where(
      and(
        eq(schema.giftCard.environment_id, environmentId),
        inArray(schema.giftCard.code_hash, hashes),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  return row;
}

/** §8.11.2 layers: `[window seconds, failed attempts]`. The per-IP limit is a store setting. */
export const GIFT_CARD_FAILURE_LIMITS = {
  checkout: [3600, 5],
  customer: [86_400, 10],
} as const;
/** PIN: 5 failures lock the card for an hour. */
export const PIN_ATTEMPTS = 5;
export const PIN_LOCK_SECONDS = 3600;

export type AttemptKeys = {
  ip: string;
  checkoutId?: string | null;
  customerId?: string | null;
};

function layersOf(keys: AttemptKeys, ipLimit: number): [string, number, number][] {
  const layers: [string, number, number][] = [[`ip:${keys.ip}`, 3600, ipLimit]];
  if (keys.checkoutId)
    layers.push([`checkout:${keys.checkoutId}`, ...GIFT_CARD_FAILURE_LIMITS.checkout]);
  if (keys.customerId)
    layers.push([`customer:${keys.customerId}`, ...GIFT_CARD_FAILURE_LIMITS.customer]);
  return layers;
}

/** Whether one of the failure layers is closed (GIFT_CARD_RATE_LIMITED regardless of the code). */
export async function attemptsBlocked(
  deps: Pick<DiscountDependencies, 'abuse'>,
  environmentId: string,
  keys: AttemptKeys,
  ipLimit: number,
): Promise<boolean> {
  for (const [key] of layersOf(keys, ipLimit)) {
    if (await deps.abuse.hasFlag(`gift_card_lock:${environmentId}:${key}`)) return true;
  }
  return false;
}

/** Counts one failed attempt in every layer; a layer that reaches its limit closes for its window. */
export async function recordFailedAttempt(
  deps: Pick<DiscountDependencies, 'abuse'>,
  environmentId: string,
  keys: AttemptKeys,
  ipLimit: number,
): Promise<void> {
  for (const [key, window, limit] of layersOf(keys, ipLimit)) {
    const failures = await deps.abuse.addDistinct(
      `gift_card_fail:${environmentId}:${key}`,
      randomUUID(),
      window,
    );
    if (failures >= limit)
      await deps.abuse.setFlag(`gift_card_lock:${environmentId}:${key}`, window);
  }
}

// ---------------------------------------------------------------------------------------------
// Tender application (§8.11.3, BR-F13-36, BR-F13-38)

export type TenderInput = {
  /** Raw gift card ids in the order they were attached, with whether the PIN was verified on attach. */
  giftCards: readonly { id: string; pinVerified?: boolean }[];
  currency: string;
  channelId: string;
  /** The order total (gross, 4-decimal units) the tenders pay towards. */
  total: bigint;
  /** Σ totals of gift-card product lines in the cart (BR-F13-38). */
  giftCardProductTotal: bigint;
  now: Date;
};

export type GiftCardTender = { gift_card_id: string; last4: string; amount: bigint };
export type InactiveTender = {
  gift_card_id: string;
  reason: UnusableReason | 'cannot_pay_for_gift_card';
};

/**
 * Step 8 of 01 §6.3 for gift cards: each attached card pays min(balance, amount still due), in
 * attach order; a card that cannot pay is reported inactive with its reason. Gift cards never pay
 * for gift-card products: with only such lines every card is inactive
 * (`cannot_pay_for_gift_card`, GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD), mixed carts cap the gift card
 * total at the rest. No holds: the debit happens at order creation. Store credit joins with F13.14.
 */
export async function applyGiftCardTenders(input: TenderInput): Promise<{
  tenders: GiftCardTender[];
  inactive: InactiveTender[];
  gift_card_amount: bigint;
  amount_due: bigint;
}> {
  const ids = input.giftCards.map((card) => card.id);
  const rows =
    ids.length === 0
      ? []
      : await db.select().from(schema.giftCard).where(inArray(schema.giftCard.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const tenders: GiftCardTender[] = [];
  const inactive: InactiveTender[] = [];
  let due = input.total;
  const payable = input.total - input.giftCardProductTotal;
  let paid = 0n;
  for (const attached of input.giftCards) {
    const card = byId.get(attached.id);
    if (!card) {
      inactive.push({ gift_card_id: attached.id, reason: 'not_active' });
      continue;
    }
    const reason = unusableReason(card, {
      currency: input.currency,
      channelId: input.channelId,
      now: input.now,
      pinVerified: attached.pinVerified ?? card.pin_hash === null,
    });
    if (reason) {
      inactive.push({ gift_card_id: card.id, reason });
      continue;
    }
    let cap = due;
    if (input.giftCardProductTotal > 0n) {
      if (payable <= 0n) {
        inactive.push({ gift_card_id: card.id, reason: 'cannot_pay_for_gift_card' });
        continue;
      }
      cap = cap < payable - paid ? cap : payable - paid;
    }
    const balance = units(card.current_balance_amount) ?? 0n;
    const amount = balance < cap ? balance : cap;
    if (amount <= 0n) continue;
    tenders.push({ gift_card_id: card.id, last4: card.code_last4, amount });
    due -= amount;
    paid += amount;
  }
  return { tenders, inactive, gift_card_amount: paid, amount_due: due };
}

// ---------------------------------------------------------------------------------------------
// Debit and credit (§8.11.6)

/**
 * Debits a card inside the order-creation transaction (BR-F13-37): locks it, returns the existing
 * entry for a repeated idempotency key, refuses a card that cannot pay (GIFT_CARD_NOT_USABLE with
 * `details.reason`) or whose balance is below `amount` (GIFT_CARD_INSUFFICIENT_BALANCE; F15 prices
 * again), writes `used_in_order` and emits `gift_card.used` and `gift_card.balance_changed`.
 */
export async function debitGiftCard(
  input: {
    giftCardId: string;
    amount: bigint;
    orderId: string;
    checkoutId?: string | null;
    currency?: string;
    channelId?: string | null;
    idempotencyKey?: string;
    now?: Date;
  },
  context: EventContext = systemContext(),
): Promise<EventRow> {
  if (input.amount <= 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
  const card = await lockCard(input.giftCardId);
  if (!card) throw discountError('GIFT_CARD_NOT_USABLE', 'gift_card_id', { reason: 'not_found' });
  const key = input.idempotencyKey ?? `order:${input.orderId}:debit`;
  const [existing] = await db
    .select()
    .from(schema.giftCardEvent)
    .where(
      and(
        eq(schema.giftCardEvent.gift_card_id, card.id),
        eq(schema.giftCardEvent.idempotency_key, key),
      ),
    )
    .limit(1);
  if (existing) return existing;
  const now = input.now ?? new Date();
  const reason = unusableReason(card, {
    ...(input.currency === undefined ? {} : { currency: input.currency }),
    channelId: input.channelId ?? null,
    now,
  });
  if (reason === 'no_balance') {
    throw discountError('GIFT_CARD_INSUFFICIENT_BALANCE', 'gift_card_id', {
      gift_card_id: gcId(card.id),
      balance: card.current_balance_amount,
    });
  }
  if (reason) {
    throw discountError('GIFT_CARD_NOT_USABLE', 'gift_card_id', {
      gift_card_id: gcId(card.id),
      reason,
    });
  }
  if ((units(card.current_balance_amount) ?? 0n) < input.amount) {
    throw discountError('GIFT_CARD_INSUFFICIENT_BALANCE', 'gift_card_id', {
      gift_card_id: gcId(card.id),
      balance: card.current_balance_amount,
    });
  }
  const posted = await postLedger(
    card,
    {
      type: 'used_in_order',
      delta: -input.amount,
      orderId: input.orderId,
      checkoutId: input.checkoutId ?? null,
      idempotencyKey: key,
    },
    context,
    { last_used_at: now },
  );
  await emit(context, 'gift_card.used', card.id, {
    gift_card_id: gcId(card.id),
    order_id: encodePublicId('ord', input.orderId),
    amount: numeric(input.amount),
    balance_after: posted.card.current_balance_amount,
    currency: card.currency,
  });
  await emitBalanceChanged(context, posted.card, posted.event);
  return posted.event;
}

/** The most a card may hold after a credit: its initial balance plus the positive adjustments. */
async function creditCeiling(card: CardRow): Promise<bigint> {
  const rows = await db.execute<{ total: string | null }>(sql`
    select coalesce(sum(balance_delta_amount), 0)::text as total from gift_card_event
    where gift_card_id = ${card.id} and type = 'balance_adjusted' and balance_delta_amount > 0`);
  return (units(card.initial_balance_amount) ?? 0n) + (units(rows.rows[0]?.total) ?? 0n);
}

/**
 * Credits an amount back to a card (cancellation, refund to the original card): writes
 * `refunded_in_order` and emits `gift_card.balance_changed`. Idempotent per key. An expired card
 * keeps its status (staff may extend it, §13 E19); the balance never exceeds the initial balance
 * plus positive adjustments (INVALID).
 */
export async function creditGiftCard(
  input: {
    giftCardId: string;
    amount: bigint;
    orderId?: string | null;
    orderRefundId?: string | null;
    reason: string;
    idempotencyKey: string;
  },
  context: EventContext = systemContext(),
): Promise<EventRow> {
  if (input.amount <= 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
  const card = await lockCard(input.giftCardId);
  if (!card) throw new ApiError({ code: 'NOT_FOUND', field: 'gift_card_id' });
  const [existing] = await db
    .select()
    .from(schema.giftCardEvent)
    .where(
      and(
        eq(schema.giftCardEvent.gift_card_id, card.id),
        eq(schema.giftCardEvent.idempotency_key, input.idempotencyKey),
      ),
    )
    .limit(1);
  if (existing) return existing;
  const after = (units(card.current_balance_amount) ?? 0n) + input.amount;
  if (after > (await creditCeiling(card))) {
    throw new ApiError({
      code: 'INVALID',
      field: 'amount',
      details: { reason: 'above_original_balance' },
    });
  }
  const posted = await postLedger(
    card,
    {
      type: 'refunded_in_order',
      delta: input.amount,
      orderId: input.orderId ?? null,
      orderRefundId: input.orderRefundId ?? null,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    },
    context,
  );
  await emitBalanceChanged(context, posted.card, posted.event);
  return posted.event;
}

/** F18 refunds of purchased cards (BR-F13-39): the balance, or 0 for a deactivated card. */
export async function refundableAmount(giftCardId: string): Promise<bigint> {
  const [card] = await db
    .select()
    .from(schema.giftCard)
    .where(eq(schema.giftCard.id, giftCardId))
    .limit(1);
  if (!card || card.status === 'deactivated') return 0n;
  return units(card.current_balance_amount) ?? 0n;
}

/**
 * §8.16 release: credits every card the order debited with what it debited and was not credited
 * back yet (idempotency key `order:<id>:cancel`), cards in id order. Returns the cards credited.
 */
export async function creditBackOrder(
  orderId: string,
  context: EventContext = systemContext(),
): Promise<number> {
  const rows = await db.execute<{ gift_card_id: string; net: string }>(sql`
    select gift_card_id, (-sum(balance_delta_amount))::text as net from gift_card_event
    where order_id = ${orderId} and type in ('used_in_order', 'refunded_in_order')
    group by gift_card_id having sum(balance_delta_amount) < 0
    order by gift_card_id`);
  let credited = 0;
  for (const row of rows.rows) {
    const amount = units(row.net) ?? 0n;
    if (amount <= 0n) continue;
    await creditGiftCard(
      {
        giftCardId: row.gift_card_id,
        amount,
        orderId,
        reason: 'order_cancelled',
        idempotencyKey: `order:${orderId}:cancel`,
      },
      context,
    );
    credited += 1;
  }
  return credited;
}
