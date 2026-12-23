import { ApiError } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import type { OrderRefundCredits } from '../orders/ports.js';
import { DerivedGiftCardKeys, generateGiftCardCode, type GiftCardKeys } from './gift-card-codes.js';
import { defaultExpiry, eventData } from './gift-card.handlers.js';
import { creditGiftCard, emitBalanceChanged, postLedger } from './gift-cards.js';
import { numeric, units } from './money.js';
import { loadSettings } from './settings.js';
import { creditStoreCredit } from './store-credit.js';

// F13 side of the F18.9 `OrderRefundCredits` port (F18 §8.12.3, BR-F18-66; F13 §9.4, §9.5):
// `store_credit.credit_for_refund` and the gift card refund destinations. Bound in app.module.ts;
// runs in the refund operation's transaction. Idempotent per refund (`refund:<order_refund_id>`).

export class DiscountRefundCredits implements OrderRefundCredits {
  constructor(private readonly keys: GiftCardKeys = new DerivedGiftCardKeys()) {}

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
   * credited. `new` is `gift_card.issue_for_refund` (F13.13): a new card of the refund amount.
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
    if (input.target === 'new') return this.issueForRefund(context, input);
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

  /**
   * `gift_card.issue_for_refund` (F13 §9.4, F18 refund-to-gift-card): a new active,
   * non-promotional card of the refund amount, source `refund`, issued to the order's customer
   * and email (the card's code reaches them by the F13 delivery, `delivery_status: pending`).
   * The store's default expiry applies. Idempotent per refund: the card whose `issued` entry
   * carries the refund is answered again.
   */
  private async issueForRefund(
    context: EventContext,
    input: {
      orderId: string;
      orderRefundId: string;
      currency: string;
      amount: bigint;
      customerId: string | null;
      email: string | null;
    },
  ): Promise<{ giftCardId: string }> {
    const [earlier] = await db
      .select({ id: schema.giftCardEvent.gift_card_id })
      .from(schema.giftCardEvent)
      .where(
        sql`${schema.giftCardEvent.type} = 'issued' and ${schema.giftCardEvent.order_refund_id} = ${input.orderRefundId}`,
      )
      .limit(1);
    if (earlier) return { giftCardId: earlier.id };
    if (input.amount <= 0n)
      throw new ApiError({
        code: 'INVALID',
        field: 'amount',
        details: { reason: 'must_be_positive' },
      });
    const scope = await db.execute<{ id: string }>(
      sql`select current_setting('app.environment_id') as id`,
    );
    const environmentId = scope.rows[0]?.id;
    if (!environmentId) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const settings = await loadSettings(environmentId);
    const issuedAt = new Date();
    const actor = context.principal.actor as {
      type: schema.GiftCardRow['created_by_type'];
      id: string | null;
    };
    let row: schema.GiftCardRow | undefined;
    for (let attempt = 0; attempt < 5 && !row; attempt += 1) {
      const code = generateGiftCardCode(settings);
      try {
        [row] = await db.transaction(() =>
          db
            .insert(schema.giftCard)
            .values({
              id: newId(),
              environment_id: environmentId,
              code_hash: this.keys.hash(environmentId, code.normalized),
              code_ciphertext: this.keys.seal(environmentId, code.display),
              code_last4: code.last4,
              code_prefix: settings.gift_card_code_prefix,
              currency: input.currency,
              initial_balance_amount: numeric(input.amount),
              current_balance_amount: '0',
              version: 0,
              status: 'active',
              is_promotional: false,
              expires_at: defaultExpiry(settings, false, issuedAt),
              source: 'refund',
              source_order_id: input.orderId,
              issued_to_customer_id: input.customerId,
              issued_to_email: input.email,
              recipient_email: input.email,
              delivery_status: input.email ? 'pending' : 'not_required',
              activated_at: issuedAt,
              created_by_type: actor.type,
              created_by_id: actor.id,
              updated_by_type: actor.type,
              updated_by_id: actor.id,
            })
            .returning(),
        );
      } catch (error) {
        // A collision of the generated code: try another one.
        if (attempt === 4) throw error;
      }
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const issued = await postLedger(
      row,
      {
        type: 'issued',
        delta: input.amount,
        orderId: input.orderId,
        orderRefundId: input.orderRefundId,
        data: { source: 'refund' },
        idempotencyKey: `refund:${input.orderRefundId}`,
      },
      context,
    );
    await emit(context, 'gift_card.issued', issued.card.id, await eventData(issued.card));
    await emitBalanceChanged(context, issued.card, issued.event);
    return { giftCardId: issued.card.id };
  }
}
