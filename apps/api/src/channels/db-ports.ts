import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { ChannelCountries } from '../reference-data/ports.js';
import type { ChannelCodes, EnvironmentLocales } from '../store-settings/ports.js';

/** `environment_locale` for F05.2: the default row written by provisioning (§8.1). */
export class DbEnvironmentLocales implements EnvironmentLocales {
  async defaultLocale(): Promise<string | null> {
    const rows = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.is_default}`)
      .limit(1);
    return rows[0]?.locale ?? null;
  }

  async createDefault(locale: string): Promise<void> {
    await db
      .insert(schema.environmentLocale)
      .values({ locale, is_default: true, is_active: true, text_direction: directionOf(locale) })
      .onConflictDoNothing();
  }
}

const RTL = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'yi', 'dv', 'ug']);
/** Writing direction from the language subtag; F05.7 reads it from CLDR. */
export function directionOf(locale: string): 'ltr' | 'rtl' {
  return RTL.has(locale.split('-')[0]?.toLowerCase() ?? '') ? 'rtl' : 'ltr';
}

/** `{channel_code}` of number formats (F05.2) read from `channel`. */
export class DbChannelCodes implements ChannelCodes {
  async codeOf(channelId: string): Promise<string | null> {
    const rows = await db
      .select({ code: schema.channel.code })
      .from(schema.channel)
      .where(sql`${schema.channel.id} = ${channelId}`)
      .limit(1);
    return rows[0]?.code ?? null;
  }
}

/** The country lookup of reference data (F05.1) over `channel_country`. */
export class DbChannelCountries implements ChannelCountries {
  async byId(publicId: string): Promise<string[] | null> {
    const id = decodePublicId('chn', publicId);
    return id === undefined ? null : this.#countries(sql`${schema.channel.id} = ${id}`);
  }

  bySlug(slug: string): Promise<string[] | null> {
    return this.#countries(sql`${schema.channel.slug} = ${slug}`);
  }

  async #countries(where: ReturnType<typeof sql>): Promise<string[] | null> {
    const channel = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(where)
      .limit(1);
    const id = channel[0]?.id;
    if (id === undefined) return null;
    const rows = await db
      .select({ code: schema.channelCountry.country_code })
      .from(schema.channelCountry)
      .where(sql`${schema.channelCountry.channel_id} = ${id}`)
      .orderBy(schema.channelCountry.sort_order, schema.channelCountry.country_code);
    return rows.map((row) => row.code);
  }
}
