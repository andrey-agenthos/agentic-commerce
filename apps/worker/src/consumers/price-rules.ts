import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, newId, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F12.10 §10.2: F07 price changes and F05 rate updates become `channel_price_rule_signal` rows;
 * the API's `price_rules.tick` job turns them into locks (manual edits of a rule's target channel),
 * debounced incremental runs (source channel changes) and full runs behind the FX guard.
 */
export type PriceRuleSignal =
  | { kind: 'price_changed'; channel_id: string; variant_id: string; cause: string }
  | { kind: 'rate_updated'; base: string; quote: string; anomaly: boolean };

export function priceRuleSignalsOf(envelope: EventEnvelope): PriceRuleSignal[] {
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  if (envelope.type === 'variant.price_changed') {
    const channel = decodePublicId('chn', String(data['channel_id']));
    const variant = decodePublicId('var', String(data['variant_id']));
    if (!channel || !variant) return [];
    return [
      {
        kind: 'price_changed',
        channel_id: channel,
        variant_id: variant,
        cause: typeof data['cause'] === 'string' ? data['cause'] : 'api',
      },
    ];
  }
  if (envelope.type === 'exchange_rate.updated') {
    const pairs = Array.isArray(data['pairs']) ? (data['pairs'] as Record<string, unknown>[]) : [];
    const anomalies = Array.isArray(data['anomalies'])
      ? (data['anomalies'] as Record<string, unknown>[])
      : [];
    return pairs.map((pair) => ({
      kind: 'rate_updated' as const,
      base: String(pair['base']),
      quote: String(pair['quote']),
      anomaly: anomalies.some((a) => a['base'] === pair['base'] && a['quote'] === pair['quote']),
    }));
  }
  return [];
}

export const channelPriceRuleConsumer: ConsumerDefinition = {
  key: 'channel_price_rules',
  types: ['variant.price_changed', 'exchange_rate.updated'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const signals = priceRuleSignalsOf(envelope);
    if (signals.length === 0) return;
    await runInScope(scope, async () => {
      for (const signal of signals) {
        if (signal.kind === 'price_changed') {
          await db.execute(sql`
            insert into channel_price_rule_signal (id, kind, channel_id, variant_id, cause)
            values (${newId()}::uuid, 'price_changed', ${signal.channel_id}::uuid, ${signal.variant_id}::uuid, ${signal.cause})`);
        } else {
          await db.execute(sql`
            insert into channel_price_rule_signal (id, kind, base_currency, quote_currency, anomaly)
            values (${newId()}::uuid, 'rate_updated', ${signal.base}, ${signal.quote}, ${signal.anomaly})`);
        }
      }
    });
  },
};
