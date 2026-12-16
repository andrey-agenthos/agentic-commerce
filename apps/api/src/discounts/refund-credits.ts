import { ApiError } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { OrderRefundCredits } from '../orders/ports.js';
import { creditGiftCard } from './gift-cards.js';
import { units } from './money.js';
import { creditStoreCredit } from './store-credit.js';

// F13 side of the F18.9 `OrderRefundCredits` port (F18 §8.12.3, BR-F18-66; F13 §9.4, §9.5):
// `store_credit.credit_for_refund` and the gift card refund destinations. Bound in app.module.ts;
// runs in the refund operation's transaction. Idempotent per refund (`refund:<order_refund_id>`).

export class DiscountRefundCredits implements OrderRefundCredits {
  /** `store_credit.credit_for_refund`: a `refund` / `return_resolution` credit lot (§8.15 expiry). */
  async creditStoreCredit(
    context: EventContext,
    input: {
      orderId: string;
      orderRefundId: string;
      customerId: string;
      currency: string;
      amount: bigint;
      source: 'refund' | 'return_resolution';
    },
  ): Promise<{ transactionId: string }> {
    const result = await creditStoreCredit(
      {
        customerId: input.customerId,
        currency: input.currency,
        amount: input.amount,
        source: input.source,
        orderId: input.orderId,
        orderRefundId: input.orderRefundId,
        idempotencyKey: `refund:${input.orderRefundId}`,
      },
      context,
    );
    return { transactionId: result.transaction.id };
  }

  /**
   * `original`: `gift_card.credit` back to the cards that paid the order, each up to what it paid
   * and was not credited back yet, cards in id order (`refunded_in_order`); returns the first card
   * credited. `new` is `gift_card.issue_for_refund` (F13.13), not built yet: SERVICE_UNAVAILABLE.
   */
  async refundToGiftCard(
    context: EventContext,
    input: {
      orderId: string;
      orderRefundId: string;
      currency: string;
      amount: bigint;
      target: 'original' | 'new';
      customerId: string | null;
      email: string | null;
    },
  ): Promise<{ giftCardId: string }> {
    if (input.target === 'new') {
      throw new ApiError({
        code: 'SERVICE_UNAVAILABLE',
        details: { module: 'F13', feature: 'gift_card_issue_for_refund' },
      });
    }
    const rows = await db.execute<{ gift_card_id: string; net: string }>(sql`
      select gift_card_id, (-sum(balance_delta_amount))::text as net from gift_card_event
      where order_id = ${input.orderId} and type in ('used_in_order', 'refunded_in_order')
      group by gift_card_id having sum(balance_delta_amount) < 0
      order by gift_card_id`);
    let left = input.amount;
    let first: string | null = null;
    for (const row of rows.rows) {
      if (left <= 0n) break;
      const net = units(row.net) ?? 0n;
      const amount = net < left ? net : left;
      if (amount <= 0n) continue;
      await creditGiftCard(
        {
          giftCardId: row.gift_card_id,
          amount,
          orderId: input.orderId,
          orderRefundId: input.orderRefundId,
          reason: 'order_refunded',
          idempotencyKey: `refund:${input.orderRefundId}`,
        },
        context,
      );
      first ??= row.gift_card_id;
      left -= amount;
    }
    if (left > 0n || first === null) {
      throw new ApiError({
        code: 'INVALID',
        field: 'amount',
        details: { reason: 'above_gift_card_tender' },
      });
    }
    return { giftCardId: first };
  }
}
