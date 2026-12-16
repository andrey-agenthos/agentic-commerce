import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { newId } from '@commerce/db';
import { describe, expect, it } from 'vitest';
import { priceRuleSignalsOf } from '../src/consumers/price-rules.js';

/** F12.10 §10.2: which events become channel price rule signals. */

const envelope = (type: string, data: unknown) => ({ type, data }) as unknown as EventEnvelope;

describe('priceRuleSignalsOf', () => {
  it('queues a price change with its channel, variant and cause', () => {
    const channel = newId();
    const variant = newId();
    expect(
      priceRuleSignalsOf(
        envelope('variant.price_changed', {
          channel_id: encodePublicId('chn', channel),
          variant_id: encodePublicId('var', variant),
          cause: 'manual',
        }),
      ),
    ).toEqual([
      { kind: 'price_changed', channel_id: channel, variant_id: variant, cause: 'manual' },
    ]);
  });

  it('queues each updated pair with its anomaly flag', () => {
    expect(
      priceRuleSignalsOf(
        envelope('exchange_rate.updated', {
          pairs: [
            { base: 'PLN', quote: 'EUR', rate: '0.2605' },
            { base: 'EUR', quote: 'BAM', rate: '1.95583' },
          ],
          anomalies: [{ base: 'PLN', quote: 'EUR' }],
        }),
      ),
    ).toEqual([
      { kind: 'rate_updated', base: 'PLN', quote: 'EUR', anomaly: true },
      { kind: 'rate_updated', base: 'EUR', quote: 'BAM', anomaly: false },
    ]);
  });

  it('ignores malformed ids and other events', () => {
    expect(
      priceRuleSignalsOf(envelope('variant.price_changed', { channel_id: 'x', variant_id: 'y' })),
    ).toEqual([]);
    expect(priceRuleSignalsOf(envelope('product.updated', {}))).toEqual([]);
  });
});
