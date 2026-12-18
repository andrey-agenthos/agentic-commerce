import { renderUrlTemplate, type UrlTemplateKey } from '@commerce/contracts';
import { and, db, eq, inArray, schema } from '@commerce/db';

// F05 in-process contracts for other modules (03 C-27): what a channel's consumers need without
// reading `channel` themselves. The country list is `DbChannelCountries` (db-ports.ts).

export type ChannelSummary = {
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

/**
 * The ids of the environment's channels with these slugs (the `channel` argument of a list,
 * BR-F04-46); unknown slugs are left out.
 */
export async function channelIdsBySlugs(
  environmentId: string,
  slugs: readonly string[],
): Promise<string[]> {
  if (slugs.length === 0) return [];
  const rows = await db
    .select({ id: schema.channel.id })
    .from(schema.channel)
    .where(
      and(
        eq(schema.channel.environment_id, environmentId),
        inArray(schema.channel.slug, [...slugs]),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * A channel URL (F05 §8 `channel.render_url` semantics) for modules that render one without an
 * operation context, such as F18's order status page (`order_status`): the channel's template or
 * the store default. Null when the channel has none or the template cannot render.
 */
export async function renderChannelUrl(
  channelId: string,
  key: UrlTemplateKey,
  values: Readonly<Record<string, string>>,
  options: { locale?: string | null; production: boolean },
): Promise<string | null> {
  const [row] = await db
    .select()
    .from(schema.channel)
    .where(eq(schema.channel.id, channelId))
    .limit(1);
  if (!row) return null;
  const [store] = await db.select().from(schema.storeSettings).limit(1);
  const own = row.url_templates[key];
  const fallback = store?.default_url_templates[key];
  const template = own ?? (typeof fallback === 'string' ? fallback : undefined);
  if (template === undefined) return null;
  const rendered = renderUrlTemplate(
    key,
    template,
    {
      baseUrl: row.storefront_base_url ?? store?.storefront_url ?? null,
      channelSlug: row.slug,
      locale: options.locale ?? row.default_locale,
      values,
    },
    { production: options.production },
  );
  return rendered.ok ? rendered.url : null;
}
