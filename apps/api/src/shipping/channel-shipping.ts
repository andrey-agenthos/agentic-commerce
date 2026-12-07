import { db, sql } from '@commerce/db';
import type { ChannelSettingsProvider } from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';
import { currencyDecimals } from './method-data.js';
import { divRoundHalfUp, formatDecimal, parseDecimal, roundCurrency } from './money.js';

// F17 §8 / F05 §8.3: the per-channel rows of shipping (zone assignment, method listings, rate
// tiers) as a `ChannelSettingsProvider` subset. Not one-to-one: a channel has any number of rows.

const RATE_SCALE = 100_000_000n;

const MONEY_COLUMNS = [
  'price_amount',
  'additional_item_amount',
  'min_order_value_amount',
  'max_order_value_amount',
  'free_above_amount',
  'handling_fee_amount',
  'fallback_price_amount',
] as const;

/** `amount × rate` rounded to the currency's decimals, as numeric(19,4) text. */
function convert(value: string | null, rate: bigint, decimals: number): string | null {
  if (value === null) return null;
  const units = divRoundHalfUp(parseDecimal(value) * rate, RATE_SCALE);
  return formatDecimal(roundCurrency(units, decimals), 4);
}

export class ChannelShippingProvider implements ChannelSettingsProvider {
  readonly table = 'shipping_method_channel_listing';
  readonly module = 'F17';
  readonly isOneToOne = false;

  /** Copies the zone assignment, the listings and the tiers of the source channel. */
  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    await db.execute(sql`insert into shipping_zone_channel (environment_id, shipping_zone_id, channel_id)
      select ${target.environment_id}::uuid, shipping_zone_id, ${target.id}::uuid
      from shipping_zone_channel where channel_id = ${source.id} on conflict do nothing`);
    await db.execute(sql`insert into shipping_method_channel_listing
        (id, environment_id, shipping_method_id, channel_id, currency, price_amount, additional_item_amount,
         min_order_value_amount, max_order_value_amount, free_above_amount, handling_fee_amount,
         fallback_price_amount, is_enabled)
      select gen_random_uuid(), ${target.environment_id}::uuid, shipping_method_id, ${target.id}::uuid, ${target.currency_code}::char(3),
         price_amount, additional_item_amount, min_order_value_amount, max_order_value_amount,
         free_above_amount, handling_fee_amount, fallback_price_amount, is_enabled
      from shipping_method_channel_listing where channel_id = ${source.id} on conflict do nothing`);
    await db.execute(sql`insert into shipping_method_rate_tier
        (id, environment_id, shipping_method_id, channel_id, basis, min_value, max_value, destination_country,
         destination_subdivision, destination_postal_pattern, price_amount, per_unit_amount, per_unit_size,
         currency, sort)
      select gen_random_uuid(), ${target.environment_id}::uuid, shipping_method_id, ${target.id}::uuid, basis, min_value,
         max_value, destination_country, destination_subdivision, destination_postal_pattern, price_amount,
         per_unit_amount, per_unit_size, ${target.currency_code}::char(3), sort
      from shipping_method_rate_tier where channel_id = ${source.id}`);
  }

  /** BR-F05-11: listings and tiers follow the strategy chosen for the new currency. */
  async onCurrencyChanged(
    channel: ChannelRow,
    change: { from: string; to: string; strategy: string; rate?: number },
  ): Promise<void> {
    const decimals = await currencyDecimals(change.to);
    if (change.strategy === 'clear_prices') {
      // AC-F17-31: no price survives the change and nothing is offered until prices are set again.
      await db.execute(sql`update shipping_method_channel_listing set
          price_amount = null, additional_item_amount = null, min_order_value_amount = null,
          max_order_value_amount = null, free_above_amount = null, handling_fee_amount = null,
          fallback_price_amount = null, is_enabled = false, currency = ${change.to}, updated_at = now()
        where channel_id = ${channel.id}`);
      await db.execute(sql`delete from shipping_method_rate_tier where channel_id = ${channel.id}`);
      return;
    }
    if (change.strategy === 'keep_amounts') {
      await db.execute(sql`update shipping_method_channel_listing set currency = ${change.to}, updated_at = now()
        where channel_id = ${channel.id}`);
      await db.execute(
        sql`update shipping_method_rate_tier set currency = ${change.to}, updated_at = now() where channel_id = ${channel.id}`,
      );
      return;
    }
    // convert_with_rate
    const rate = BigInt(Math.round((change.rate ?? 1) * 1e8));
    const listings = await db.execute<Record<string, string | null> & { id: string }>(
      sql`select * from shipping_method_channel_listing where channel_id = ${channel.id}`,
    );
    for (const row of listings.rows) {
      const next: Record<string, string | null> = {};
      for (const column of MONEY_COLUMNS)
        next[column] = convert(row[column] ?? null, rate, decimals);
      await db.execute(sql`update shipping_method_channel_listing set
          price_amount = ${next['price_amount']}, additional_item_amount = ${next['additional_item_amount']},
          min_order_value_amount = ${next['min_order_value_amount']},
          max_order_value_amount = ${next['max_order_value_amount']},
          free_above_amount = ${next['free_above_amount']}, handling_fee_amount = ${next['handling_fee_amount']},
          fallback_price_amount = ${next['fallback_price_amount']}, currency = ${change.to}, updated_at = now()
        where id = ${row.id}`);
    }
    const tiers = await db.execute<{
      id: string;
      basis: string;
      min_value: string;
      max_value: string | null;
      price_amount: string;
      per_unit_amount: string | null;
      per_unit_size: string | null;
    }>(sql`select id, basis, min_value, max_value, price_amount, per_unit_amount, per_unit_size
      from shipping_method_rate_tier where channel_id = ${channel.id}`);
    for (const tier of tiers.rows) {
      const byPrice = tier.basis === 'price';
      await db.execute(sql`update shipping_method_rate_tier set
          price_amount = ${convert(tier.price_amount, rate, decimals)},
          per_unit_amount = ${convert(tier.per_unit_amount, rate, decimals)},
          min_value = ${byPrice ? convert(tier.min_value, rate, decimals) : tier.min_value},
          max_value = ${byPrice ? convert(tier.max_value, rate, decimals) : tier.max_value},
          per_unit_size = ${byPrice ? convert(tier.per_unit_size, rate, decimals) : tier.per_unit_size},
          currency = ${change.to}, updated_at = now()
        where id = ${tier.id}`);
    }
  }

  deleteBlockers(): Promise<[]> {
    // F15 checkouts that selected a method of this channel will block deletion once F15 exists.
    return Promise.resolve([]);
  }

  async delete(channel: ChannelRow): Promise<void> {
    await db.execute(sql`delete from shipping_method_rate_tier where channel_id = ${channel.id}`);
    await db.execute(
      sql`delete from shipping_method_channel_listing where channel_id = ${channel.id}`,
    );
    await db.execute(sql`delete from shipping_zone_channel where channel_id = ${channel.id}`);
  }
}
