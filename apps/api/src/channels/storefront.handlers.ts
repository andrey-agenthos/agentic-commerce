import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type storefrontChannelGet,
  type storefrontChannelList,
  type storefrontShopGet,
  type StorefrontChannelSchema,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { channelError } from './errors.js';
import { loadMemberships } from './present.js';

type StorefrontChannel = z.infer<typeof StorefrontChannelSchema>;

/** F05 §9.6: what a storefront needs of a channel and the shop. Nothing private, no URL templates. */
export function storefrontChannelHandlers() {
  async function present(
    rows: (typeof schema.channel.$inferSelect)[],
  ): Promise<StorefrontChannel[]> {
    const members = await loadMemberships(rows.map((row) => row.id));
    const currencies = await db.select().from(schema.currency);
    const byCode = new Map(currencies.map((currency) => [currency.code, currency]));
    return rows.map((row) => {
      const currency = byCode.get(row.currency_code);
      return {
        slug: row.slug,
        name: row.name,
        currency_code: row.currency_code,
        currency: {
          symbol: currency?.symbol ?? row.currency_code,
          decimals: currency?.decimals ?? 2,
        },
        default_country: row.default_country,
        countries: members.countries.get(row.id) ?? [],
        locales: members.locales.get(row.id) ?? [],
        default_locale: row.default_locale,
        status: row.status,
        display_gross_prices: null,
      };
    });
  }

  async function bySlugOrId(value: string) {
    const id = decodePublicId('chn', value);
    const rows = await db
      .select()
      .from(schema.channel)
      .where(
        id === undefined
          ? sql`${schema.channel.slug} = ${value}`
          : sql`${schema.channel.id} = ${id}`,
      )
      .limit(1);
    const row = rows[0];
    if (!row || row.status === 'deleting') throw channelError('CHANNEL_NOT_FOUND', 'id');
    return row;
  }

  const get: OperationHandler<typeof storefrontChannelGet> = async (input) => {
    const [channel] = await present([await bySlugOrId(input.id)]);
    return channel as StorefrontChannel;
  };

  const list: OperationHandler<typeof storefrontChannelList> = async () => {
    const rows = await db
      .select()
      .from(schema.channel)
      .where(sql`${schema.channel.status} = 'active'`)
      .orderBy(schema.channel.sort_order, schema.channel.name);
    return { items: await present(rows) };
  };

  const shop: OperationHandler<typeof storefrontShopGet> = async (
    input,
    context: OperationContext,
  ) => {
    if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const channel = await bySlugOrId(input.channel);
    const settings = (await db.select().from(schema.storeSettings).limit(1))[0];
    if (!settings) throw new ApiError({ code: 'NOT_FOUND' });
    const members = await loadMemberships([channel.id]);
    const locales = members.locales.get(channel.id) ?? [];
    const asked = (input.locale ?? '').toLowerCase();
    const resolved =
      locales.find((locale) => locale.toLowerCase() === asked) ??
      locales.find(
        (locale) => asked !== '' && locale.toLowerCase().split('-')[0] === asked.split('-')[0],
      ) ??
      channel.default_locale;
    const asset = (id: string | null) => (id === null ? null : encodePublicId('ast', id));
    return {
      store_name: settings.store_name,
      description: settings.store_description,
      header_text: settings.header_text,
      support_email: settings.support_email,
      support_phone: settings.support_phone,
      support_url: settings.support_url,
      support_hours: settings.support_hours,
      legal_links: settings.legal_links,
      social_links: settings.social_links,
      logo_asset_id: asset(settings.logo_asset_id),
      logo_dark_asset_id: asset(settings.logo_dark_asset_id),
      icon_asset_id: asset(settings.icon_asset_id),
      brand_colors: settings.brand_colors,
      default_country: channel.default_country,
      weight_unit: settings.weight_unit,
      dimension_unit: settings.dimension_unit,
      legal_name: settings.legal_name,
      vat_id: settings.vat_id,
      locales,
      resolved_locale: resolved,
      storefront_api_enabled: settings.storefront_api_enabled,
      maintenance_message: settings.storefront_api_enabled ? null : settings.maintenance_message,
    };
  };

  return { get, list, shop };
}
