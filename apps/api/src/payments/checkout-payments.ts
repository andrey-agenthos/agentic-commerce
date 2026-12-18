import type { CheckoutPaymentSummary, CheckoutPayments } from '../checkout/ports.js';
import type { EventContext } from '../attributes/support.js';
import type { FundsRelease } from './funds-release.js';
import type { PaymentLedger } from './transactions.js';

// F16's side of F15 completion (F15 §8.8 steps 5 and 7, F16 §9.7): the fresh payment summary of a
// checkout and `transactions_reassign_to_order` inside the order-creation transaction.

export class CheckoutPaymentService implements CheckoutPayments {
  constructor(
    private readonly ledger: PaymentLedger,
    private readonly release?: FundsRelease,
  ) {}

  async releaseFunds(context: EventContext, checkoutId: string): Promise<void> {
    await this.release?.releaseCheckout(context, checkoutId, new Date());
  }

  async summary(checkoutId: string): Promise<CheckoutPaymentSummary> {
    const found = await this.ledger.checkoutSummary(checkoutId);
    if (!found) return { authorized: 0n, charged: 0n, pending: 0n, offlinePending: 0n };
    return {
      authorized: found.statuses.authorized,
      charged: found.statuses.charged,
      pending: found.statuses.pending,
      offlinePending: found.offlinePending,
    };
  }

  async reassignToOrder(checkoutId: string, orderId: string): Promise<void> {
    await this.ledger.reassignToOrder(checkoutId, orderId);
  }
}
