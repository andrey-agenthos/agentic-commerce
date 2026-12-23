import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { newId } from '@commerce/db';
import { describe, expect, it } from 'vitest';
import { giftCardWorkOf } from '../src/consumers/gift-cards.js';

/** F13.13 §8.11.5: which order events queue gift card issuance. */

const envelope = (type: string, data: unknown) => ({ type, data }) as unknown as EventEnvelope;

describe('giftCardWorkOf', () => {
  it('queues a paid order and an order with a new fulfillment', () => {
    const order = newId();
    expect(giftCardWorkOf(envelope('order.paid', { id: encodePublicId('ord', order) }))).toEqual({
      orderId: order,
      kind: 'paid',
    });
    expect(
      giftCardWorkOf(
        envelope('order.fulfillment.created', {
          fulfillment: { id: 'ful_1' },
          order: { id: encodePublicId('ord', order) },
        }),
      ),
    ).toEqual({ orderId: order, kind: 'fulfilled' });
  });

  it('ignores other events and malformed ids', () => {
    expect(giftCardWorkOf(envelope('order.created', { id: encodePublicId('ord', newId()) }))).toBe(
      null,
    );
    expect(giftCardWorkOf(envelope('order.paid', { id: 'x' }))).toBe(null);
    expect(giftCardWorkOf(envelope('order.fulfillment.created', { id: 'ful_1' }))).toBe(null);
  });
});
