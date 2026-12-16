import { db, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type {
  OrderPaymentCore,
  OrderPaymentFacts,
  OrderPaymentRequest,
  RefundableTransaction,
  RefundExecution,
} from '../orders/ports.js';
import { PaymentActions, type ActionOutcome } from './actions.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies } from './ports.js';
import type { PaymentLedger, TransactionRow } from './transactions.js';

// F16 §9.7 internal contracts toward F18 (in-process, caller's transaction): `payment.order_summary`,
// capture over the order's authorizations and `payment.void_remaining`. `payment.mark_as_paid` and
// the cancellation of awaited offline payments are F16.6 `OfflinePayments` (offline.ts). F18 binds
// its `OrderPayments` port to both (orders.module.ts). F18.9 refunds: the refundable transactions,
// a refund request per transaction for a granted refund, and the requests held for it.

const requestOf = (outcome: ActionOutcome): OrderPaymentRequest => ({
  transactionId: outcome.transaction.id,
  amount: parseAmount(outcome.request.amount ?? '0'),
  status: outcome.result ?? 'pending',
});

export class OrderPaymentService implements OrderPaymentCore {
  readonly #actions: PaymentActions;

  constructor(
    deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {
    this.#actions = new PaymentActions(deps, ledger);
  }

  /** The order's transactions, oldest first. */
  private async transactions(orderId: string): Promise<TransactionRow[]> {
    return db
      .select()
      .from(schema.paymentTransaction)
      .where(sql`${schema.paymentTransaction.order_id} = ${orderId}`)
      .orderBy(schema.paymentTransaction.created_at, schema.paymentTransaction.id);
  }

  async summary(orderId: string): Promise<OrderPaymentFacts | null> {
    const summary = await this.ledger.orderSummary(orderId);
    if (!summary) return null;
    const latest = [...summary.transactions].sort(
      (a, b) => b.created_at.getTime() - a.created_at.getTime(),
    )[0];
    return {
      charged: summary.statuses.charged,
      authorized: summary.statuses.authorized,
      methodSummary: latest ? latest.name.slice(0, 100) : null,
    };
  }

  /** Captures `amount` over the open authorizations, oldest first (§8.6 allocation). */
  async capture(
    context: EventContext,
    orderId: string,
    amount: bigint,
  ): Promise<OrderPaymentRequest[]> {
    const out: OrderPaymentRequest[] = [];
    let left = amount;
    for (const row of await this.transactions(orderId)) {
      if (left <= 0n) break;
      const authorized = parseAmount(row.authorized_amount);
      if (authorized <= 0n || !row.available_actions.includes('charge')) continue;
      const part = authorized < left ? authorized : left;
      left -= part;
      out.push(
        requestOf(await this.#actions.request(context, row.id, { action: 'charge', amount: part })),
      );
    }
    return out;
  }

  /** §9.7 `payment.void_remaining`: cancels every open authorization of the order. */
  async voidRemaining(context: EventContext, orderId: string): Promise<OrderPaymentRequest[]> {
    const out: OrderPaymentRequest[] = [];
    for (const row of await this.transactions(orderId)) {
      if (parseAmount(row.authorized_amount) <= 0n || !row.available_actions.includes('cancel')) {
        continue;
      }
      out.push(
        requestOf(await this.#actions.request(context, row.id, { action: 'cancel', amount: null })),
      );
    }
    return out;
  }

  /** The order's transactions a provider can refund (§8.12.3); manual ones are refunded offline. */
  async refundable(orderId: string): Promise<RefundableTransaction[]> {
    const out: RefundableTransaction[] = [];
    for (const row of await this.transactions(orderId)) {
      if (row.kind === 'manual' || !row.available_actions.includes('refund')) continue;
      const available = parseAmount(row.charged_amount) - parseAmount(row.refund_pending_amount);
      if (available <= 0n) continue;
      out.push({
        transactionId: row.id,
        name: row.name,
        createdAt: row.created_at,
        available,
      });
    }
    return out;
  }

  /** §9.7 `transaction.request_refund` for an F18 granted refund. */
  async refund(
    context: EventContext,
    request: {
      transactionId: string;
      amount: bigint;
      orderRefundId: string;
      reason: string | null;
    },
  ): Promise<OrderPaymentRequest> {
    return requestOf(
      await this.#actions.request(context, request.transactionId, {
        action: 'refund',
        amount: request.amount,
        grantedRefundId: request.orderRefundId,
        reason: request.reason,
      }),
    );
  }

  /**
   * The refund requests of a granted refund with their latest result, and refunds recorded for it
   * without a request (offline `record_refund`), oldest first.
   */
  async refundExecutions(orderRefundId: string): Promise<RefundExecution[]> {
    const found = await db.execute<{
      id: string;
      transaction_id: string;
      type: string;
      amount: string | null;
      psp_reference: string | null;
      result_type: string | null;
      result_amount: string | null;
      result_psp_reference: string | null;
      result_message: string | null;
    }>(sql`
      select r.id, r.transaction_id, r.type, r.amount, r.psp_reference,
        res.type as result_type, res.amount as result_amount,
        res.psp_reference as result_psp_reference, res.message as result_message
      from payment_transaction_event r
      left join lateral (
        select e.type, e.amount, e.psp_reference, e.message from payment_transaction_event e
        where e.related_event_id = r.id and e.type in ('refund_success', 'refund_failure')
        order by e.created_at desc, e.id desc limit 1
      ) res on true
      where r.granted_refund_id = ${orderRefundId}
        and (r.type = 'refund_request' or (r.type = 'refund_success' and r.related_event_id is null))
      order by r.created_at, r.id`);
    return found.rows.map((row) => {
      const recorded = row.type === 'refund_success';
      const result = recorded ? 'refund_success' : row.result_type;
      return {
        transactionId: row.transaction_id,
        requestEventId: recorded ? null : row.id,
        amount: parseAmount(
          (result === 'refund_success' ? (row.result_amount ?? row.amount) : row.amount) ?? '0',
        ),
        status:
          result === 'refund_success'
            ? 'succeeded'
            : result === 'refund_failure'
              ? 'failed'
              : 'pending',
        pspReference: row.result_psp_reference ?? row.psp_reference,
        failureReason: result === 'refund_failure' ? row.result_message : null,
      };
    });
  }
}
