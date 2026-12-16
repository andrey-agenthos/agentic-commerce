import { db, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { OrderPaymentCore, OrderPaymentFacts, OrderPaymentRequest } from '../orders/ports.js';
import { PaymentActions, type ActionOutcome } from './actions.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies } from './ports.js';
import type { PaymentLedger, TransactionRow } from './transactions.js';

// F16 §9.7 internal contracts toward F18 (in-process, caller's transaction): `payment.order_summary`,
// capture over the order's authorizations and `payment.void_remaining`. `payment.mark_as_paid` and
// the cancellation of awaited offline payments are F16.6 `OfflinePayments` (offline.ts). F18 binds
// its `OrderPayments` port to both (orders.module.ts).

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
}
