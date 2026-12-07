import {
  ApiError,
  paymentError,
  resolveList,
  type ListSpec,
  type paymentTransactionGet,
  type paymentTransactionList,
  type transactionCreate,
  type transactionEventReport,
  type transactionEventsList,
  type transactionUpdate,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { LedgerAction } from './ledger.js';
import {
  currencyDecimals,
  exponentOf,
  formatAmount,
  parseAmount,
  toMinor,
  toNumeric,
} from './money.js';
import type { PaymentsDependencies, PaymentTarget } from './ports.js';
import { findGateway, idList, pgCode, txnId, uuidOf, type GatewayRow } from './support.js';
import {
  type PaymentLedger,
  presentEvent,
  presentTransaction,
  presentTransactions,
  type NewEvent,
  type TransactionRow,
} from './transactions.js';

// F16 §9.4 (reads) and §9.5 app-facing transaction operations (slice F16.2).

type ReportInput = Parameters<OperationHandler<typeof transactionEventReport>>[0];
type CreateInput = Parameters<OperationHandler<typeof transactionCreate>>[0];
type ReportedEvent = NonNullable<CreateInput['events']>[number];

const LIST_SPEC: ListSpec = {
  filters: {
    order_id: ['eq', 'in'],
    checkout_id: ['eq', 'in'],
    customer_id: ['eq'],
    gateway_id: ['eq', 'in'],
    method_type: ['eq', 'in'],
    state: ['eq', 'in'],
    currency: ['eq'],
    is_test: ['eq'],
    attention_required: ['eq'],
  },
  sortable: ['created_at', 'requested_amount'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  requested_amount: sql`requested_amount`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'txn' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  order_id: { expr: sql`order_id`, type: 'uuid', prefix: 'ord' },
  checkout_id: { expr: sql`checkout_id`, type: 'uuid', prefix: 'chk' },
  customer_id: { expr: sql`customer_id`, type: 'uuid', prefix: 'cus' },
  gateway_id: { expr: sql`gateway_config_id`, type: 'uuid', prefix: 'pgc' },
  method_type: { expr: sql`method_type`, type: 'text' },
  state: { expr: sql`state`, type: 'text' },
  currency: { expr: sql`currency`, type: 'text' },
  is_test: { expr: sql`is_test`, type: 'boolean' },
  attention_required: { expr: sql`attention_required`, type: 'boolean' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/**
 * §9.5: an app may act only on its own gateways' transactions. Other callers (staff, keys) need
 * `payments:write`, which the operation already checked. App tokens arrive with F04 apps.
 */
export function assertGatewayAccess(
  context: Pick<OperationContext, 'principal'>,
  gateway: Pick<GatewayRow, 'app_id'>,
): void {
  const actor = context.principal.actor;
  if (actor.type === 'app' && gateway.app_id !== actor.id) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'not_gateway_owner' } });
  }
}

/** Only app gateways take app reports; connectors use webhooks, manual gateways staff actions. */
function assertAppGateway(gateway: GatewayRow, field: string): void {
  if (gateway.kind !== 'app') throw invalid(field, 'app_gateways_only');
}

export function transactionHandlers(deps: PaymentsDependencies, ledger: PaymentLedger) {
  async function findTransaction(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<TransactionRow> {
    const id = uuidOf('txn', ref);
    const row = id === undefined ? undefined : await ledger.load(id, options.lock);
    if (!row || row.environment_id !== environmentId) throw notFound(options.field ?? 'id');
    return row;
  }

  /** Reported events as ledger inputs: amounts in units, checked against minor units (BR-F16-10). */
  async function toNewEvents(
    reported: readonly ReportedEvent[],
    currency: string,
    gateway: GatewayRow,
    context: OperationContext,
    transactionId: string | null,
    field: string,
  ): Promise<NewEvent[]> {
    const exponent = exponentOf(currency, await currencyDecimals(currency), gateway.capabilities);
    const out: NewEvent[] = [];
    for (const [index, event] of reported.entries()) {
      const at = reported.length === 1 && field === '' ? '' : `${field}[${String(index)}].`;
      if (event.type !== 'info' && event.amount === undefined) {
        throw new ApiError({ code: 'REQUIRED', field: `${at}amount` });
      }
      const amount = event.amount === undefined ? null : parseAmount(event.amount);
      if (amount !== null) toMinor(amount, exponent, `${at}amount`);
      let related: string | null = null;
      if (event.related_event_id !== undefined) {
        related = uuidOf('txv', event.related_event_id) ?? null;
        const exists =
          related !== null &&
          transactionId !== null &&
          (
            await db.execute(sql`select 1 from payment_transaction_event
              where id = ${related} and transaction_id = ${transactionId}`)
          ).rows.length > 0;
        if (!exists)
          throw new ApiError({ code: 'INVALID_REFERENCE', field: `${at}related_event_id` });
      }
      out.push({
        type: event.type,
        amount,
        psp_reference: event.psp_reference ?? null,
        psp_event_id: event.psp_event_id ?? null,
        related_event_id: related,
        ...(event.occurred_at === undefined ? {} : { occurred_at: new Date(event.occurred_at) }),
        source: 'app_report',
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        message: event.message ?? null,
        failure_code: event.failure_code ?? null,
        failure_detail: event.failure_detail ?? null,
        external_url: event.external_url ?? null,
        granted_refund_id: event.granted_refund_id
          ? (uuidOf('rfd', event.granted_refund_id) ?? null)
          : null,
        info_code: event.info_code ?? null,
        fee_amount: event.fee_amount === undefined ? null : parseAmount(event.fee_amount),
      });
    }
    return out;
  }

  async function targetOf(input: CreateInput): Promise<PaymentTarget> {
    if ((input.checkout_id === undefined) === (input.order_id === undefined)) {
      throw invalid('checkout_id', 'exactly_one_of', { fields: ['checkout_id', 'order_id'] });
    }
    if (input.checkout_id !== undefined) {
      const id = uuidOf('chk', input.checkout_id);
      const target = id === undefined ? null : await deps.targets.checkout(id);
      if (!target) throw notFound('checkout_id');
      return target;
    }
    const id = uuidOf('ord', input.order_id as string);
    const target = id === undefined ? null : await deps.targets.order(id);
    if (!target) throw notFound('order_id');
    if (target.isCancelled) throw paymentError('ORDER_NOT_PAYABLE', 'order_id');
    return target;
  }

  return {
    get: (async (input, context) => {
      const environment = environmentOf(context);
      return presentTransaction(await findTransaction(environment.id, input.id));
    }) satisfies OperationHandler<typeof paymentTransactionGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'payment_transaction.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)}
        and ${like ? sql`(psp_reference ilike ${like} or payment_reference ilike ${like})` : sql`true`}`;
      const found = await db.execute<{ id: string; created_at: string; requested_amount: string }>(
        sql`select id, created_at, requested_amount from payment_transaction
          where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
          order by ${orderBy(list.sort, SORT_COLUMNS)} limit ${list.first + 1}`,
      );
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from payment_transaction where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.paymentTransaction)
              .where(sql`${schema.paymentTransaction.id} in (${idList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is TransactionRow => row !== undefined);
      return {
        items: await presentTransactions(ordered, { withEvents: false }),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof paymentTransactionList>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const gateway = await findGateway(environment.id, input.gateway_id, { field: 'gateway_id' });
      assertAppGateway(gateway, 'gateway_id');
      assertGatewayAccess(context, gateway);
      const target = await targetOf(input);
      if (!gateway.supported_method_types.includes(input.method_type)) {
        throw invalid('method_type', 'method_type_not_supported');
      }
      if (
        gateway.supported_currencies.length > 0 &&
        !gateway.supported_currencies.includes(target.currency)
      ) {
        throw invalid('gateway_id', 'currency_not_supported', { currency: target.currency });
      }
      const reported = input.events ?? [];
      const events = await toNewEvents(reported, target.currency, gateway, context, null, 'events');
      const [method] = await db
        .select()
        .from(schema.channelPaymentMethod)
        .where(
          sql`${schema.channelPaymentMethod.channel_id} = ${target.channelId}
            and ${schema.channelPaymentMethod.gateway_config_id} = ${gateway.id}
            and ${schema.channelPaymentMethod.method_type} = ${input.method_type}`,
        )
        .limit(1);
      const firstAmount = events.find((event) => event.amount !== null)?.amount;
      const flow = events.some((event) => event.type.startsWith('authorization_'))
        ? 'authorization'
        : 'charge';
      const id = newId();
      const restricted = input.available_actions ? [...new Set(input.available_actions)] : null;
      let row: TransactionRow | undefined;
      try {
        [row] = await db
          .insert(schema.paymentTransaction)
          .values({
            id,
            environment_id: environment.id,
            checkout_id: target.kind === 'checkout' ? target.id : null,
            order_id: target.kind === 'order' ? target.id : null,
            channel_id: target.channelId,
            customer_id: target.customerId,
            gateway_config_id: gateway.id,
            kind: gateway.kind,
            app_id: gateway.app_id,
            channel_payment_method_id: method?.id ?? null,
            method_type: input.method_type,
            name: input.name ?? method?.display_name ?? input.method_type,
            message: input.message ?? null,
            psp_reference: input.psp_reference ?? null,
            merchant_reference: txnId(id),
            currency: target.currency,
            flow,
            is_test: gateway.mode === 'test',
            initiated_by: 'merchant',
            requested_amount: toNumeric(firstAmount ?? target.entitled),
            method_details: input.method_details ?? {},
            external_url: input.external_url ?? null,
            restricted_actions: restricted,
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
            ...(input.private_metadata === undefined
              ? {}
              : { private_metadata: input.private_metadata }),
            created_by_type: context.principal.actor.type as TransactionRow['created_by_type'],
            created_by_id: context.principal.actor.id,
            updated_by_type: context.principal.actor.type as TransactionRow['updated_by_type'],
            updated_by_id: context.principal.actor.id,
          })
          .returning();
      } catch (error) {
        if (pgCode(error) === '23505')
          throw new ApiError({ code: 'UNIQUE', field: 'psp_reference' });
        throw error;
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'transaction.create',
        action: 'create',
        resource: { type: 'payment_transaction', id: row.id, display: row.name },
        after: row,
      });
      await ledger.created(context, row);
      const appended =
        events.length > 0
          ? (await ledger.append(context, row, events)).transaction
          : await ledger.refresh(context, row, []);
      return presentTransaction(appended);
    }) satisfies OperationHandler<typeof transactionCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findTransaction(environment.id, input.id, { lock: true });
      const gateway = await ledger.gatewayOf(current);
      assertGatewayAccess(context, gateway);
      const changes: Partial<typeof schema.paymentTransaction.$inferInsert> = {};
      if (input.psp_reference !== undefined) changes.psp_reference = input.psp_reference;
      if (input.name !== undefined) changes.name = input.name.trim();
      if (input.message !== undefined) changes.message = input.message;
      if (input.method_details !== undefined) changes.method_details = input.method_details;
      if (input.external_url !== undefined) changes.external_url = input.external_url;
      if (input.metadata !== undefined) changes.metadata = input.metadata;
      if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;
      if (input.available_actions !== undefined) {
        changes.restricted_actions =
          input.available_actions === null
            ? null
            : ([...new Set(input.available_actions)] as LedgerAction[]);
      }
      if (input.expected_version !== undefined && input.expected_version !== current.version) {
        throw new ApiError({
          code: 'CONFLICT',
          details: { current_version: current.version },
        });
      }
      let updated: TransactionRow;
      try {
        updated = await ledger.refresh(context, current, [], changes);
      } catch (error) {
        if (pgCode(error) === '23505')
          throw new ApiError({ code: 'UNIQUE', field: 'psp_reference' });
        throw error;
      }
      await writeAudit(deps.audit, context, {
        operation: 'transaction.update',
        action: 'update',
        resource: { type: 'payment_transaction', id: updated.id, display: updated.name },
        before: current,
        after: updated,
      });
      return presentTransaction(updated);
    }) satisfies OperationHandler<typeof transactionUpdate>,

    eventReport: (async (input: ReportInput, context) => {
      const environment = environmentOf(context);
      let current: TransactionRow;
      if (input.transaction_id !== undefined) {
        current = await findTransaction(environment.id, input.transaction_id, {
          lock: true,
          field: 'transaction_id',
        });
      } else {
        if (input.gateway_id === undefined || input.transaction_psp_reference === undefined) {
          throw new ApiError({ code: 'REQUIRED', field: 'transaction_id' });
        }
        const gateway = await findGateway(environment.id, input.gateway_id, {
          field: 'gateway_id',
          includeDeleted: true,
        });
        const [found] = await db
          .select({ id: schema.paymentTransaction.id })
          .from(schema.paymentTransaction)
          .where(
            sql`${schema.paymentTransaction.gateway_config_id} = ${gateway.id}
              and ${schema.paymentTransaction.psp_reference} = ${input.transaction_psp_reference}`,
          )
          .limit(1);
        if (!found) throw notFound('transaction_psp_reference');
        current = (await ledger.load(found.id, true)) as TransactionRow;
      }
      const gateway = await ledger.gatewayOf(current);
      assertAppGateway(gateway, 'transaction_id');
      assertGatewayAccess(context, gateway);
      const [event] = await toNewEvents(
        [input],
        current.currency,
        gateway,
        context,
        current.id,
        '',
      );
      if (!event) throw new ApiError({ code: 'INTERNAL' });
      const { results, transaction } = await ledger.append(context, current, [event]);
      let updated = transaction;
      const result = results[0];
      if (!result) throw new ApiError({ code: 'INTERNAL' });
      if (!result.duplicate) {
        if (input.method_details !== undefined) {
          updated = await ledger.refresh(context, updated, [], {
            method_details: input.method_details,
          });
        }
        await writeAudit(deps.audit, context, {
          operation: 'transaction.event_report',
          action: 'execute',
          resource: { type: 'payment_transaction', id: updated.id, display: updated.name },
          context: { type: result.event.type, amount: result.event.amount },
        });
      }
      const decimals = await currencyDecimals(updated.currency);
      return {
        event: presentEvent(result.event, (value) =>
          value === null ? null : formatAmount(parseAmount(value), decimals),
        ),
        transaction: await presentTransaction(updated),
        already_processed: result.duplicate,
      };
    }) satisfies OperationHandler<typeof transactionEventReport>,

    eventsList: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findTransaction(environment.id, input.id);
      assertGatewayAccess(context, await ledger.gatewayOf(current));
      return { items: (await presentTransaction(current)).events };
    }) satisfies OperationHandler<typeof transactionEventsList>,
  };
}
