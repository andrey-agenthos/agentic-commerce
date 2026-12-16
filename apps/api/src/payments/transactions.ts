import {
  ApiError,
  encodePublicId,
  type PaymentTransaction,
  type TransactionEvent,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import {
  computeStatuses,
  deriveActions,
  recompute,
  type LedgerAction,
  type LedgerAmounts,
  type LedgerEvent,
  type PaymentStatuses,
} from './ledger.js';
import { currencyDecimals, formatAmount, parseAmount, toNumeric } from './money.js';
import { offlineContextOf, offlineDisplay } from './offline.js';
import type { PaymentsDependencies, PaymentTarget } from './ports.js';
import {
  appId,
  chkId,
  chnId,
  cpyId,
  cusId,
  emitPayment,
  idList,
  iso,
  ordId,
  pgcId,
  txnId,
  txvId,
  type GatewayRow,
} from './support.js';

// F16 §8.2–§8.5 the transaction ledger as a service (slice F16.2): appends events, recomputes the
// derived amounts, state and actions, emits `payment.transaction.*`, and tells F15/F18 the new
// payment statuses. Also the internal contracts of §9.7 (summaries, reassign).

export type TransactionRow = schema.PaymentTransactionRow;
export type TransactionEventRow = schema.PaymentTransactionEventRow;
type EventInsert = typeof schema.paymentTransactionEvent.$inferInsert;

/** An event to append; `amount` in 4-decimal units. */
export type NewEvent = Omit<
  EventInsert,
  'id' | 'environment_id' | 'transaction_id' | 'currency' | 'amount' | 'fee_amount' | 'occurred_at'
> & {
  amount: bigint | null;
  fee_amount?: bigint | null;
  occurred_at?: Date;
};

/** The domain event of each ledger event type (§10.1); types not listed only update. */
const EVENT_SUFFIX: Partial<Record<string, string>> = {
  authorization_action_required: 'action_required',
  charge_action_required: 'action_required',
  authorization_success: 'authorized',
  charge_success: 'charged',
  authorization_failure: 'failed',
  charge_failure: 'failed',
  refund_success: 'refunded',
  refund_failure: 'refund_failed',
  cancel_success: 'canceled',
  charge_back: 'chargeback',
  charge_back_reversal: 'chargeback',
  charge_request: 'charge_requested',
  refund_request: 'refund_requested',
  cancel_request: 'cancel_requested',
};

/** Authorization validity when neither the gateway nor its capabilities say (§8.2). */
const DEFAULT_AUTHORIZATION_HOURS = 168;

const AMOUNT_COLUMNS = [
  'authorized_amount',
  'authorize_pending_amount',
  'charged_amount',
  'charge_pending_amount',
  'refunded_amount',
  'refund_pending_amount',
  'canceled_amount',
  'cancel_pending_amount',
  'chargeback_amount',
  'captured_total_amount',
] as const;

const toLedgerEvent = (row: TransactionEventRow): LedgerEvent => ({
  id: row.id,
  type: row.type,
  amount: row.amount === null ? null : parseAmount(row.amount),
  psp_reference: row.psp_reference,
  related_event_id: row.related_event_id,
  occurred_at: new Date(row.occurred_at),
  created_at: new Date(row.created_at),
});

/** The stored amounts of a transaction in ledger form. */
export function amountsOf(row: TransactionRow): LedgerAmounts {
  return {
    authorized: parseAmount(row.authorized_amount),
    authorizePending: parseAmount(row.authorize_pending_amount),
    charged: parseAmount(row.charged_amount),
    chargePending: parseAmount(row.charge_pending_amount),
    refunded: parseAmount(row.refunded_amount),
    refundPending: parseAmount(row.refund_pending_amount),
    canceled: parseAmount(row.canceled_amount),
    cancelPending: parseAmount(row.cancel_pending_amount),
    chargeback: parseAmount(row.chargeback_amount),
    capturedTotal: parseAmount(row.captured_total_amount),
  };
}

/** Formats with the currency's decimals; cached per call. */
function formatter() {
  const decimals = new Map<string, number>();
  return {
    async load(currencies: Iterable<string>) {
      for (const code of currencies) {
        if (!decimals.has(code)) decimals.set(code, await currencyDecimals(code));
      }
    },
    format(value: string | null, currency: string): string | null {
      if (value === null) return null;
      return formatAmount(parseAmount(value), decimals.get(currency) ?? 2);
    },
  };
}

export function presentEvent(
  row: TransactionEventRow,
  format: (value: string | null, currency: string) => string | null,
): TransactionEvent {
  return {
    id: txvId(row.id),
    type: row.type,
    amount: format(row.amount, row.currency),
    currency: row.currency,
    psp_reference: row.psp_reference,
    psp_event_id: row.psp_event_id,
    related_event_id: row.related_event_id ? txvId(row.related_event_id) : null,
    occurred_at: iso(row.occurred_at) as string,
    created_at: iso(row.created_at) as string,
    source: row.source,
    actor: { type: row.created_by_type, id: row.created_by_id },
    message: row.message,
    failure_code: row.failure_code,
    failure_detail: row.failure_detail,
    action: row.action,
    external_url: row.external_url,
    granted_refund_id: row.granted_refund_id ? encodePublicId('rfd', row.granted_refund_id) : null,
    info_code: row.info_code,
    is_amount_anomaly: row.is_amount_anomaly,
  };
}

/** Events of transactions in arrival order. */
async function eventsOf(transactionIds: readonly string[]): Promise<TransactionEventRow[]> {
  if (transactionIds.length === 0) return [];
  return db
    .select()
    .from(schema.paymentTransactionEvent)
    .where(sql`${schema.paymentTransactionEvent.transaction_id} in (${idList(transactionIds)})`)
    .orderBy(schema.paymentTransactionEvent.created_at, schema.paymentTransactionEvent.id);
}

/** §9.1 admin shapes; events only when asked. */
export async function presentTransactions(
  rows: readonly TransactionRow[],
  options: { withEvents: boolean },
): Promise<PaymentTransaction[]> {
  if (rows.length === 0) return [];
  const fmt = formatter();
  await fmt.load(new Set(rows.map((row) => row.currency)));
  const gatewayIds = [...new Set(rows.map((row) => row.gateway_config_id))];
  const methodIds = [
    ...new Set(
      rows.map((row) => row.channel_payment_method_id).filter((id): id is string => id !== null),
    ),
  ];
  // One query at a time: the scoped transaction has a single connection.
  const gateways = await db
    .select()
    .from(schema.paymentGatewayConfig)
    .where(sql`${schema.paymentGatewayConfig.id} in (${idList(gatewayIds)})`);
  const methods =
    methodIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.channelPaymentMethod)
          .where(sql`${schema.channelPaymentMethod.id} in (${idList(methodIds)})`);
  const events = options.withEvents ? await eventsOf(rows.map((row) => row.id)) : [];
  const gatewayOf = new Map(gateways.map((row) => [row.id, row]));
  const methodOf = new Map(methods.map((row) => [row.id, row]));
  const eventsByTxn = new Map<string, TransactionEventRow[]>();
  for (const event of events) {
    const list = eventsByTxn.get(event.transaction_id) ?? [];
    list.push(event);
    eventsByTxn.set(event.transaction_id, list);
  }
  const format = (value: string | null, currency: string) => fmt.format(value, currency);
  return rows.map((row) => {
    const gateway = gatewayOf.get(row.gateway_config_id);
    if (!gateway) throw new ApiError({ code: 'INTERNAL' });
    const method = row.channel_payment_method_id
      ? methodOf.get(row.channel_payment_method_id)
      : undefined;
    const money = (value: string) => format(value, row.currency) as string;
    return {
      id: txnId(row.id),
      checkout_id: row.checkout_id ? chkId(row.checkout_id) : null,
      order_id: row.order_id ? ordId(row.order_id) : null,
      channel_id: chnId(row.channel_id),
      customer_id: row.customer_id ? cusId(row.customer_id) : null,
      gateway: {
        id: pgcId(gateway.id),
        name: gateway.name,
        kind: gateway.kind,
        provider_key: gateway.provider_key,
        mode: gateway.mode,
      },
      payment_method: method
        ? {
            id: cpyId(method.id),
            method_type: method.method_type,
            display_name: method.display_name,
          }
        : null,
      app_id: row.app_id ? appId(row.app_id) : null,
      method_type: row.method_type,
      name: row.name,
      message: row.message,
      psp_reference: row.psp_reference,
      merchant_reference: row.merchant_reference,
      payment_reference: row.payment_reference,
      payment_due_at: iso(row.payment_due_at),
      currency: row.currency,
      flow: row.flow,
      is_test: row.is_test,
      initiated_by: row.initiated_by,
      amounts: {
        requested: money(row.requested_amount),
        authorized: money(row.authorized_amount),
        authorize_pending: money(row.authorize_pending_amount),
        charged: money(row.charged_amount),
        charge_pending: money(row.charge_pending_amount),
        refunded: money(row.refunded_amount),
        refund_pending: money(row.refund_pending_amount),
        canceled: money(row.canceled_amount),
        cancel_pending: money(row.cancel_pending_amount),
        chargeback: money(row.chargeback_amount),
        captured_total: money(row.captured_total_amount),
        psp_fee: format(row.psp_fee_amount, row.currency),
      },
      state: row.state,
      available_actions: row.available_actions,
      method_details: row.method_details,
      risk:
        row.risk_score === null && row.risk_level === null
          ? null
          : { score: row.risk_score, level: row.risk_level, provider: row.risk_provider },
      authorization_expires_at: iso(row.authorization_expires_at),
      external_url: row.external_url,
      attention_required: row.attention_required,
      events: (eventsByTxn.get(row.id) ?? []).map((event) => presentEvent(event, format)),
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: iso(row.created_at) as string,
      updated_at: iso(row.updated_at) as string,
    };
  });
}

export async function presentTransaction(
  row: TransactionRow,
  withEvents = true,
): Promise<PaymentTransaction> {
  const [presented] = await presentTransactions([row], { withEvents });
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  return presented;
}

/** The ledger service; one per module, stateless. */
export class PaymentLedger {
  constructor(private readonly deps: PaymentsDependencies) {}

  async load(id: string, lock = false): Promise<TransactionRow | undefined> {
    const query = db
      .select()
      .from(schema.paymentTransaction)
      .where(eq(schema.paymentTransaction.id, id))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    return row;
  }

  async gatewayOf(row: TransactionRow): Promise<GatewayRow> {
    const [gateway] = await db
      .select()
      .from(schema.paymentGatewayConfig)
      .where(eq(schema.paymentGatewayConfig.id, row.gateway_config_id))
      .limit(1);
    if (!gateway) throw new ApiError({ code: 'INTERNAL' });
    return gateway;
  }

  events(transactionId: string): Promise<TransactionEventRow[]> {
    return eventsOf([transactionId]);
  }

  /** The existing event a duplicate report collides with (§5.6 unique indexes, BR-F16-22). */
  private async duplicateOf(
    transaction: TransactionRow,
    event: NewEvent,
  ): Promise<TransactionEventRow | undefined> {
    const table = schema.paymentTransactionEvent;
    if (event.psp_event_id) {
      const [row] = await db
        .select()
        .from(table)
        .where(
          sql`${table.transaction_id} = ${transaction.id} and ${table.psp_event_id} = ${event.psp_event_id}`,
        )
        .limit(1);
      if (row) return row;
    }
    if (event.psp_reference && event.amount !== null) {
      const [row] = await db
        .select()
        .from(table)
        .where(
          sql`${table.transaction_id} = ${transaction.id} and ${table.type} = ${event.type}
            and ${table.psp_reference} = ${event.psp_reference} and ${table.amount} = ${toNumeric(event.amount)}
            and ${table.source} in ('app_report','psp_webhook','poll','psp_response')`,
        )
        .limit(1);
      if (row) return row;
    }
    return undefined;
  }

  /**
   * Appends events to a locked transaction, skipping duplicates, then recomputes, emits and
   * notifies once. Returns each input's stored event and whether it was a duplicate.
   */
  async append(
    context: EventContext,
    transaction: TransactionRow,
    inputs: readonly NewEvent[],
    changes: Partial<typeof schema.paymentTransaction.$inferInsert> = {},
  ): Promise<{
    results: { event: TransactionEventRow; duplicate: boolean }[];
    transaction: TransactionRow;
  }> {
    const results: { event: TransactionEventRow; duplicate: boolean }[] = [];
    const inserted: TransactionEventRow[] = [];
    for (const input of inputs) {
      const [row] = await db
        .insert(schema.paymentTransactionEvent)
        .values({
          ...input,
          environment_id: transaction.environment_id,
          transaction_id: transaction.id,
          currency: transaction.currency,
          amount: input.amount === null ? null : toNumeric(input.amount),
          fee_amount:
            input.fee_amount === undefined || input.fee_amount === null
              ? null
              : toNumeric(input.fee_amount),
          occurred_at: input.occurred_at ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (row) {
        inserted.push(row);
        results.push({ event: row, duplicate: false });
        continue;
      }
      const existing = await this.duplicateOf(transaction, input);
      if (!existing) throw new ApiError({ code: 'CONFLICT' });
      results.push({ event: existing, duplicate: true });
    }
    const updated =
      inserted.length === 0 && Object.keys(changes).length === 0
        ? transaction
        : await this.refresh(context, transaction, inserted, changes);
    return { results, transaction: updated };
  }

  /**
   * §8.2 recompute over all events of a transaction, persisted with its state and actions (§8.3,
   * §8.4), then `payment.transaction.*` for the triggering events and the status notification.
   */
  async refresh(
    context: EventContext,
    before: TransactionRow,
    triggering: readonly TransactionEventRow[],
    changes: Partial<typeof schema.paymentTransaction.$inferInsert> = {},
  ): Promise<TransactionRow> {
    const gateway = await this.gatewayOf(before);
    const events = (await this.events(before.id)).map(toLedgerEvent);
    const result = recompute(events, {
      captureExceedingAuthorization:
        gateway.capabilities['capture_exceeding_authorization'] === true,
    });
    const restricted =
      changes.restricted_actions === undefined
        ? before.restricted_actions
        : (changes.restricted_actions ?? null);
    const actions = deriveActions(result, gateway, restricted);
    const validity =
      gateway.authorization_validity_hours ??
      (typeof gateway.capabilities['authorization_validity_hours'] === 'number'
        ? gateway.capabilities['authorization_validity_hours']
        : DEFAULT_AUTHORIZATION_HOURS);
    const expiresAt =
      result.authorized > 0n && result.firstAuthorizedAt
        ? new Date(result.firstAuthorizedAt.getTime() + validity * 3_600_000)
        : null;
    const anomaly = result.anomalies.length > 0;
    const [updated] = await db
      .update(schema.paymentTransaction)
      .set({
        ...changes,
        authorized_amount: toNumeric(result.authorized),
        authorize_pending_amount: toNumeric(result.authorizePending),
        charged_amount: toNumeric(result.charged),
        charge_pending_amount: toNumeric(result.chargePending),
        refunded_amount: toNumeric(result.refunded),
        refund_pending_amount: toNumeric(result.refundPending),
        canceled_amount: toNumeric(result.canceled),
        cancel_pending_amount: toNumeric(result.cancelPending),
        chargeback_amount: toNumeric(result.chargeback),
        captured_total_amount: toNumeric(result.capturedTotal),
        state: result.state,
        available_actions: actions,
        authorization_expires_at: expiresAt,
        last_event_at: result.lastEventAt,
        attention_required: anomaly || changes.attention_required === true,
        version: sql`${schema.paymentTransaction.version} + 1`,
        updated_at: new Date(),
        updated_by_type: context.principal.actor.type as TransactionRow['updated_by_type'],
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.paymentTransaction.id, before.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });

    if (anomaly && !before.attention_required) {
      // §8.2 step 4: the clamp is recorded on the timeline and flags the transaction.
      await db.insert(schema.paymentTransactionEvent).values({
        environment_id: updated.environment_id,
        transaction_id: updated.id,
        type: 'info',
        amount: null,
        currency: updated.currency,
        occurred_at: new Date(),
        source: 'system',
        created_by_type: 'system',
        info_code: 'amount_mismatch',
        message: result.anomalies.join(', '),
        is_amount_anomaly: true,
      });
    }

    const presented = await presentTransaction(updated, false);
    const money = formatter();
    await money.load([updated.currency]);
    const diff: Record<string, [unknown, unknown]> = {};
    for (const column of [...AMOUNT_COLUMNS, 'state'] as const) {
      const a = column === 'state' ? before.state : money.format(before[column], before.currency);
      const b =
        column === 'state' ? updated.state : money.format(updated[column], updated.currency);
      if (a !== b) diff[column] = [a, b];
    }
    if (JSON.stringify(before.available_actions) !== JSON.stringify(updated.available_actions)) {
      diff['available_actions'] = [before.available_actions, updated.available_actions];
    }
    for (const field of Object.keys(changes)) {
      const key = field as keyof TransactionRow;
      if (JSON.stringify(before[key] ?? null) !== JSON.stringify(updated[key] ?? null)) {
        diff[field] = [before[key] ?? null, updated[key] ?? null];
      }
    }
    const data = (event: TransactionEventRow | null) => {
      /* eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events */
      const { events: _e, private_metadata: _p, ...rest } = presented;
      return {
        ...rest,
        event: event
          ? presentEvent(event, (value, currency) => money.format(value, currency))
          : null,
      };
    };
    const options = { channelId: updated.channel_id, isTest: updated.is_test };
    for (const event of triggering) {
      const suffix = EVENT_SUFFIX[event.type];
      if (suffix === undefined) continue;
      await emitPayment(context, `payment.transaction.${suffix}`, updated.id, data(event), options);
    }
    if (Object.keys(diff).length > 0) {
      await emitPayment(
        context,
        'payment.transaction.updated',
        updated.id,
        data(triggering.at(-1) ?? null),
        {
          ...options,
          changes: diff,
        },
      );
    }
    if (anomaly && !before.attention_required) {
      await emitPayment(
        context,
        'payment.transaction.attention_required',
        updated.id,
        data(null),
        options,
      );
    }
    await this.notify(updated);
    return updated;
  }

  /**
   * §8.11 / §8.17: records an `info` event (`info_code`) and flags the transaction for staff
   * (`attention_required`, the event and a staff notification the first time).
   */
  async flagAttention(
    context: EventContext,
    row: TransactionRow,
    infoCode: string,
    options: { message?: string | null; relatedEventId?: string | null; flag?: boolean } = {},
  ): Promise<TransactionRow> {
    await db.insert(schema.paymentTransactionEvent).values({
      environment_id: row.environment_id,
      transaction_id: row.id,
      type: 'info',
      amount: null,
      currency: row.currency,
      occurred_at: new Date(),
      source: 'system',
      created_by_type: 'system',
      info_code: infoCode,
      message: options.message ?? null,
      related_event_id: options.relatedEventId ?? null,
    });
    if (options.flag === false || row.attention_required) return row;
    const [updated] = await db
      .update(schema.paymentTransaction)
      .set({
        attention_required: true,
        version: sql`${schema.paymentTransaction.version} + 1`,
        updated_at: new Date(),
      })
      .where(eq(schema.paymentTransaction.id, row.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
    const presented = await presentTransaction(updated, false);
    /* eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events */
    const { events: _e, private_metadata: _p, ...rest } = presented;
    await emitPayment(
      context,
      'payment.transaction.attention_required',
      updated.id,
      { ...rest, event: null },
      { channelId: updated.channel_id, isTest: updated.is_test },
    );
    await this.deps.notifier.attentionRequired(
      { id: txnId(updated.id), name: updated.name },
      infoCode,
    );
    return updated;
  }

  /** Emits a `payment.transaction.*` event with the transaction's event shape and no ledger event. */
  async emitTransactionEvent(
    context: EventContext,
    row: TransactionRow,
    type: string,
  ): Promise<void> {
    const presented = await presentTransaction(row, false);
    /* eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events */
    const { events: _e, private_metadata: _p, ...rest } = presented;
    await emitPayment(
      context,
      type,
      row.id,
      { ...rest, event: null },
      {
        channelId: row.channel_id,
        isTest: row.is_test,
      },
    );
  }

  /** Emits `payment.transaction.created` for a new transaction. */
  async created(context: EventContext, row: TransactionRow): Promise<void> {
    const presented = await presentTransaction(row, false);
    /* eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events */
    const { events: _e, private_metadata: _p, ...rest } = presented;
    await emitPayment(
      context,
      'payment.transaction.created',
      row.id,
      { ...rest, event: null },
      { channelId: row.channel_id, isTest: row.is_test },
    );
  }

  /** The transactions of a checkout or an order (§8.5: test and live never mix on orders). */
  private async transactionsOf(target: PaymentTarget): Promise<TransactionRow[]> {
    const column =
      target.kind === 'checkout'
        ? schema.paymentTransaction.checkout_id
        : schema.paymentTransaction.order_id;
    const rows = await db.select().from(schema.paymentTransaction).where(eq(column, target.id));
    return target.isTest === undefined ? rows : rows.filter((row) => row.is_test === target.isTest);
  }

  /** §9.7 `payment.checkout_summary` / `payment.order_summary`. */
  async summary(target: PaymentTarget): Promise<{
    statuses: PaymentStatuses;
    transactions: TransactionRow[];
    pending: { authorize: bigint; charge: bigint; refund: bigint; cancel: bigint };
    refunded: bigint;
    offlinePending: bigint;
  }> {
    const rows = await this.transactionsOf(target);
    const amounts = rows.map(amountsOf);
    const total = (pick: (a: LedgerAmounts) => bigint) =>
      amounts.reduce((acc, a) => acc + pick(a), 0n);
    return {
      statuses: computeStatuses(target.entitled, amounts),
      transactions: rows,
      pending: {
        authorize: total((a) => a.authorizePending),
        charge: total((a) => a.chargePending),
        refund: total((a) => a.refundPending),
        cancel: total((a) => a.cancelPending),
      },
      refunded: total((a) => a.refunded),
      offlinePending: rows
        .filter((row) => row.kind === 'manual')
        .reduce((acc, row) => acc + parseAmount(row.charge_pending_amount), 0n),
    };
  }

  async checkoutSummary(checkoutId: string) {
    const target = await this.deps.targets.checkout(checkoutId);
    return target ? this.summary(target) : null;
  }

  async orderSummary(orderId: string) {
    const target = await this.deps.targets.order(orderId);
    return target ? this.summary(target) : null;
  }

  /** Tells F15/F18 the statuses of the checkout and order of a transaction (§8.5). */
  async notify(row: TransactionRow): Promise<void> {
    if (row.order_id) {
      const target = await this.deps.targets.order(row.order_id);
      if (target) {
        const { statuses } = await this.summary(target);
        await this.deps.statuses.orderStatusChanged(row.order_id, statuses);
      }
    }
    if (row.checkout_id && !row.order_id) {
      const target = await this.deps.targets.checkout(row.checkout_id);
      if (target) {
        const { statuses } = await this.summary(target);
        await this.deps.statuses.checkoutStatusChanged(row.checkout_id, statuses);
      }
    }
  }

  /**
   * §9.7 `payment.transactions_reassign_to_order`: F15 completion moves the checkout's
   * transactions to the order (BR-F16-23), once; returns the order's statuses.
   */
  async reassignToOrder(checkoutId: string, orderId: string): Promise<PaymentStatuses | null> {
    const moved = await db
      .update(schema.paymentTransaction)
      .set({
        order_id: orderId,
        updated_at: new Date(),
        version: sql`${schema.paymentTransaction.version} + 1`,
      })
      .where(
        sql`${schema.paymentTransaction.checkout_id} = ${checkoutId}
          and ${schema.paymentTransaction.order_id} is null`,
      )
      .returning();
    const target = await this.deps.targets.order(orderId);
    if (!target) return null;
    // F16.6: offline references name the order now; the due date counts from completion.
    for (const row of moved) {
      if (row.kind === 'manual' && parseAmount(row.charge_pending_amount) > 0n) {
        await this.renderOffline(row, target);
      }
    }
    const { statuses } = await this.summary(target);
    await this.deps.statuses.orderStatusChanged(orderId, statuses);
    return statuses;
  }

  /** §8.7 / §9.7: renders the reference and due date of an awaited offline payment again. */
  private async renderOffline(row: TransactionRow, target: PaymentTarget): Promise<void> {
    const gateway = await this.gatewayOf(row);
    const method = row.channel_payment_method_id
      ? (
          await db
            .select({ instructions: schema.channelPaymentMethod.instructions })
            .from(schema.channelPaymentMethod)
            .where(eq(schema.channelPaymentMethod.id, row.channel_payment_method_id))
            .limit(1)
        )[0]
      : undefined;
    const display = await offlineDisplay(
      gateway.manual_settings ?? {},
      offlineContextOf(target, this.deps.now()),
      parseAmount(row.charge_pending_amount),
      row.currency,
      method?.instructions ?? null,
    );
    await db
      .update(schema.paymentTransaction)
      .set(display.changes)
      .where(eq(schema.paymentTransaction.id, row.id));
    await db.insert(schema.paymentTransactionEvent).values({
      environment_id: row.environment_id,
      transaction_id: row.id,
      type: 'info',
      amount: null,
      currency: row.currency,
      occurred_at: new Date(),
      source: 'system',
      created_by_type: 'system',
      info_code: 'reference_rendered',
      message: display.changes.payment_reference,
    });
  }

  /** BR-F16-15: failed transactions of a checkout or order per channel method. */
  async failedAttempts(target: PaymentTarget): Promise<Map<string, number>> {
    const column = target.kind === 'checkout' ? sql`checkout_id` : sql`order_id`;
    const rows = await db.execute<{ method: string; n: string }>(sql`select
        channel_payment_method_id as method, count(*)::text as n from payment_transaction
      where ${column} = ${target.id} and state = 'failed' and channel_payment_method_id is not null
      group by channel_payment_method_id`);
    return new Map(rows.rows.map((row) => [row.method, Number(row.n)]));
  }

  /** BR-F16-04: transactions that tie a gateway down (open authorizations or pending amounts). */
  async gatewayBlockers(gatewayId: string): Promise<{ transactions: number }> {
    const rows = await db.execute<{ n: string }>(sql`select count(*)::text as n
      from payment_transaction where gateway_config_id = ${gatewayId}
        and (authorized_amount > 0 or authorize_pending_amount > 0 or charge_pending_amount > 0
          or refund_pending_amount > 0 or cancel_pending_amount > 0)`);
    return { transactions: Number(rows.rows[0]?.n ?? 0) };
  }
}

export type { LedgerAction };
