import { encodePublicId, type Channel } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';

export type ChannelRow = typeof schema.channel.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value === null ? null : iso(value));

/** Countries and locales of a set of channels, in picker order. */
export async function loadMemberships(channelIds: readonly string[]): Promise<{
  countries: Map<string, { code: string; name: string }[]>;
  locales: Map<string, string[]>;
}> {
  const countries = new Map<string, { code: string; name: string }[]>();
  const locales = new Map<string, string[]>();
  if (channelIds.length === 0) return { countries, locales };
  const countryRows = await db
    .select({
      channel_id: schema.channelCountry.channel_id,
      code: schema.channelCountry.country_code,
      name: schema.country.name,
    })
    .from(schema.channelCountry)
    .innerJoin(schema.country, sql`${schema.country.code} = ${schema.channelCountry.country_code}`)
    .where(inArray(schema.channelCountry.channel_id, [...channelIds]))
    .orderBy(schema.channelCountry.sort_order, schema.channelCountry.country_code);
  for (const row of countryRows) {
    const list = countries.get(row.channel_id) ?? [];
    list.push({ code: row.code, name: row.name });
    countries.set(row.channel_id, list);
  }
  const localeRows = await db
    .select({ channel_id: schema.channelLocale.channel_id, locale: schema.channelLocale.locale })
    .from(schema.channelLocale)
    .where(inArray(schema.channelLocale.channel_id, [...channelIds]))
    .orderBy(schema.channelLocale.sort_order, schema.channelLocale.locale);
  for (const row of localeRows) {
    const list = locales.get(row.channel_id) ?? [];
    list.push(row.locale);
    locales.set(row.channel_id, list);
  }
  return { countries, locales };
}

export function presentChannel(
  row: ChannelRow,
  members: { countries: { code: string; name: string }[]; locales: string[] },
  storeTemplates: Record<string, unknown>,
  hasOrders: boolean,
): Channel {
  const own = row.url_templates as Channel['url_templates'];
  const defaults = Object.fromEntries(
    Object.entries(storeTemplates).filter(([, value]) => typeof value === 'string'),
  ) as Channel['url_templates'];
  return {
    id: encodePublicId('chn', row.id),
    name: row.name,
    slug: row.slug,
    code: row.code,
    channel_type: row.channel_type,
    description: row.description,
    currency_code: row.currency_code,
    default_country: row.default_country,
    default_locale: row.default_locale,
    countries: members.countries,
    locales: members.locales,
    status: row.status,
    status_reason: row.status_reason,
    first_activated_at: isoOrNull(row.first_activated_at),
    activated_at: isoOrNull(row.activated_at),
    deactivated_at: isoOrNull(row.deactivated_at),
    is_default: row.is_default,
    timezone: row.timezone,
    storefront_base_url: row.storefront_base_url,
    url_templates: own,
    effective_url_templates: { ...defaults, ...own },
    allowed_origins: row.allowed_origins,
    owner_app_id: row.owner_app_id === null ? null : encodePublicId('app', row.owner_app_id),
    color: row.color,
    sort_order: row.sort_order,
    external_reference: row.external_reference,
    has_orders: hasOrders,
    settings: {},
    version: row.version,
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** What the audit entry records of a channel: its own columns, countries and locales. */
export function auditSnapshot(
  row: ChannelRow,
  members: { countries: { code: string }[]; locales: string[] },
): Record<string, unknown> {
  const columns: Record<string, unknown> = { ...row };
  delete columns['private_metadata'];
  return {
    ...columns,
    countries: members.countries.map((country) => country.code),
    locales: members.locales,
  };
}
