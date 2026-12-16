import {
  ApiError,
  paymentError,
  type paymentRefundForGrantedRefund,
  type paymentTransactionCancel,
  type paymentTransactionCharge,
  type paymentTransactionRefund,
  type paymentTransactionResolveManually,
  type paymentTransactionRetryRequest,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { environmentOf, notFound, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { PaymentActions, type ActionOutcome } from './actions.js';
import type { LedgerAction } from './ledger.js';
import { parseAmount, toNumeric } from './money.js';
import { OfflinePayments, recordedBy } from './offline.js';
import type { PaymentsDependencies } from './ports.js';
import { loadChannelSettings } from './settings.js';
import { txnId, uuidOf } from './support.js';
import {
  amountsOf,
  presentTransaction,
  type NewEvent,
  type PaymentLedger,
  type TransactionEventRow,
  type TransactionRow,
} from './transactions.js';

// F16 §9.4 staff actions (slice F16.5): capture, void and refund through `PaymentActions`, the
// execution of F18 granted refunds (§8.8), retry and manual resolution of requests without a
// result (§8.11, §8.17), and the capture policies F18 triggers (§8.6).

const PERMISSION_OF: Record<string, string> = {
  charge_request: 'payments:capture',
  cancel_request: 'payments:capture',
  refund_request: 'payments:refund',
  authorization_request: 'payments:write',
};
const RESULT_OF: Record<string, [NewEvent['type'], NewEvent['type']]> = {
  authorization_request: ['authorization_success', 'authorization_failure'],
  charge_request: ['charge_success', 'charge_failure'],
  refund_request: ['refund_success', 'refund_failure'],
  cancel_request: ['cancel_success', 'cancel_failure'],
};

/** A request event of a transaction that has no success or failure yet. */
async function unresolvedRequest(
  transaction: TransactionRow,
  eventRef: string,
): Promise<TransactionEventRow> {
  const id = uuidOf('txv', eventRef);
  const [event] =
    id === undefined
      ? []
      : await db
          .select()
          .from(schema.paymentTransactionEvent)
          .where(
            sql`${schema.paymentTransactionEvent.id} = ${id}
              and ${schema.paymentTransactionEvent.transaction_id} = ${transaction.id}`,
          )
          .limit(1);
  if (!event) throw notFound('event_id');
  if (!(event.type in RESULT_OF)) throw paymentError('REQUEST_NOT_PENDING', 'event_id');
  const resolved = await db.execute(sql`select 1 from payment_transaction_event
    where transaction_id = ${transaction.id} and related_event_id = ${event.id}
      and (type like '%\\_success' or type like '%\\_failure') limit 1`);
  if (resolved.rows.length > 0) throw paymentError('REQUEST_NOT_PENDING', 'event_id');
  return event;
}

export function actionHandlers(deps: PaymentsDependencies, ledger: PaymentLedger) {
  const actions = new PaymentActions(deps, ledger);
  const offline = new OfflinePayments(deps, ledger);

  async function find(context: OperationContext, ref: string, lock = false) {
    const environment = environmentOf(context);
    const id = uuidOf('txn', ref);
    const row = id === undefined ? undefined : await ledger.load(id, lock);
    if (!row || row.environment_id !== environment.id) throw notFound('id');
    return row;
  }

  async function act(
    context: OperationContext,
    input: { id: string; amount?: string | undefined },
    action: LedgerAction,
    extra: { grantedRefundId?: string | null; reason?: string | null } = {},
  ) {
    const row = await find(context, input.id);
    if (row.kind === 'manual' && action !== 'refund') {
      return presentTransaction(await manualAct(context, row.id, input, action));
    }
    const outcome = await actions.request(context, row.id, {
      action,
      amount: input.amount === undefined ? null : parseAmount(input.amount),
      ...extra,
    });
    await writeAudit(deps.audit, context, {
      operation: `payment_transaction.${action === 'charge' ? 'charge' : action}`,
      action: 'update',
      resource: { type: 'payment_transaction', id: row.id, display: row.name },
      context: {
        amount: outcome.request.amount,
        request_event_id: outcome.request.id,
        pending: outcome.pending,
        ...(extra.reason ? { reason: extra.reason } : {}),
      },
    });
    return presentTransaction(outcome.transaction);
  }

  /**
   * F16.6 manual transactions have no provider: cancel settles an awaited offline payment
   * (BR-F16-32) and capture records the reserved money as charged, both by staff.
   */
  async function manualAct(
    context: OperationContext,
    id: string,
    input: { amount?: string | undefined },
    action: 'charge' | 'cancel',
  ): Promise<TransactionRow> {
    const row = await ledger.load(id, true);
    if (!row) throw notFound('id');
    if (!row.available_actions.includes(action)) {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, {
        action,
        available_actions: row.available_actions,
      });
    }
    let after: TransactionRow;
    if (action === 'cancel') after = await offline.cancelPending(context, row);
    else {
      const authorized = parseAmount(row.authorized_amount);
      const amount = input.amount === undefined ? authorized : parseAmount(input.amount);
      if (amount <= 0n || amount > authorized) {
        throw paymentError('AMOUNT_EXCEEDS_AUTHORIZED', 'amount');
      }
      ({ transaction: after } = await ledger.append(context, row, [
        { type: 'charge_success', amount, ...recordedBy(context) },
      ]));
    }
    await writeAudit(deps.audit, context, {
      operation: `payment_transaction.${action}`,
      action: 'update',
      resource: { type: 'payment_transaction', id: row.id, display: row.name },
      before: row,
      after,
    });
    return after;
  }

  return {
    charge: (async (input, context) => act(context, input, 'charge')) satisfies OperationHandler<
      typeof paymentTransactionCharge
    >,

    cancel: (async (input, context) => act(context, input, 'cancel')) satisfies OperationHandler<
      typeof paymentTransactionCancel
    >,

    refund: (async (input, context) => {
      const granted = input.granted_refund_id ? uuidOf('rfd', input.granted_refund_id) : null;
      if (input.granted_refund_id && granted === undefined) throw notFound('granted_refund_id');
      return act(context, input, 'refund', {
        grantedRefundId: granted ?? null,
        reason: input.reason ?? null,
      });
    }) satisfies OperationHandler<typeof paymentTransactionRefund>,

    refundForGrantedRefund: (async (input, context) => {
      environmentOf(context);
      const refundId = uuidOf('rfd', input.order_refund_id);
      const granted = refundId === undefined ? null : await deps.orderRefunds.get(refundId);
      if (!granted) throw notFound('order_refund_id');
      const only = input.transaction_id ? await find(context, input.transaction_id) : undefined;
      const plan = await planRefund(granted.orderId, granted.currency, only);
      const amount =
        input.amount === undefined ? granted.amountToExecute : parseAmount(input.amount);
      const available = plan.reduce((acc, item) => acc + item.available, 0n);
      if (amount <= 0n || amount > available) {
        throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount', {
          available: toNumeric(available),
        });
      }
      let left = amount;
      const executions: {
        transaction_id: string;
        amount: string;
        status: 'pending' | 'success' | 'failure';
      }[] = [];
      const summary = { succeeded: 0n, pending: 0n, failed: 0n };
      for (const item of plan) {
        if (left <= 0n) break;
        const part = item.available < left ? item.available : left;
        left -= part;
        const outcome: ActionOutcome = await actions.request(context, item.row.id, {
          action: 'refund',
          amount: part,
          grantedRefundId: granted.id,
          reason: granted.reason,
        });
        const status = outcome.result ?? 'pending';
        if (status === 'success') summary.succeeded += part;
        else if (status === 'failure') summary.failed += part;
        else summary.pending += part;
        executions.push({ transaction_id: txnId(item.row.id), amount: toNumeric(part), status });
      }
      await deps.orderRefunds.executionUpdated(granted.id, summary);
      await writeAudit(deps.audit, context, {
        operation: 'payment.refund_for_granted_refund',
        action: 'update',
        resource: { type: 'order_refund', id: granted.id },
        context: { executions },
      });
      return { executions };
    }) satisfies OperationHandler<typeof paymentRefundForGrantedRefund>,

    retryRequest: (async (input, context) => {
      const row = await find(context, input.id, true);
      const request = await unresolvedRequest(row, input.event_id);
      const permission = PERMISSION_OF[request.type] ?? 'payments:write';
      if (!context.principal.permissions.has(permission)) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          field: 'event_id',
          details: { required: [permission] },
        });
      }
      const outcome = await actions.resend(context, row, request);
      await writeAudit(deps.audit, context, {
        operation: 'payment_transaction.retry_request',
        action: 'update',
        resource: { type: 'payment_transaction', id: row.id, display: row.name },
        context: { request_event_id: request.id, pending: outcome.pending },
      });
      return presentTransaction(outcome.transaction);
    }) satisfies OperationHandler<typeof paymentTransactionRetryRequest>,

    resolveManually: (async (input, context) => {
      const row = await find(context, input.id, true);
      const request = await unresolvedRequest(row, input.event_id);
      const results = RESULT_OF[request.type];
      if (!results) throw paymentError('REQUEST_NOT_PENDING', 'event_id');
      const amount =
        input.amount === undefined
          ? request.amount === null
            ? null
            : parseAmount(request.amount)
          : parseAmount(input.amount);
      const actor = context.principal.actor;
      const { transaction } = await ledger.append(context, row, [
        {
          type: input.result === 'success' ? results[0] : results[1],
          amount,
          psp_reference: input.reference ?? null,
          related_event_id: request.id,
          source: 'staff',
          created_by_type: actor.type,
          created_by_id: actor.id,
          message: input.reason,
          failure_code: input.result === 'failure' ? 'other' : null,
          granted_refund_id: request.granted_refund_id,
        },
      ]);
      await writeAudit(deps.audit, context, {
        operation: 'payment_transaction.resolve_manually',
        action: 'update',
        resource: { type: 'payment_transaction', id: row.id, display: row.name },
        before: row,
        after: transaction,
        context: { request_event_id: request.id, result: input.result, reason: input.reason },
      });
      return presentTransaction(transaction);
    }) satisfies OperationHandler<typeof paymentTransactionResolveManually>,
  };
}

/** §8.8: refundable transactions of an order, largest available first. */
async function planRefund(orderId: string, currency: string, only?: TransactionRow) {
  const rows = only
    ? [only]
    : await db
        .select()
        .from(schema.paymentTransaction)
        .where(
          sql`${schema.paymentTransaction.order_id} = ${orderId}
            and ${schema.paymentTransaction.currency} = ${currency}`,
        );
  return rows
    .filter((row) => row.available_actions.includes('refund'))
    .map((row) => {
      const amounts = amountsOf(row);
      return { row, available: amounts.charged - amounts.refundPending };
    })
    .filter((item) => item.available > 0n)
    .sort((a, b) =>
      a.available === b.available
        ? b.row.created_at.getTime() - a.row.created_at.getTime()
        : a.available > b.available
          ? -1
          : 1,
    );
}

/** A fulfillment as F18 reports it to the capture policies (§8.6). */
export type FulfillmentCapture = {
  orderId: string;
  /** `fulfillment_value(f)` in 4-decimal units. */
  value: bigint;
  /** The order's shipping in 4-decimal units. */
  shipping: bigint;
  first: boolean;
  /** The order is fully fulfilled after this fulfillment. */
  orderFulfilled: boolean;
};

/**
 * §8.6 capture policies: F18 calls `onFulfillment` for `order.fulfillment.created` and
 * `onOrderCreated` for `order.created` (in-process, until F18 events are consumed). Returns the
 * charge requests made.
 */
export class CapturePolicies {
  readonly #actions: PaymentActions;

  constructor(
    deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {
    this.#actions = new PaymentActions(deps, ledger);
  }

  private async authorized(orderId: string) {
    const rows = await db
      .select()
      .from(schema.paymentTransaction)
      .where(
        sql`${schema.paymentTransaction.order_id} = ${orderId}
          and ${schema.paymentTransaction.authorized_amount} > 0`,
      )
      .orderBy(schema.paymentTransaction.created_at);
    const out = [];
    for (const row of rows) {
      const gateway = await this.ledger.gatewayOf(row);
      const settings = await loadChannelSettings(row.channel_id);
      out.push({
        row,
        gateway,
        settings,
        trigger: gateway.capture_trigger_override ?? settings.capture_trigger,
      });
    }
    return out;
  }

  /** Allocates `amount` over authorized transactions, oldest first (§8.6). */
  private async capture(context: EventContext, items: { row: TransactionRow }[], amount: bigint) {
    const outcomes: ActionOutcome[] = [];
    let left = amount;
    for (const item of items) {
      if (left <= 0n) break;
      const authorized = parseAmount(item.row.authorized_amount);
      const part = authorized < left ? authorized : left;
      left -= part;
      outcomes.push(
        await this.#actions.request(context, item.row.id, { action: 'charge', amount: part }),
      );
    }
    return outcomes;
  }

  async onOrderCreated(context: EventContext, orderId: string): Promise<ActionOutcome[]> {
    const items = (await this.authorized(orderId)).filter(
      (item) => item.trigger === 'on_order_created',
    );
    const outcomes: ActionOutcome[] = [];
    for (const item of items) {
      outcomes.push(
        await this.#actions.request(context, item.row.id, { action: 'charge', amount: null }),
      );
    }
    return outcomes;
  }

  async onFulfillment(
    context: EventContext,
    fulfillment: FulfillmentCapture,
  ): Promise<ActionOutcome[]> {
    const items = await this.authorized(fulfillment.orderId);
    const onFulfillment = items.filter((item) => item.trigger === 'on_fulfillment');
    const onFull = items.filter((item) => item.trigger === 'on_full_fulfillment');
    const outcomes: ActionOutcome[] = [];
    const first = onFulfillment[0];
    if (first) {
      const remainder = onFulfillment.reduce(
        (acc, item) => acc + parseAmount(item.row.authorized_amount),
        0n,
      );
      const partial =
        first.settings.partial_capture_on_partial_fulfillment &&
        onFulfillment.every((item) => item.gateway.capabilities['partial_capture'] === true);
      let amount = 0n;
      if (partial) {
        const withShipping =
          first.settings.capture_shipping_with === 'first_fulfillment'
            ? fulfillment.first
            : fulfillment.orderFulfilled;
        amount = fulfillment.value + (withShipping ? fulfillment.shipping : 0n);
        if (fulfillment.orderFulfilled) amount = remainder;
      } else if (fulfillment.first || fulfillment.orderFulfilled) {
        amount = remainder;
      }
      if (amount > remainder) amount = remainder;
      if (amount > 0n) outcomes.push(...(await this.capture(context, onFulfillment, amount)));
    }
    if (fulfillment.orderFulfilled && onFull.length > 0) {
      const remainder = onFull.reduce(
        (acc, item) => acc + parseAmount(item.row.authorized_amount),
        0n,
      );
      outcomes.push(...(await this.capture(context, onFull, remainder)));
    }
    return outcomes;
  }
}
