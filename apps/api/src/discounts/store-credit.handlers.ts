import {
  ApiError,
  assertExpectedVersion,
  customerError,
  decodePublicId,
  discountError,
  encodePublicId,
  resolveList,
  type ListSpec,
  type storeCreditAccountAdjust,
  type storeCreditAccountClose,
  type storeCreditAccountFreeze,
  type storeCreditAccountGet,
  type storeCreditAccountList,
  type storeCreditAccountUnfreeze,
  type storeCreditConvertGiftCard,
  type storeCreditCredit,
  type storeCreditLiabilityReport,
  type storeCreditTransactionList,
  type storefrontCustomerStoreCredit,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import { assertEditable, findCustomer } from '../customers/lookup.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { emitBalanceChanged, gcId, lockCard, postLedger, unusableReason } from './gift-cards.js';
import { numeric, units } from './money.js';
import type { DiscountDependencies } from './ports.js';
import { loadSettings } from './settings.js';
import {
  accountOf,
  adjustStoreCredit,
  creditStoreCredit,
  presentAccount,
  presentTransaction,
  type AccountRow,
  type TransactionRow,
} from './store-credit.js';
import { inList } from './voucher.handlers.js';

// F13 §9.5 store credit operations and §9.7 `customer.store_credit` (slice F13.14).

type Settings = schema.DiscountSettingsRow;

const ACCOUNT_LIST: ListSpec = {
  filters: {
    customer_id: ['eq', 'in'],
    currency: ['eq', 'in'],
    status: ['eq', 'neq', 'in', 'nin'],
    balance: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    next_expiry_at: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at', 'balance', 'next_expiry_at', 'last_activity_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const ACCOUNT_SORT: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  balance: sql`balance_amount`,
  next_expiry_at: sql`next_expiry_at`,
  last_activity_at: sql`last_activity_at`,
};
const ACCOUNT_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'sca' },
  customer_id: { expr: sql`customer_id`, type: 'uuid', prefix: 'cus' },
  currency: { expr: sql`currency`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  balance: { expr: sql`balance_amount`, type: 'number' },
  next_expiry_at: { expr: sql`next_expiry_at`, type: 'timestamp' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};
const TRANSACTION_LIST: ListSpec = {
  filters: {
    account_id: ['eq', 'in'],
    customer_id: ['eq', 'in'],
    type: ['eq', 'neq', 'in', 'nin'],
    source: ['eq', 'neq', 'in', 'nin'],
    order_id: ['eq', 'in'],
    occurred_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['occurred_at'],
  defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
};
const TRANSACTION_SORT: SortColumns = { id: sql`id`, occurred_at: sql`occurred_at` };
const TRANSACTION_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'sct' },
  account_id: { expr: sql`account_id`, type: 'uuid', prefix: 'sca' },
  customer_id: { expr: sql`customer_id`, type: 'uuid', prefix: 'cus' },
  type: { expr: sql`type`, type: 'text' },
  source: { expr: sql`source`, type: 'text' },
  order_id: { expr: sql`order_id`, type: 'uuid', prefix: 'ord' },
  occurred_at: { expr: sql`occurred_at`, type: 'timestamp' },
};

/** BR-F13-46: amounts above the currency threshold need store_credit:approve. */
function requireApproval(
  settings: Settings,
  currency: string,
  amount: bigint,
  context: OperationContext,
): void {
  const threshold = units(settings.store_credit_adjust_approval_threshold[currency]);
  if (threshold === null || amount <= threshold) return;
  if (context.principal.permissions.has('store_credit:approve')) return;
  throw new ApiError({
    code: 'PERMISSION_DENIED',
    details: { required: 'store_credit:approve', threshold: numeric(threshold) },
  });
}

/** A reason code must come from `store_credit_reason_codes`. */
function checkReasonCode(settings: Settings, code: string | null | undefined, field: string) {
  if (code === null || code === undefined) return;
  if (!settings.store_credit_reason_codes.some((entry) => entry.code === code)) {
    throw invalid(field, 'unknown_reason_code', {
      allowed: settings.store_credit_reason_codes.map((entry) => entry.code),
    });
  }
}

export function storeCreditHandlers(deps: DiscountDependencies) {
  const now = () => deps.now();

  /** `sca_…` or `cus_…:<currency>`. */
  async function findAccount(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<AccountRow> {
    const field = options.field ?? 'id';
    const [left, currency] = ref.split(':');
    let row: AccountRow | undefined;
    if (currency !== undefined) {
      const customerId = decodePublicId('cus', left ?? '');
      if (customerId === undefined || !/^[A-Z]{3}$/.test(currency)) throw notFound(field);
      row = await accountOf(customerId, currency, { lock: options.lock ?? false });
    } else {
      const id = decodePublicId('sca', ref);
      if (id === undefined) throw notFound(field);
      const query = db
        .select()
        .from(schema.storeCreditAccount)
        .where(eq(schema.storeCreditAccount.id, id))
        .limit(1);
      [row] = await (options.lock ? query.for('update') : query);
    }
    if (!row || row.environment_id !== environmentId) throw notFound(field);
    return row;
  }

  async function customerFor(environmentId: string, ref: string, field: string) {
    const customer = await findCustomer(environmentId, ref, { field });
    assertEditable(customer);
    return customer;
  }

  async function audit(
    context: OperationContext,
    operation: string,
    account: AccountRow,
    before: AccountRow | null,
    extra: Record<string, unknown>,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: {
        type: 'store_credit_account',
        id: account.id,
        display: `${encodePublicId('cus', account.customer_id)} ${account.currency}`,
      },
      before,
      after: account,
      context: extra,
    });
  }

  async function setStatus(
    ref: string,
    to: AccountRow['status'],
    reason: string,
    operation: string,
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    const current = await findAccount(environment.id, ref, { lock: true });
    const allowed =
      to === 'frozen'
        ? current.status === 'active'
        : to === 'active'
          ? current.status === 'frozen'
          : current.status !== 'closed';
    if (!allowed) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: current.status, to },
      });
    }
    if (to === 'closed' && (units(current.balance_amount) ?? 0n) !== 0n) {
      throw discountError('STORE_CREDIT_NONZERO_BALANCE', 'id', {
        balance: current.balance_amount,
      });
    }
    const [row] = await db
      .update(schema.storeCreditAccount)
      .set({
        status: to,
        version: sql`${schema.storeCreditAccount.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.storeCreditAccount.id, current.id))
      .returning();
    if (!row) throw notFound('id');
    await audit(context, operation, row, current, { reason });
    await emit(
      context,
      'store_credit.account_updated',
      row.id,
      { ...presentAccount(row), reason },
      {
        status: [current.status, row.status],
      },
    );
    return presentAccount(row);
  }

  async function transactionsOf(ids: readonly string[]): Promise<TransactionRow[]> {
    if (ids.length === 0) return [];
    const rows = await db
      .select()
      .from(schema.storeCreditTransaction)
      .where(sql`${schema.storeCreditTransaction.id} in (${inList(ids)})`);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.map((id) => byId.get(id)).filter((row): row is TransactionRow => row !== undefined);
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, ACCOUNT_LIST);
      const cursorQuery = { op: 'store_credit_account.list', filter: input.filter ?? null };
      const query = { ...cursorQuery, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, query) : undefined;
      const base = sql`environment_id = ${environment.id} and ${predicateToSql(list.filter, ACCOUNT_FILTERS)}`;
      const found = await db.execute<{ id: string }>(sql`
        select id, created_at, balance_amount as balance, next_expiry_at, last_activity_at
        from store_credit_account
        where ${base} and ${after ? keysetWhere(list.sort, after, ACCOUNT_SORT) : sql`true`}
        order by ${orderBy(list.sort, ACCOUNT_SORT)} limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, query, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from store_credit_account where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.storeCreditAccount)
              .where(sql`${schema.storeCreditAccount.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids
          .map((id) => byId.get(id))
          .filter((row): row is AccountRow => row !== undefined)
          .map(presentAccount),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof storeCreditAccountList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const account = await findAccount(environment.id, input.id);
      const lots = await db
        .select()
        .from(schema.storeCreditTransaction)
        .where(
          and(
            eq(schema.storeCreditTransaction.account_id, account.id),
            sql`${schema.storeCreditTransaction.lot_remaining_amount} > 0`,
          ),
        )
        .orderBy(
          sql`${schema.storeCreditTransaction.lot_expires_at} asc nulls last`,
          schema.storeCreditTransaction.occurred_at,
        );
      return {
        ...presentAccount(account),
        open_lots: lots.map((lot) => ({
          transaction_id: encodePublicId('sct', lot.id),
          type: lot.type,
          source: lot.source,
          amount: lot.amount,
          remaining: lot.lot_remaining_amount ?? '0',
          expires_at: lot.lot_expires_at ? lot.lot_expires_at.toISOString() : null,
          occurred_at: lot.occurred_at.toISOString(),
        })),
      };
    }) satisfies OperationHandler<typeof storeCreditAccountGet>,

    transactions: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, TRANSACTION_LIST);
      const query = {
        op: 'store_credit_transaction.list',
        filter: input.filter ?? null,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, query) : undefined;
      const base = sql`environment_id = ${environment.id} and ${predicateToSql(list.filter, TRANSACTION_FILTERS)}`;
      const found = await db.execute<{ id: string }>(sql`
        select id, occurred_at from store_credit_transaction
        where ${base} and ${after ? keysetWhere(list.sort, after, TRANSACTION_SORT) : sql`true`}
        order by ${orderBy(list.sort, TRANSACTION_SORT)} limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, query, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from store_credit_transaction where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: (await transactionsOf(page.items.map((item) => item.id))).map(presentTransaction),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof storeCreditTransactionList>,

    credit: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = await loadSettings(environment.id);
      const customer = await customerFor(environment.id, input.customer_id, 'customer_id');
      const currencies = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from channel where currency_code = ${input.currency}`,
      );
      if ((currencies.rows[0]?.n ?? 0) === 0) throw invalid('currency', 'no_channel_with_currency');
      const amount = units(input.amount) ?? 0n;
      if (amount <= 0n) throw invalid('amount', 'must_be_positive');
      if (input.source === 'goodwill' && !input.reason_code) {
        throw invalid('reason_code', 'required');
      }
      checkReasonCode(settings, input.reason_code, 'reason_code');
      requireApproval(settings, input.currency, amount, context);
      const at = now();
      const expiresAt =
        input.expires_at === undefined
          ? undefined
          : input.expires_at === null
            ? null
            : new Date(input.expires_at);
      if (expiresAt && expiresAt <= at) throw invalid('expires_at', 'in_the_past');
      const result = await creditStoreCredit(
        {
          customerId: customer.id,
          currency: input.currency,
          amount,
          source: input.source,
          reasonCode: input.reason_code ?? null,
          note: input.note ?? null,
          customerVisibleNote: input.customer_visible_note ?? null,
          ...(expiresAt === undefined ? {} : { expiresAt }),
          idempotencyKey: input.idempotency_key ?? null,
          notifyCustomer: input.notify_customer,
          now: at,
        },
        context,
      );
      if (!result.replayed) {
        await audit(context, 'store_credit.credit', result.account, null, {
          amount: numeric(amount),
          source: input.source,
          reason_code: input.reason_code ?? null,
        });
      }
      return presentTransaction(result.transaction);
    }) satisfies OperationHandler<typeof storeCreditCredit>,

    adjust: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = await loadSettings(environment.id);
      const current = await findAccount(environment.id, input.id, { lock: true });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      const amount = units(input.amount) ?? 0n;
      if (amount === 0n) throw invalid('amount', 'no_change');
      checkReasonCode(settings, input.reason_code, 'reason_code');
      requireApproval(settings, current.currency, amount < 0n ? -amount : amount, context);
      const result = await adjustStoreCredit(
        current,
        {
          amount,
          reasonCode: input.reason_code,
          note: input.note ?? null,
          customerVisibleNote: input.customer_visible_note ?? null,
          now: now(),
        },
        context,
      );
      await audit(context, 'store_credit.adjust', result.account, current, {
        amount: numeric(amount),
        reason_code: input.reason_code,
      });
      return presentTransaction(result.transaction);
    }) satisfies OperationHandler<typeof storeCreditAccountAdjust>,

    freeze: (async (input, context) =>
      setStatus(
        input.id,
        'frozen',
        input.reason,
        'store_credit.freeze',
        context,
      )) satisfies OperationHandler<typeof storeCreditAccountFreeze>,
    unfreeze: (async (input, context) =>
      setStatus(
        input.id,
        'active',
        input.reason,
        'store_credit.unfreeze',
        context,
      )) satisfies OperationHandler<typeof storeCreditAccountUnfreeze>,
    close: (async (input, context) =>
      setStatus(
        input.id,
        'closed',
        input.reason,
        'store_credit.close',
        context,
      )) satisfies OperationHandler<typeof storeCreditAccountClose>,

    convertGiftCard: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await customerFor(environment.id, input.customer_id, 'customer_id');
      const cardId = decodePublicId('gc', input.gift_card_id);
      if (cardId === undefined) throw notFound('gift_card_id');
      const card = await lockCard(cardId);
      if (!card || card.environment_id !== environment.id) throw notFound('gift_card_id');
      const at = now();
      const reason = unusableReason(card, { now: at });
      if (reason !== null) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'gift_card_id',
          details: { reason, status: card.status },
        });
      }
      const balance = units(card.current_balance_amount) ?? 0n;
      const posted = await postLedger(
        card,
        {
          type: 'balance_adjusted',
          delta: -balance,
          reason: 'converted_to_store_credit',
          data: { customer_id: encodePublicId('cus', customer.id) },
        },
        context,
        {
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        },
      );
      await emitBalanceChanged(context, posted.card, posted.event);
      const result = await creditStoreCredit(
        {
          customerId: customer.id,
          currency: card.currency,
          amount: balance,
          source: 'gift_card_conversion',
          giftCardId: card.id,
          idempotencyKey: `gift_card:${card.id}:convert:${posted.event.id}`,
          now: at,
        },
        context,
      );
      await audit(context, 'store_credit.convert_gift_card', result.account, null, {
        gift_card_id: gcId(card.id),
        amount: numeric(balance),
      });
      return {
        transaction: presentTransaction(result.transaction),
        gift_card: { id: gcId(card.id), current_balance: posted.card.current_balance_amount },
      };
    }) satisfies OperationHandler<typeof storeCreditConvertGiftCard>,

    liability: (async (input, context) => {
      const environment = environmentOf(context);
      const asOf = input.as_of ? new Date(input.as_of) : now();
      const currency = input.currency ? sql`and currency = ${input.currency}` : sql``;
      const rows = await db.execute<{
        currency: string;
        accounts_count: number;
        credited: string;
        spent: string;
        expired: string;
        outstanding: string;
      }>(sql`
        with t as (
          select account_id, currency, type, amount from store_credit_transaction
          where environment_id = ${environment.id} and occurred_at <= ${asOf} ${currency}
        ), a as (
          select account_id, currency, sum(amount) as balance from t group by account_id, currency
        )
        select t.currency::text as currency,
          (select count(*)::int from a where a.currency = t.currency and a.balance > 0) as accounts_count,
          coalesce(sum(amount) filter (where amount > 0), 0)::text as credited,
          coalesce(-sum(amount) filter (where amount < 0 and type <> 'expiry'), 0)::text as spent,
          coalesce(-sum(amount) filter (where type = 'expiry'), 0)::text as expired,
          coalesce(sum(amount), 0)::text as outstanding
        from t group by t.currency order by t.currency`);
      const fmt = (value: string) => numeric(units(value) ?? 0n);
      return {
        as_of: asOf.toISOString(),
        rows: rows.rows.map((row) => ({
          currency: row.currency,
          accounts_count: row.accounts_count,
          credited: fmt(row.credited),
          spent: fmt(row.spent),
          expired: fmt(row.expired),
          outstanding: fmt(row.outstanding),
        })),
      };
    }) satisfies OperationHandler<typeof storeCreditLiabilityReport>,

    mine: (async (_input, context) => {
      const shopper = context.customer;
      if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
      const accounts = await db
        .select()
        .from(schema.storeCreditAccount)
        .where(
          and(
            eq(schema.storeCreditAccount.customer_id, shopper.customerId),
            sql`${schema.storeCreditAccount.status} <> 'closed'`,
          ),
        )
        .orderBy(schema.storeCreditAccount.currency);
      const nextAmounts = new Map<string, string>();
      for (const account of accounts) {
        if (account.next_expiry_at === null) continue;
        const rows = await db.execute<{ total: string | null }>(sql`
          select coalesce(sum(lot_remaining_amount), 0)::text as total from store_credit_transaction
          where account_id = ${account.id} and lot_remaining_amount > 0
            and lot_expires_at = ${account.next_expiry_at}`);
        nextAmounts.set(account.id, numeric(units(rows.rows[0]?.total) ?? 0n));
      }
      const transactions = await db
        .select()
        .from(schema.storeCreditTransaction)
        .where(eq(schema.storeCreditTransaction.customer_id, shopper.customerId))
        .orderBy(sql`${schema.storeCreditTransaction.occurred_at} desc`)
        .limit(50);
      return {
        accounts: accounts.map((account) => ({
          currency: account.currency,
          balance: account.balance_amount,
          status: account.status === 'frozen' ? ('frozen' as const) : ('active' as const),
          next_expiry:
            account.next_expiry_at === null
              ? null
              : {
                  amount: nextAmounts.get(account.id) ?? '0.0000',
                  at: account.next_expiry_at.toISOString(),
                },
        })),
        transactions: transactions.map((row) => ({
          id: encodePublicId('sct', row.id),
          currency: row.currency,
          type: row.type,
          source: row.source,
          amount: row.amount,
          balance_after: row.balance_after_amount,
          expires_at: row.lot_expires_at ? row.lot_expires_at.toISOString() : null,
          note: row.customer_visible_note,
          order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
          occurred_at: row.occurred_at.toISOString(),
        })),
      };
    }) satisfies OperationHandler<typeof storefrontCustomerStoreCredit>,
  };
}
