import {
  ApiError,
  assertExpectedVersion,
  checkNumberFormat,
  decodePublicId,
  encodePublicId,
  NUMBER_FORMAT_KINDS,
  renderNumber,
  sequenceKey,
  type storeSettingsGet,
  type storeSettingsPreviewNumber,
  type storeSettingsUpdate,
  type StoreSettings,
  type StandardErrorCode,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { StoreSettingsDependencies } from './ports.js';
import { isValidTimeZone, mergeObject, VAT_ID_PATTERN } from './rules.js';

type Row = typeof schema.storeSettings.$inferSelect;

const MESSAGES = {
  NUMBER_FORMAT_INVALID: 'The number format is not valid.',
  NUMBER_FORMAT_NOT_UNIQUE: 'The number format would repeat numbers when its sequence restarts.',
  NUMBER_SEQUENCE_DECREASE: 'The start of a number sequence can only be raised.',
  VAT_ID_FORMAT_INVALID: 'The VAT ID does not have the expected format.',
  ASSET_NOT_FOUND: 'The asset does not exist.',
  ASSET_KIND_INVALID: 'The asset is not of a kind this field accepts.',
} as const;

/** A domain error of F05 §9.1: 422 with its own message key. */
function domainError(
  code: keyof typeof MESSAGES,
  field: string,
  details: Record<string, unknown> = {},
): ApiError {
  return new ApiError(
    { code, field, message: MESSAGES[code], messageKey: `errors.${code}`, details },
    { status: 422 },
  );
}

function invalid(field: string, reason: string, code: StandardErrorCode = 'INVALID'): ApiError {
  return new ApiError({ code, field, details: { reason } });
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

const ASSET_FIELDS = [
  ['logo_asset_id', 'image'],
  ['logo_dark_asset_id', 'image'],
  ['icon_asset_id', 'image'],
  ['email_header_asset_id', 'image'],
] as const;

/** What the API shows: never `private_metadata`; asset columns as public `ast_` ids. */
export function presentStoreSettings(row: Row, defaultLocale: string | null): StoreSettings {
  const asset = (id: string | null) => (id === null ? null : encodePublicId('ast', id));
  return {
    environment_id: encodePublicId('env', row.environment_id),
    store_name: row.store_name,
    store_description: row.store_description,
    header_text: row.header_text,
    legal_name: row.legal_name,
    legal_form: row.legal_form,
    company_registration_number: row.company_registration_number,
    registration_authority: row.registration_authority,
    share_capital_amount: row.share_capital_amount,
    share_capital_currency: row.share_capital_currency,
    vat_id: row.vat_id,
    vat_id_validation_status: row.vat_id_validation_status,
    company_identifiers: row.company_identifiers as StoreSettings['company_identifiers'],
    legal_address: row.legal_address as StoreSettings['legal_address'],
    support_email: row.support_email,
    support_phone: row.support_phone,
    support_url: row.support_url,
    support_hours: row.support_hours,
    sender_name: row.sender_name,
    reply_to_email: row.reply_to_email,
    staff_alert_extra_recipients: row.staff_alert_extra_recipients,
    timezone: row.timezone,
    default_country: row.default_country,
    default_locale: defaultLocale,
    weight_unit: row.weight_unit,
    dimension_unit: row.dimension_unit,
    week_start: row.week_start,
    fiscal_year_start_month: row.fiscal_year_start_month,
    number_formats: row.number_formats,
    non_production_number_prefix: row.non_production_number_prefix,
    logo_asset_id: asset(row.logo_asset_id),
    logo_dark_asset_id: asset(row.logo_dark_asset_id),
    icon_asset_id: asset(row.icon_asset_id),
    email_header_asset_id: asset(row.email_header_asset_id),
    brand_colors: row.brand_colors as StoreSettings['brand_colors'],
    email_font: row.email_font,
    email_footer_text: row.email_footer_text,
    social_links: row.social_links as StoreSettings['social_links'],
    storefront_url: row.storefront_url,
    default_url_templates: row.default_url_templates,
    legal_links: row.legal_links as StoreSettings['legal_links'],
    catalog_settings: row.catalog_settings,
    address_settings: row.address_settings,
    data_retention: row.data_retention,
    storefront_api_enabled: row.storefront_api_enabled,
    maintenance_message: row.maintenance_message,
    exchange_rate_settings: row.exchange_rate_settings,
    translation_settings: row.translation_settings,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
    metadata: row.metadata,
  };
}

async function loadRow(environmentId: string, lock = false): Promise<Row> {
  const query = db
    .select()
    .from(schema.storeSettings)
    .where(sql`${schema.storeSettings.environment_id} = ${environmentId}`)
    .limit(1);
  const rows = await (lock ? query.for('update') : query);
  const row = rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export function storeSettingsHandlers(deps: StoreSettingsDependencies) {
  async function assetUuid(
    field: string,
    publicId: string,
    expected: 'image' | 'document',
  ): Promise<string> {
    const id = decodePublicId('ast', publicId);
    if (!id) throw domainError('ASSET_NOT_FOUND', field);
    const asset = await deps.assets.lookup(id);
    if (!asset) throw domainError('ASSET_NOT_FOUND', field);
    if (asset.kind !== 'unverified' && asset.kind !== expected) {
      throw domainError('ASSET_KIND_INVALID', field, { expected });
    }
    return id;
  }

  async function reference(table: 'country' | 'currency', code: string, field: string) {
    const rows =
      table === 'country'
        ? await db.execute(sql`select 1 from country where code = ${code} and is_active`)
        : await db.execute(sql`select 1 from currency where code = ${code} and is_active`);
    if (rows.rows.length === 0) throw invalid(field, 'unknown', 'INVALID_REFERENCE');
  }

  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      const row = await loadRow(environment.id);
      return presentStoreSettings(row, await deps.locales.defaultLocale());
    }) satisfies OperationHandler<typeof storeSettingsGet>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await loadRow(environment.id, true);
      const { expected_version: expectedVersion, ...changes } = input;
      assertExpectedVersion(current.version, expectedVersion);

      const next: Partial<Row> = {};
      const set = <K extends keyof Row>(key: K, value: Row[K]) => {
        next[key] = value;
      };

      // Plain scalar columns: `undefined` leaves the value, `null` clears an optional one.
      const scalars = [
        'store_name',
        'store_description',
        'header_text',
        'legal_name',
        'legal_form',
        'company_registration_number',
        'registration_authority',
        'share_capital_amount',
        'share_capital_currency',
        'support_email',
        'support_phone',
        'support_url',
        'support_hours',
        'sender_name',
        'reply_to_email',
        'staff_alert_extra_recipients',
        'default_country',
        'weight_unit',
        'dimension_unit',
        'week_start',
        'fiscal_year_start_month',
        'non_production_number_prefix',
        'email_font',
        'email_footer_text',
        'storefront_url',
        'storefront_api_enabled',
        'maintenance_message',
        'company_identifiers',
      ] as const;
      for (const key of scalars) {
        const value = changes[key];
        if (value === undefined) continue;
        if (value === null && key in { store_name: 1, default_country: 1 }) {
          throw invalid(key, 'required', 'REQUIRED');
        }
        set(key, value as never);
      }

      if (changes.timezone !== undefined) {
        if (!isValidTimeZone(changes.timezone)) throw invalid('timezone', 'unknown_time_zone');
        set('timezone', changes.timezone);
      }

      if (changes.vat_id !== undefined) {
        if (changes.vat_id !== null && !VAT_ID_PATTERN.test(changes.vat_id)) {
          throw domainError('VAT_ID_FORMAT_INVALID', 'vat_id');
        }
        if (changes.vat_id !== current.vat_id) {
          set('vat_id', changes.vat_id);
          set('vat_id_validation_status', 'unvalidated');
        }
      }

      if (changes.default_country !== undefined) {
        await reference('country', changes.default_country, 'default_country');
      }
      if (changes.share_capital_currency) {
        await reference('currency', changes.share_capital_currency, 'share_capital_currency');
      }
      const capitalAmount =
        changes.share_capital_amount === undefined
          ? current.share_capital_amount
          : changes.share_capital_amount;
      const capitalCurrency =
        changes.share_capital_currency === undefined
          ? current.share_capital_currency
          : changes.share_capital_currency;
      if ((capitalAmount === null) !== (capitalCurrency === null)) {
        throw invalid(
          capitalAmount === null ? 'share_capital_amount' : 'share_capital_currency',
          'required_together',
          'REQUIRED',
        );
      }

      if (changes.legal_address !== undefined) {
        if (changes.legal_address !== null) {
          await reference(
            'country',
            changes.legal_address.country.toUpperCase(),
            'legal_address.country',
          );
          set('legal_address', {
            ...changes.legal_address,
            country: changes.legal_address.country.toUpperCase(),
          });
        } else {
          set('legal_address', null);
        }
      }

      if (changes.number_formats) {
        const merged = { ...current.number_formats };
        for (const kind of NUMBER_FORMAT_KINDS) {
          const patch = changes.number_formats[kind];
          if (!patch) continue;
          const problem = checkNumberFormat(kind, patch);
          if (problem) {
            throw domainError(problem.code, `number_formats.${kind}.format`, {
              reason: problem.reason,
            });
          }
          const before = current.number_formats[kind];
          if (patch.start !== before.start) {
            // The start can only be raised, and never to a value already handed out.
            const allocated = await deps.sequences.highestAllocated(kind);
            if (patch.start < before.start || patch.start <= allocated) {
              throw domainError('NUMBER_SEQUENCE_DECREASE', `number_formats.${kind}.start`, {
                current: Math.max(before.start, allocated + 1),
              });
            }
          }
          merged[kind] = patch;
        }
        set('number_formats', merged);
      }

      if (changes.brand_colors) {
        set('brand_colors', mergeObject(current.brand_colors, changes.brand_colors));
      }
      if (changes.social_links) set('social_links', changes.social_links);
      if (changes.catalog_settings) {
        set('catalog_settings', mergeObject(current.catalog_settings, changes.catalog_settings));
      }
      if (changes.address_settings) {
        set('address_settings', mergeObject(current.address_settings, changes.address_settings));
      }
      if (changes.legal_links) {
        const links = Object.fromEntries(
          Object.entries(mergeObject(current.legal_links, changes.legal_links)).filter(
            ([, link]) => link !== null,
          ),
        );
        for (const [key, link] of Object.entries(changes.legal_links)) {
          if (link?.type === 'asset')
            await assetUuid(`legal_links.${key}`, link.asset_id, 'document');
        }
        set('legal_links', links);
      }
      if (changes.data_retention) {
        const merged = mergeObject(current.data_retention, changes.data_retention);
        const maxima = await deps.retention.maxima();
        for (const [key, value] of Object.entries(changes.data_retention)) {
          const max = maxima[key as keyof typeof maxima];
          if (typeof value === 'number' && max !== undefined && value > max) {
            throw new ApiError({
              code: 'PLAN_LIMIT_EXCEEDED',
              field: `data_retention.${key}`,
              details: { max },
            });
          }
        }
        set('data_retention', merged);
      }

      const usage: [string, string | null][] = [];
      for (const [field, kind] of ASSET_FIELDS) {
        const value = changes[field];
        if (value === undefined) continue;
        const id = value === null ? null : await assetUuid(field, value, kind);
        set(field, id);
        usage.push([field, id]);
      }

      // Only the fields whose value really changed count: a no-op update writes nothing.
      const delta: Record<string, [unknown, unknown]> = {};
      const changed: Partial<Row> = {};
      for (const key of Object.keys(next) as (keyof Row)[]) {
        if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
          delta[key] = [current[key] ?? null, next[key] ?? null];
          Object.assign(changed, { [key]: next[key] });
        }
      }
      if (Object.keys(changed).length === 0) {
        return presentStoreSettings(current, await deps.locales.defaultLocale());
      }

      const [updated] = await db
        .update(schema.storeSettings)
        .set({
          ...changed,
          version: sql`${schema.storeSettings.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(sql`${schema.storeSettings.environment_id} = ${environment.id}`)
        .returning();
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });

      for (const [field, id] of usage) await deps.assets.recordUsage(field, id);

      const view = presentStoreSettings(updated, await deps.locales.defaultLocale());
      await emitEvent({
        type: 'store_settings.updated',
        subject: { id: environment.id },
        data: view,
        changes: delta,
        actor: { type: context.principal.actor.type as 'user', id: context.principal.actor.id },
        ...(context.via ? { actorVia: context.via } : {}),
        correlationId: context.requestId,
      });
      return view;
    }) satisfies OperationHandler<typeof storeSettingsUpdate>,

    previewNumber: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await loadRow(environment.id);
      const stored = row.number_formats[input.kind];
      const spec = { ...stored, ...(input.format === undefined ? {} : { format: input.format }) };
      const problem = checkNumberFormat(input.kind, spec);
      if (problem) {
        throw domainError(problem.code, 'format', { reason: problem.reason });
      }
      const at = input.at === undefined ? new Date() : new Date(input.at);

      let channelId: string | undefined;
      let channelCode: string | undefined;
      if (input.channel_id !== undefined) {
        channelId = decodePublicId('chn', input.channel_id);
        if (!channelId) throw invalid('channel_id', 'invalid_id');
        const code = await deps.channels.codeOf(channelId);
        if (code === null) throw new ApiError({ code: 'NOT_FOUND', field: 'channel_id' });
        channelCode = code;
      }
      if (spec.format.includes('{channel_code}') && channelCode === undefined) {
        throw invalid('channel_id', 'required_by_format', 'REQUIRED');
      }
      if (spec.scope === 'channel' && channelId === undefined) {
        throw invalid('channel_id', 'required_by_scope', 'REQUIRED');
      }

      const key = sequenceKey(spec, {
        at,
        timeZone: row.timezone,
        ...(channelId === undefined ? {} : { channelId }),
      });
      const last = await deps.sequences.lastAllocated({ kind: input.kind, ...key });
      const next = Math.max(spec.start, last + 1);
      // `{order_number}` has no value without an order: show a placeholder of the right shape.
      const rendered = renderNumber(spec.format, {
        seq: next,
        at,
        timeZone: row.timezone,
        ...(channelCode === undefined ? {} : { channelCode }),
        orderNumber: '1001',
      });
      const prefix = environment.kind === 'production' ? '' : row.non_production_number_prefix;
      return { example: `${prefix}${rendered}`, next_value: next };
    }) satisfies OperationHandler<typeof storeSettingsPreviewNumber>,
  };
}
