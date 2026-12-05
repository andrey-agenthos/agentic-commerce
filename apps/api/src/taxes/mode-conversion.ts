// F12 BR-F12-12 (slice F12.11): switching a channel between gross and net entry converts the stored
// prices at the rate of the channel's default country and each variant's class, rounded to the
// currency's decimals, through one F07 bulk update (`source = tax_mode_change`).
import { db, schema, sql } from '@commerce/db';
import { findRateRow, type RateRow } from './engine/engine.js';
import { grossToNet, netToGross, parseDecimal, formatDecimal } from './engine/money.js';
import { taxError } from './errors.js';
import type {
  ChannelPriceBulk,
  ChannelPriceUpdate,
  OpenCheckoutPrices,
  PriceConversionMode,
  TaxModeConversion,
} from './ports.js';

/** Converts one stored amount: from gross to net (`toGross` false) or from net to gross. */
export function convertAmount(
  amount: string,
  toGross: boolean,
  rate: bigint,
  decimals: number,
): string {
  const units = parseDecimal(amount);
  const converted = toGross ? netToGross(units, rate, decimals) : grossToNet(units, rate, decimals);
  return formatDecimal(converted, decimals);
}

export class ListingTaxModeConversion implements TaxModeConversion {
  constructor(
    private readonly prices: ChannelPriceBulk,
    private readonly checkouts: OpenCheckoutPrices,
  ) {}

  async convert(input: {
    channelId: string;
    toGross: boolean;
    mode: PriceConversionMode;
  }): Promise<string | null> {
    // Open checkouts reprice under either decision: the entry basis changed.
    await this.checkouts.expire(input.channelId);
    if (input.mode === 'keep_amounts') return null;

    const channel = (
      await db
        .select({
          country: schema.channel.default_country,
          currency: schema.channel.currency_code,
        })
        .from(schema.channel)
        .where(sql`${schema.channel.id} = ${input.channelId}`)
        .limit(1)
    )[0];
    if (!channel) return null;
    const decimals =
      (
        await db
          .select({ decimals: schema.currency.decimals })
          .from(schema.currency)
          .where(sql`${schema.currency.code} = ${channel.currency}`)
          .limit(1)
      )[0]?.decimals ?? 2;
    const env = (await db.select().from(schema.taxConfiguration).limit(1))[0];
    const rows: RateRow[] = (
      await db
        .select()
        .from(schema.taxClassCountryRate)
        .where(sql`${schema.taxClassCountryRate.country_code} = ${channel.country}`)
    ).map((row) => ({
      tax_class_id: row.tax_class_id,
      country_code: row.country_code,
      subdivision_code: row.subdivision_code,
      rate: row.rate,
      label: row.label,
      valid_from: row.valid_from,
      valid_until: row.valid_until,
    }));
    const today = new Date().toISOString().slice(0, 10);
    const policy = env?.missing_rate_policy ?? 'zero';
    const rateOf = (classId: string | null): bigint => {
      const row = findRateRow(rows, today, classId, channel.country, null);
      if (row) return parseDecimal(row.rate);
      if (policy === 'error') {
        throw taxError('TAX_RATE_MISSING', 'tax_class_id', {
          tax_class_id: classId,
          country: channel.country,
        });
      }
      return 0n; // `zero` leaves the amount as it is; the readiness check already warns.
    };

    const updates: ChannelPriceUpdate[] = [];
    for await (const batch of this.prices.prices(input.channelId)) {
      for (const record of batch) {
        const next = convertAmount(
          record.amount,
          input.toGross,
          rateOf(record.tax_class_id),
          decimals,
        );
        if (next !== record.amount)
          updates.push({ ref: record.ref, field: record.field, amount: next });
      }
    }
    if (updates.length === 0) return null;
    return this.prices.apply(input.channelId, updates, 'tax_mode_change');
  }
}
