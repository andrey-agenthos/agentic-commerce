import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';

/** The channel and locale a Storefront request is about (BR-F04-46, BR-F04-47). */
export type StorefrontChannel = {
  id: string;
  slug: string;
  currency: string;
  decimals: number;
  locale: string;
  defaultLocale: string;
};

type KeyChannels = { restriction: ReadonlySet<string> | null; defaultChannelId: string | null };

/** The channel restriction and default channel of the API key the request came with. */
async function keyChannels(context: OperationContext): Promise<KeyChannels> {
  const actor = context.principal.actor;
  if (actor.type !== 'api_key' || actor.id === null) {
    return { restriction: null, defaultChannelId: null };
  }
  const [row] = await db
    .select({ ids: schema.apiKey.channel_ids, defaultId: schema.apiKey.default_channel_id })
    .from(schema.apiKey)
    .where(eq(schema.apiKey.id, actor.id))
    .limit(1);
  return {
    restriction: row?.ids ? new Set(row.ids) : null,
    defaultChannelId: row?.defaultId ?? null,
  };
}

/** `de-AT` matches `de-AT`, then `de`, then any `de-…`; undefined when nothing matches. */
export function matchLocale(locales: readonly string[], asked: string): string | undefined {
  const wanted = asked.trim().toLowerCase();
  if (wanted === '') return undefined;
  const language = wanted.split('-')[0];
  return (
    locales.find((candidate) => candidate.toLowerCase() === wanted) ??
    locales.find((candidate) => candidate.toLowerCase() === language) ??
    locales.find((candidate) => candidate.toLowerCase().split('-')[0] === language)
  );
}

/** The languages of an `Accept-Language` header, by preference. */
function acceptedLanguages(header: string | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.find((p) => p.trim().startsWith('q='));
      return { tag: tag.trim(), q: q ? Number(q.trim().slice(2)) : 1 };
    })
    .filter((entry) => entry.tag !== '' && entry.tag !== '*' && entry.q > 0)
    .sort((a, b) => b.q - a.q)
    .map((entry) => entry.tag);
}

export type ChannelRequest = {
  /** The operation's `channel` argument: slug or `chn_…`. */
  channel?: string | undefined;
  /** The operation's `locale` argument. */
  locale?: string | undefined;
  /** Overrides the key's channel restriction (null: none), for modules that inject it. */
  restriction?: ReadonlySet<string> | null;
};

/**
 * Resolves the channel of a Storefront request (BR-F04-46): the `channel` argument, `X-Channel`,
 * the key's `default_channel_id`, the only channel the key may use, the only active channel of
 * the environment; else `CHANNEL_REQUIRED`. A channel outside the key's restriction is
 * `CHANNEL_NOT_ALLOWED`, an inactive one `CHANNEL_INACTIVE`. Then the locale (BR-F04-47): the
 * `locale` argument or `X-Locale` (unknown: `LOCALE_NOT_SUPPORTED`), the first `Accept-Language`
 * match, the channel default. Sets `X-Channel`, `Content-Language` and `X-Currency`.
 */
export async function resolveStorefrontChannel(
  context: OperationContext,
  request: ChannelRequest = {},
): Promise<StorefrontChannel> {
  const environment = context.environment;
  if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  const key = await keyChannels(context);
  const restriction = request.restriction === undefined ? key.restriction : request.restriction;

  let wanted = request.channel ?? context.request.channelHeader;
  const field = request.channel !== undefined ? 'channel' : 'X-Channel';
  if (wanted === undefined && key.defaultChannelId !== null) {
    wanted = encodePublicId('chn', key.defaultChannelId);
  }
  if (wanted === undefined && restriction?.size === 1) {
    wanted = encodePublicId('chn', [...restriction][0] as string);
  }
  if (wanted === undefined) {
    const active = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(
        and(eq(schema.channel.environment_id, environment.id), eq(schema.channel.status, 'active')),
      )
      .limit(2);
    if (active.length !== 1) throw new ApiError({ code: 'CHANNEL_REQUIRED', field: 'channel' });
    wanted = encodePublicId('chn', (active[0] as { id: string }).id);
  }

  const id = decodePublicId('chn', wanted);
  const [row] = await db
    .select()
    .from(schema.channel)
    .where(
      and(
        eq(schema.channel.environment_id, environment.id),
        id === undefined ? eq(schema.channel.slug, wanted) : eq(schema.channel.id, id),
      ),
    )
    .limit(1);
  if (!row) throw new ApiError({ code: 'NOT_FOUND', field });
  if (restriction && !restriction.has(row.id)) {
    throw new ApiError({ code: 'CHANNEL_NOT_ALLOWED', field });
  }
  if (row.status !== 'active') throw new ApiError({ code: 'CHANNEL_INACTIVE', field });

  const [currency] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, row.currency_code))
    .limit(1);
  const locales = (
    await db
      .select({ locale: schema.channelLocale.locale })
      .from(schema.channelLocale)
      .where(sql`${schema.channelLocale.channel_id} = ${row.id}`)
  ).map((entry) => entry.locale);
  const known = locales.includes(row.default_locale) ? locales : [...locales, row.default_locale];

  let locale: string | undefined;
  const explicit = request.locale ?? context.request.localeHeader;
  if (explicit !== undefined) {
    locale = matchLocale(known, explicit);
    if (locale === undefined) {
      throw new ApiError({
        code: 'LOCALE_NOT_SUPPORTED',
        field: request.locale !== undefined ? 'locale' : 'X-Locale',
        details: { supported: known },
      });
    }
  } else {
    for (const tag of acceptedLanguages(context.request.acceptLanguage)) {
      locale = matchLocale(known, tag);
      if (locale !== undefined) break;
    }
  }
  locale ??= row.default_locale;

  context.response.append('X-Channel', encodePublicId('chn', row.id));
  context.response.append('Content-Language', locale);
  context.response.append('X-Currency', row.currency_code);
  return {
    id: row.id,
    slug: row.slug,
    currency: row.currency_code,
    decimals: currency?.decimals ?? 2,
    locale,
    defaultLocale: row.default_locale,
  };
}

/** The `list:product:<chn_…>` tag of a channel's product lists (§8.16). */
export function productListTag(channelId: string): string {
  return `list:product:${encodePublicId('chn', channelId)}`;
}

/** The `chn:<chn_…>` tag of a channel (§8.16). */
export function channelTag(channelId: string): string {
  return `chn:${encodePublicId('chn', channelId)}`;
}
