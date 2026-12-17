import { randomUUID } from 'node:crypto';
import {
  ApiError,
  discountError,
  encodePublicId,
  type StoreCreditAccount,
  type StoreCreditTransaction,
} from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { numeric, units } from './money.js';
import { loadSettings } from './settings.js';

// F13 §6.5, §8.15 store credit services (slice F13.14): the lot ledger, credit, debit at order
// creation, reversal on cancellation, staff adjustments, lot expiry and the tender of F15 step 8.
// They run in the caller's scoped transaction; every write locks the account row first, so two
// writers of one account never interleave.
//
// A lot is any ledger row with `lot_remaining_amount` set: credits, positive adjustments and the
// part of a reversal that could not go back to its (expired) lot. Debits, expiry and negative
// adjustments consume lots FIFO by expiry (NULL last), then by `occurred_at` (BR-F13-44) and record
// what they took in `lot_allocations`; a reversal records there the lots it restored.

export type AccountRow = schema.StoreCreditAccountRow;
export type TransactionRow = schema.StoreCreditTransactionRow;
type Source = TransactionRow['source'];
type Allocation = { credit_transaction_id: string; amount: string };

export const scaId = (id: string) => encodePublicId('sca', id);
export const sctId = (id: string) => encodePublicId('sct', id);

const systemContext = (): EventContext => ({
  requestId: randomUUID(),
  principal: { actor: { type: 'system', id: null } },
});

const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const amountOf = (value: string | null | undefined) => units(value) ?? 0n;

async function scopedEnvironmentId(): Promise<string> {
  const rows = await db.execute<{ id: string }>(
    sql`select current_setting('app.environment_id') as id`,
  );
  return rows.rows[0]?.id as string;
}

/** `months` after `from` (UTC calendar months; the day clamps to the end of a shorter month). */
export function addMonths(from: Date, months: number): Date {
  const out = new Date(from.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

const REFUND_SOURCES = new Set<Source>(['refund', 'refund_of_spend', 'return_resolution']);

/** §8.15: the default lot expiry of a credit from `source` (refund sources have their own). */
export function defaultExpiry(
  settings: schema.DiscountSettingsRow,
  source: Source,
  now: Date,
): Date | null {
  const months = REFUND_SOURCES.has(source)
    ? settings.store_credit_refund_expiry_months
    : settings.store_credit_default_expiry_months;
  return months === null ? null : addMonths(now, months);
}

// ---------------------------------------------------------------------------------------------
// Presentation

export function presentAccount(row: AccountRow): StoreCreditAccount {
  return {
    id: scaId(row.id),
    customer_id: encodePublicId('cus', row.customer_id),
    currency: row.currency,
    balance: row.balance_amount,
    status: row.status,
    lifetime_credited: row.lifetime_credited_amount,
    lifetime_debited: row.lifetime_debited_amount,
    next_expiry_at: iso(row.next_expiry_at),
    last_activity_at: iso(row.last_activity_at),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentTransaction(row: TransactionRow): StoreCreditTransaction {
  const ref = (prefix: string, id: string | null) => (id ? encodePublicId(prefix, id) : null);
  return {
    id: sctId(row.id),
    account_id: scaId(row.account_id),
    customer_id: encodePublicId('cus', row.customer_id),
    type: row.type,
    source: row.source,
    amount: row.amount,
    currency: row.currency,
    balance_after: row.balance_after_amount,
    lot_expires_at: iso(row.lot_expires_at),
    lot_remaining: row.lot_remaining_amount,
    lot_allocations: (row.lot_allocations ?? []).map((entry) => ({
      credit_transaction_id: sctId(entry.credit_transaction_id),
      amount: entry.amount,
    })),
    reverses_transaction_id: ref('sct', row.reverses_transaction_id),
    order_id: ref('ord', row.order_id),
    checkout_id: ref('chk', row.checkout_id),
    order_refund_id: ref('rfd', row.order_refund_id),
    order_return_id: ref('ret', row.order_return_id),
    gift_card_id: ref('gc', row.gift_card_id),
    reason_code: row.reason_code,
    note: row.note,
    customer_visible_note: row.customer_visible_note,
    actor: row.actor_type ? { type: row.actor_type, id: row.actor_id } : null,
    occurred_at: row.occurred_at.toISOString(),
  };
}

const EVENT_OF: Record<TransactionRow['type'], string> = {
  credit: 'store_credit.credited',
  reversal: 'store_credit.credited',
  debit: 'store_credit.debited',
  adjustment: 'store_credit.adjusted',
  expiry: 'store_credit.expired',
};

async function emitMovement(
  context: EventContext,
  account: AccountRow,
  tx: TransactionRow,
  notifyCustomer = false,
): Promise<void> {
  await emit(context, EVENT_OF[tx.type], account.id, {
    account_id: scaId(account.id),
    customer_id: encodePublicId('cus', account.customer_id),
    transaction_id: sctId(tx.id),
    currency: tx.currency,
    type: tx.type,
    amount: tx.amount,
    balance_after: tx.balance_after_amount,
    source: tx.source,
    reason_code: tx.reason_code,
    customer_visible_note: tx.customer_visible_note,
    order_id: tx.order_id ? encodePublicId('ord', tx.order_id) : null,
    notify_customer: notifyCustomer,
  });
}

// ---------------------------------------------------------------------------------------------
// Accounts and the ledger

export async function lockAccount(id: string): Promise<AccountRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.storeCreditAccount)
    .where(eq(schema.storeCreditAccount.id, id))
    .limit(1)
    .for('update');
  return row;
}

/** The account of a customer and currency, locked; undefined when none exists. */
export async function accountOf(
  customerId: string,
  currency: string,
  options: { lock?: boolean } = {},
): Promise<AccountRow | undefined> {
  const query = db
    .select()
    .from(schema.storeCreditAccount)
    .where(
      and(
        eq(schema.storeCreditAccount.customer_id, customerId),
        eq(schema.storeCreditAccount.currency, currency),
      ),
    )
    .limit(1);
  const [row] = await (options.lock === false ? query : query.for('update'));
  return row;
}

/** BR-F13-42: one account per (customer, currency), created on first credit; returned locked. */
async function openAccount(
  customerId: string,
  currency: string,
  context: EventContext,
): Promise<AccountRow> {
  const actor = context.principal.actor as { type: AccountRow['created_by_type']; id: string };
  await db
    .insert(schema.storeCreditAccount)
    .values({
      customer_id: customerId,
      currency,
      created_by_type: actor.type,
      created_by_id: actor.id,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .onConflictDoNothing();
  const account = await accountOf(customerId, currency);
  if (!account) throw new ApiError({ code: 'INTERNAL' });
  return account;
}

async function findByKey(accountId: string, key: string): Promise<TransactionRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.storeCreditTransaction)
    .where(
      and(
        eq(schema.storeCreditTransaction.account_id, accountId),
        eq(schema.storeCreditTransaction.idempotency_key, key),
      ),
    )
    .limit(1);
  return row;
}

/** Open lots of an account, locked, in consumption order (BR-F13-44). */
async function openLots(accountId: string): Promise<TransactionRow[]> {
  return db
    .select()
    .from(schema.storeCreditTransaction)
    .where(
      and(
        eq(schema.storeCreditTransaction.account_id, accountId),
        sql`${schema.storeCreditTransaction.lot_remaining_amount} > 0`,
      ),
    )
    .orderBy(
      sql`${schema.storeCreditTransaction.lot_expires_at} asc nulls last`,
      schema.storeCreditTransaction.occurred_at,
      schema.storeCreditTransaction.id,
    )
    .for('update');
}

type Entry = {
  type: TransactionRow['type'];
  source: Source;
  /** Signed 4-decimal units, ≠ 0. */
  amount: bigint;
  /** Opens a lot of this much (credits, positive adjustments, part of a reversal). */
  lot?: { remaining: bigint; expiresAt: Date | null };
  allocations?: Allocation[];
  reversesTransactionId?: string | null;
  orderId?: string | null;
  checkoutId?: string | null;
  orderRefundId?: string | null;
  orderReturnId?: string | null;
  giftCardId?: string | null;
  reasonCode?: string | null;
  note?: string | null;
  customerVisibleNote?: string | null;
  idempotencyKey?: string | null;
  now: Date;
};

/**
 * Appends one entry to a locked account and moves the cached balance with it, so
 * `balance_amount = Σ amount` always holds (BR-F13-45); the balance never goes below zero. The
 * caller has already changed the lots the entry consumed or restored.
 */
async function post(
  account: AccountRow,
  entry: Entry,
  context: EventContext,
): Promise<{ account: AccountRow; tx: TransactionRow }> {
  const balance = amountOf(account.balance_amount) + entry.amount;
  if (balance < 0n) {
    throw discountError('STORE_CREDIT_INSUFFICIENT', 'amount', {
      balance: account.balance_amount,
    });
  }
  const actor = context.principal.actor as { type: TransactionRow['actor_type']; id: string };
  const [tx] = await db
    .insert(schema.storeCreditTransaction)
    .values({
      account_id: account.id,
      customer_id: account.customer_id,
      type: entry.type,
      source: entry.source,
      amount: numeric(entry.amount),
      currency: account.currency,
      balance_after_amount: numeric(balance),
      lot_expires_at: entry.lot?.expiresAt ?? null,
      lot_remaining_amount: entry.lot ? numeric(entry.lot.remaining) : null,
      lot_allocations: entry.allocations ?? null,
      reverses_transaction_id: entry.reversesTransactionId ?? null,
      order_id: entry.orderId ?? null,
      checkout_id: entry.checkoutId ?? null,
      order_refund_id: entry.orderRefundId ?? null,
      order_return_id: entry.orderReturnId ?? null,
      gift_card_id: entry.giftCardId ?? null,
      reason_code: entry.reasonCode ?? null,
      note: entry.note ?? null,
      customer_visible_note: entry.customerVisibleNote ?? null,
      actor_type: actor.type,
      actor_id: actor.id,
      idempotency_key: entry.idempotencyKey ?? null,
      occurred_at: entry.now,
    })
    .returning();
  if (!tx) throw new ApiError({ code: 'INTERNAL' });
  let credited = amountOf(account.lifetime_credited_amount);
  let debited = amountOf(account.lifetime_debited_amount);
  if (entry.type === 'debit') debited -= entry.amount;
  else if (entry.type === 'reversal') debited -= entry.amount;
  else if (entry.amount > 0n) credited += entry.amount;
  const next = await db.execute<{ at: Date | string | null }>(sql`
    select min(lot_expires_at) as at from store_credit_transaction
    where account_id = ${account.id} and lot_remaining_amount > 0`);
  const nextAt = next.rows[0]?.at;
  const [updated] = await db
    .update(schema.storeCreditAccount)
    .set({
      balance_amount: numeric(balance),
      lifetime_credited_amount: numeric(credited),
      lifetime_debited_amount: numeric(debited < 0n ? 0n : debited),
      next_expiry_at: nextAt ? new Date(nextAt) : null,
      last_activity_at: entry.now,
      version: sql`${schema.storeCreditAccount.version} + 1`,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .where(eq(schema.storeCreditAccount.id, account.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
  return { account: updated, tx };
}

/** Takes `amount` from the open lots FIFO (BR-F13-44); the caller expired the due lots first. */
async function consume(account: AccountRow, amount: bigint): Promise<Allocation[]> {
  const allocations: Allocation[] = [];
  let left = amount;
  for (const lot of await openLots(account.id)) {
    if (left <= 0n) break;
    const remaining = amountOf(lot.lot_remaining_amount);
    const take = remaining < left ? remaining : left;
    await db
      .update(schema.storeCreditTransaction)
      .set({ lot_remaining_amount: numeric(remaining - take) })
      .where(eq(schema.storeCreditTransaction.id, lot.id));
    allocations.push({ credit_transaction_id: lot.id, amount: numeric(take) });
    left -= take;
  }
  if (left > 0n) {
    throw discountError('STORE_CREDIT_INSUFFICIENT', 'amount', {
      balance: account.balance_amount,
    });
  }
  return allocations;
}

/**
 * Expires the lots of a locked account whose `lot_expires_at` passed: one `expiry` entry per lot
 * for its remainder (§8.15 `expire_lots`), `store_credit.expired` each. Returns the account after.
 */
export async function expireDueLots(
  account: AccountRow,
  now: Date,
  context: EventContext = systemContext(),
): Promise<{ account: AccountRow; expired: number }> {
  let current = account;
  let expired = 0;
  const due = (await openLots(account.id)).filter(
    (lot) => lot.lot_expires_at !== null && lot.lot_expires_at <= now,
  );
  for (const lot of due) {
    const remaining = amountOf(lot.lot_remaining_amount);
    await db
      .update(schema.storeCreditTransaction)
      .set({ lot_remaining_amount: numeric(0n) })
      .where(eq(schema.storeCreditTransaction.id, lot.id));
    const posted = await post(
      current,
      {
        type: 'expiry',
        source: 'expiry',
        amount: -remaining,
        allocations: [{ credit_transaction_id: lot.id, amount: numeric(remaining) }],
        idempotencyKey: `expiry:${lot.id}`,
        now,
      },
      context,
    );
    current = posted.account;
    expired += 1;
    await emitMovement(context, current, posted.tx);
  }
  return { account: current, expired };
}

// ---------------------------------------------------------------------------------------------
// Credit (§8.15 `credit`)

export type CreditInput = {
  customerId: string;
  currency: string;
  /** 4-decimal units, > 0. */
  amount: bigint;
  source: Source;
  reasonCode?: string | null;
  note?: string | null;
  customerVisibleNote?: string | null;
  /** Lot expiry; `undefined` = the store default for the source, `null` = never. */
  expiresAt?: Date | null;
  orderId?: string | null;
  orderRefundId?: string | null;
  orderReturnId?: string | null;
  giftCardId?: string | null;
  idempotencyKey?: string | null;
  notifyCustomer?: boolean;
  now?: Date;
};

/**
 * Credits a customer: opens the account on first credit (BR-F13-42), refuses a closed one
 * (STATE_TRANSITION), returns the existing entry for a repeated idempotency key, writes a `credit`
 * lot with the expiry of the source and emits `store_credit.credited`. Permission and approval
 * checks are the caller's (operations); refunds come through F18's port.
 */
export async function creditStoreCredit(
  input: CreditInput,
  context: EventContext = systemContext(),
): Promise<{ account: AccountRow; transaction: TransactionRow; replayed: boolean }> {
  if (input.amount <= 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
  const now = input.now ?? new Date();
  const account = await openAccount(input.customerId, input.currency, context);
  if (input.idempotencyKey) {
    const existing = await findByKey(account.id, input.idempotencyKey);
    if (existing) return { account, transaction: existing, replayed: true };
  }
  if (account.status === 'closed') {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { reason: 'account_closed', status: account.status },
    });
  }
  const expiresAt =
    input.expiresAt !== undefined
      ? input.expiresAt
      : defaultExpiry(await loadSettings(await scopedEnvironmentId()), input.source, now);
  const posted = await post(
    account,
    {
      type: 'credit',
      source: input.source,
      amount: input.amount,
      lot: { remaining: input.amount, expiresAt },
      orderId: input.orderId ?? null,
      orderRefundId: input.orderRefundId ?? null,
      orderReturnId: input.orderReturnId ?? null,
      giftCardId: input.giftCardId ?? null,
      reasonCode: input.reasonCode ?? null,
      note: input.note ?? null,
      customerVisibleNote: input.customerVisibleNote ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      now,
    },
    context,
  );
  await emitMovement(context, posted.account, posted.tx, input.notifyCustomer ?? false);
  return { account: posted.account, transaction: posted.tx, replayed: false };
}

// ---------------------------------------------------------------------------------------------
// Debit at order creation (§8.15 `debit`, BR-F13-37 analogue)

/**
 * Pays `amount` of an order from the customer's store credit inside the order-creation
 * transaction: STORE_CREDIT_UNAVAILABLE when store credit is off or the account is closed,
 * STORE_CREDIT_ACCOUNT_FROZEN, STORE_CREDIT_INSUFFICIENT when the balance (after expiring due
 * lots, §13 E26) is short; F15 prices again. Idempotent per order (`order:<id>:debit`).
 */
export async function debitStoreCredit(
  input: {
    customerId: string;
    currency: string;
    amount: bigint;
    orderId: string;
    checkoutId?: string | null;
    idempotencyKey?: string;
    now?: Date;
  },
  context: EventContext = systemContext(),
): Promise<TransactionRow> {
  if (input.amount <= 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
  const now = input.now ?? new Date();
  const key = input.idempotencyKey ?? `order:${input.orderId}:debit`;
  const account = await accountOf(input.customerId, input.currency);
  if (!account) {
    throw discountError('STORE_CREDIT_INSUFFICIENT', 'store_credit', { balance: '0.0000' });
  }
  const existing = await findByKey(account.id, key);
  if (existing) return existing;
  const settings = await loadSettings(await scopedEnvironmentId());
  if (!settings.store_credit_enabled || account.status === 'closed') {
    throw discountError('STORE_CREDIT_UNAVAILABLE', 'store_credit');
  }
  if (account.status === 'frozen') {
    throw discountError('STORE_CREDIT_ACCOUNT_FROZEN', 'store_credit');
  }
  const current = (await expireDueLots(account, now, context)).account;
  if (amountOf(current.balance_amount) < input.amount) {
    throw discountError('STORE_CREDIT_INSUFFICIENT', 'store_credit', {
      balance: current.balance_amount,
    });
  }
  const allocations = await consume(current, input.amount);
  const posted = await post(
    current,
    {
      type: 'debit',
      source: 'order_payment',
      amount: -input.amount,
      allocations,
      orderId: input.orderId,
      checkoutId: input.checkoutId ?? null,
      idempotencyKey: key,
      now,
    },
    context,
  );
  await emitMovement(context, posted.account, posted.tx);
  return posted.tx;
}

// ---------------------------------------------------------------------------------------------
// Reversal on cancellation (§8.15 `reverse_debit`, AC-F13-34)

/**
 * Gives back every store credit debit of an order that was not reversed yet: each consumed lot
 * that has not expired gets its amount back (`lot_remaining_amount`), the rest opens a new lot
 * on the reversal with the refund expiry. One `reversal` per debit (`reverses_transaction_id`,
 * key `order:<id>:cancel:<debit>`), `store_credit.credited` with source `order_cancellation`.
 * Accounts are locked in id order. A closed account (erased customer, BR-F13-47) is skipped: its
 * balance was forfeited. Returns the number of reversals written.
 */
export async function reverseOrderStoreCredit(
  orderId: string,
  context: EventContext = systemContext(),
  now: Date = new Date(),
): Promise<number> {
  const debits = await db
    .select()
    .from(schema.storeCreditTransaction)
    .where(
      and(
        eq(schema.storeCreditTransaction.order_id, orderId),
        eq(schema.storeCreditTransaction.type, 'debit'),
      ),
    )
    .orderBy(schema.storeCreditTransaction.account_id, schema.storeCreditTransaction.id);
  if (debits.length === 0) return 0;
  const settings = await loadSettings(await scopedEnvironmentId());
  let written = 0;
  const accounts = new Map<string, AccountRow>();
  for (const debit of debits) {
    let account = accounts.get(debit.account_id) ?? (await lockAccount(debit.account_id));
    if (!account || account.status === 'closed') continue;
    const key = `order:${orderId}:cancel:${debit.id}`;
    if (await findByKey(account.id, key)) continue;
    const prior = await db.execute<{ total: string | null }>(sql`
      select coalesce(sum(amount), 0)::text as total from store_credit_transaction
      where reverses_transaction_id = ${debit.id}`);
    const already = amountOf(prior.rows[0]?.total);
    const total = -amountOf(debit.amount) - already;
    if (total <= 0n) continue;
    // Restore the consumed lots that are still valid (only a first reversal knows what each took).
    const restored: Allocation[] = [];
    let restoredTotal = 0n;
    if (already === 0n) {
      for (const allocation of debit.lot_allocations ?? []) {
        const [lot] = await db
          .select()
          .from(schema.storeCreditTransaction)
          .where(eq(schema.storeCreditTransaction.id, allocation.credit_transaction_id))
          .limit(1)
          .for('update');
        if (!lot || (lot.lot_expires_at !== null && lot.lot_expires_at <= now)) continue;
        const back = amountOf(allocation.amount);
        await db
          .update(schema.storeCreditTransaction)
          .set({ lot_remaining_amount: numeric(amountOf(lot.lot_remaining_amount) + back) })
          .where(eq(schema.storeCreditTransaction.id, lot.id));
        restored.push({ credit_transaction_id: lot.id, amount: numeric(back) });
        restoredTotal += back;
      }
    }
    const fresh = total - restoredTotal;
    const posted = await post(
      account,
      {
        type: 'reversal',
        source: 'order_cancellation',
        amount: total,
        allocations: restored,
        ...(fresh > 0n
          ? {
              lot: {
                remaining: fresh,
                expiresAt: defaultExpiry(settings, 'refund_of_spend', now),
              },
            }
          : {}),
        reversesTransactionId: debit.id,
        orderId,
        idempotencyKey: key,
        now,
      },
      context,
    );
    account = posted.account;
    accounts.set(account.id, account);
    written += 1;
    await emitMovement(context, account, posted.tx);
  }
  return written;
}

// ---------------------------------------------------------------------------------------------
// Adjustments (§9.5 `store_credit.adjust`)

/**
 * A signed staff adjustment of a locked account: a positive amount opens a lot without expiry, a
 * negative one consumes lots (STORE_CREDIT_NEGATIVE_BALANCE when it exceeds the balance). Emits
 * `store_credit.adjusted`. A closed account refuses (STATE_TRANSITION).
 */
export async function adjustStoreCredit(
  account: AccountRow,
  input: {
    amount: bigint;
    reasonCode: string;
    note?: string | null;
    customerVisibleNote?: string | null;
    now: Date;
  },
  context: EventContext,
): Promise<{ account: AccountRow; transaction: TransactionRow }> {
  if (input.amount === 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
  if (account.status === 'closed') {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { reason: 'account_closed', status: account.status },
    });
  }
  let current = account;
  let allocations: Allocation[] | undefined;
  if (input.amount < 0n) {
    current = (await expireDueLots(account, input.now, context)).account;
    if (-input.amount > amountOf(current.balance_amount)) {
      throw discountError('STORE_CREDIT_NEGATIVE_BALANCE', 'amount', {
        balance: current.balance_amount,
      });
    }
    allocations = await consume(current, -input.amount);
  }
  const posted = await post(
    current,
    {
      type: 'adjustment',
      source: 'manual_adjustment',
      amount: input.amount,
      ...(input.amount > 0n ? { lot: { remaining: input.amount, expiresAt: null } } : {}),
      ...(allocations ? { allocations } : {}),
      reasonCode: input.reasonCode,
      note: input.note ?? null,
      customerVisibleNote: input.customerVisibleNote ?? null,
      now: input.now,
    },
    context,
  );
  await emitMovement(context, posted.account, posted.tx);
  return { account: posted.account, transaction: posted.tx };
}

// ---------------------------------------------------------------------------------------------
// Tender (§8.11.3 store credit part, BR-F13-43)

export type StoreCreditTender = {
  /** Raw account id; null when the shopper has none in the currency. */
  account_id: string | null;
  /** What store credit pays (4-decimal units). */
  amount: bigint;
  amount_due: bigint;
  /** Why store credit pays nothing although requested. */
  inactive_reason: 'disabled' | 'not_signed_in' | 'frozen' | 'closed' | 'no_balance' | null;
};

/**
 * F15 step 8 after the gift cards: min(available, due, requested). Available excludes lots that
 * expired but were not swept yet. No hold: the debit happens at order creation.
 */
export async function applyStoreCreditTender(input: {
  customerId: string | null;
  currency: string;
  /** Amount still due after gift cards. */
  due: bigint;
  /** `store_credit_requested_amount`; null = as much as possible. */
  requested: bigint | null;
  now: Date;
}): Promise<StoreCreditTender> {
  const none = (reason: StoreCreditTender['inactive_reason'], accountId: string | null = null) => ({
    account_id: accountId,
    amount: 0n,
    amount_due: input.due,
    inactive_reason: reason,
  });
  if (input.customerId === null) return none('not_signed_in');
  const settings = await loadSettings(await scopedEnvironmentId());
  if (!settings.store_credit_enabled) return none('disabled');
  const account = await accountOf(input.customerId, input.currency, { lock: false });
  if (!account) return none('no_balance');
  if (account.status !== 'active') return none(account.status, account.id);
  const rows = await db.execute<{ total: string | null }>(sql`
    select coalesce(sum(lot_remaining_amount), 0)::text as total from store_credit_transaction
    where account_id = ${account.id} and lot_remaining_amount > 0
      and (lot_expires_at is null or lot_expires_at > ${input.now})`);
  const available = amountOf(rows.rows[0]?.total);
  let amount = available < input.due ? available : input.due;
  if (input.requested !== null && input.requested < amount) amount = input.requested;
  if (amount <= 0n) return none(available <= 0n ? 'no_balance' : null, account.id);
  return {
    account_id: account.id,
    amount,
    amount_due: input.due - amount,
    inactive_reason: null,
  };
}

// ---------------------------------------------------------------------------------------------
// Lot expiry job (§8.15 `expire_lots`)

/** The API processes this job; the worker schedules it hourly (apps/worker/src/jobs). */
export const DISCOUNTS_STORE_CREDIT_JOB = 'discounts.store_credit';

/** Expires the due lots of every environment, each account in its own lock. */
export function storeCreditExpiry(now: () => Date = () => new Date()) {
  return {
    async tick(): Promise<number> {
      const at = now();
      const due = await runCrossEnv('store_credit_expiry_scan', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct t.environment_id, e.organization_id from store_credit_transaction t
          join environment e on e.id = t.environment_id
          where t.lot_remaining_amount > 0 and t.lot_expires_at <= ${at}`);
        return rows.rows;
      });
      let expired = 0;
      for (const item of due) {
        expired += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const accounts = await db.execute<{ account_id: string }>(sql`
              select distinct account_id from store_credit_transaction
              where lot_remaining_amount > 0 and lot_expires_at <= ${at} order by account_id`);
            let count = 0;
            for (const { account_id } of accounts.rows) {
              const account = await lockAccount(account_id);
              if (!account) continue;
              count += (await expireDueLots(account, at)).expired;
            }
            return count;
          },
        );
      }
      return expired;
    },
  };
}
