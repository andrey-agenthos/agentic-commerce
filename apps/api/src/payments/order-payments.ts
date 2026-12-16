import { paymentError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { OrderPaymentFacts, OrderPaymentRequest, OrderPayments } from '../orders/ports.js';
import { PaymentActions, type ActionOutcome } from './actions.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies } from './ports.js';
import type { PaymentLedger, TransactionRow } from './transactions.js';

// F16 §9.7 internal contracts toward F18 (in-process, caller's transaction): `payment.order_summary`,
// capture over the order's authorizations, `payment.void_remaining` and `payment.mark_as_paid`
// (BR-F16-31). F18 binds its `OrderPayments` port to this service (orders.module.ts).

const requestOf = (outcome: ActionOutcome): OrderPaymentRequest => ({
  transactionId: outcome.transaction.id,
  amount: parseAmount(outcome.request.amount ?? '0'),
  status: outcome.result ?? 'pending',
});

export class OrderPaymentService implements OrderPayments {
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

  /**
   * BR-F16-31 on the order's offline (manual) transaction: a staff `charge_success` with the
   * payment reference. Orders without one (manual transactions arrive with F16.6) are refused.
   */
  async markAsPaid(
    context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest> {
    const manual = (await this.transactions(input.orderId)).filter((row) => row.kind === 'manual');
    const row = manual.at(-1);
    if (!row) {
      throw paymentError('ACTION_NOT_AVAILABLE', 'id', { reason: 'no_offline_transaction' });
    }
    const locked = (await this.ledger.load(row.id, true)) ?? row;
    const { results } = await this.ledger.append(context, locked, [
      {
        type: 'charge_success',
        amount: input.amount,
        psp_reference: input.reference,
        related_event_id: null,
        source: 'staff',
        message: null,
        created_by_type: context.principal.actor.type as TransactionRow['created_by_type'] & string,
        created_by_id: context.principal.actor.id,
      },
    ]);
    return {
      transactionId: row.id,
      amount: input.amount,
      status: results[0] ? 'success' : 'pending',
    };
  }
}
