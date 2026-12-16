import { ExchangeRateNotFoundError, lookupRate, type FindRate } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { ExchangeRateLookup } from '../price-lists/ports.js';
import { withDefaults } from './exchange-rates.handlers.js';

// F05's `rate(base, quote, at)` for F12 channel price rules (F12 §8.7.1): the stored rate, its
// inverse or the cross through the base currency, as the store settings allow. Runs in the
// caller's scope and transaction.

const find: FindRate = async (base, quote, at) => {
  const found = await db.execute<{ rate: string; effective_from: Date }>(
    sql`select rate::text as rate, effective_from from exchange_rate
        where base_currency = ${base} and quote_currency = ${quote}
          and effective_from <= ${at.toISOString()}::timestamptz
        order by effective_from desc limit 1`,
  );
  const hit = found.rows[0];
  return hit ? { rate: hit.rate, effective_from: new Date(hit.effective_from) } : null;
};

export class StoreExchangeRates implements ExchangeRateLookup {
  async rate(
    base: string,
    quote: string,
    at: Date,
  ): Promise<{ rate: string; effective_from: Date | null } | null> {
    const row = (await db.select().from(schema.storeSettings).limit(1))[0];
    const settings = withDefaults(row?.exchange_rate_settings ?? {});
    try {
      const found = await lookupRate(find, settings, base, quote, at);
      return { rate: found.rate, effective_from: found.effective_from };
    } catch (error) {
      if (error instanceof ExchangeRateNotFoundError) return null;
      throw error;
    }
  }
}
