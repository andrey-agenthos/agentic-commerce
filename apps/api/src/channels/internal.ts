import { db, eq, schema } from '@commerce/db';

// F05 in-process contracts for other modules (03 C-27): what a channel's consumers need without
// reading `channel` themselves. The country list is `DbChannelCountries` (db-ports.ts).

type ChannelSummary = {
  id: string;
  slug: string;
  /** F05 `channel.code`, the `{channel_code}` of a number format. */
  code: string;
  status: string;
  currency: string;
  /** F05 `channel.default_country`: the tax estimate address before the shopper gives one. */
  defaultCountry: string;
  /** Minor-unit digits of the channel currency (F05 `currency.decimals`). */
  decimals: number;
};

/** A channel by raw id with its currency precision; null when there is none. */
export async function channelSummary(channelId: string): Promise<ChannelSummary | null> {
  const [row] = await db
    .select({
      id: schema.channel.id,
      slug: schema.channel.slug,
      code: schema.channel.code,
      status: schema.channel.status,
      currency: schema.channel.currency_code,
      defaultCountry: schema.channel.default_country,
      decimals: schema.currency.decimals,
    })
    .from(schema.channel)
    .innerJoin(schema.currency, eq(schema.currency.code, schema.channel.currency_code))
    .where(eq(schema.channel.id, channelId))
    .limit(1);
  return row ?? null;
}
