import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  type ChannelTaxConfig,
  type CountryExceptionInput,
  type channelTaxConfigGet,
  type channelTaxConfigUpdate,
  type taxAppListAvailable,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type {
  ChannelSettingsProvider,
  ProviderDefaultsContext,
  SettingsValues,
} from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { invalid, taxError } from './errors.js';
import type { TaxesDependencies, TaxProviders } from './ports.js';

type Row = typeof schema.channelTaxConfig.$inferSelect;
type Insert = typeof schema.channelTaxConfig.$inferInsert;

/** §8.9: markets whose retail prices include VAT/GST, besides the EU member states. */
export const GROSS_PRICE_COUNTRIES: readonly string[] = [
  'GB',
  'NO',
  'CH',
  'IS',
  'AU',
  'NZ',
  'ZA',
  'JP',
  // Western Balkans: the first merchant sells in BiH with gross prices (90 §K2).
  'BA',
  'RS',
  'ME',
  'MK',
  'AL',
  'XK',
];

const iso = (value: Date | string) => new Date(value).toISOString();

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function actorOf(context: OperationContext) {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
}

/** `app_…`/`icn_…` public id or a bare uuid; the column is a uuid. */
function providerUuid(prefix: string, value: string): string | null {
  const decoded = decodePublicId(prefix, value);
  if (decoded !== undefined) return decoded;
  return /^[0-9a-f-]{36}$/.test(value) ? value : null;
}

/** §8.9 `defaults_for`. */
export async function channelTaxDefaults(
  context: Pick<ProviderDefaultsContext, 'channelType' | 'defaultCountry'>,
): Promise<SettingsValues> {
  const found = await db
    .select({ eu: schema.country.is_eu_member })
    .from(schema.country)
    .where(sql`${schema.country.code} = ${context.defaultCountry}`);
  const gross =
    (found[0]?.eu === true || GROSS_PRICE_COUNTRIES.includes(context.defaultCountry)) &&
    context.channelType !== 'b2b';
  return {
    charge_taxes: true,
    prices_entered_with_tax: gross,
    display_gross_prices: gross,
    gross_price_basis: 'stable_gross',
    zero_rated_gross_handling: 'remove_reference_tax',
    strategy: 'flat_rates',
    tax_app_id: null,
    tax_integration_connection_id: null,
    country_exceptions: [],
  };
}

export async function taxConfiguration() {
  const row = (await db.select().from(schema.taxConfiguration).limit(1))[0];
  if (row) return row;
  const { provisionTaxes } = await import('./provisioning.js');
  await provisionTaxes();
  const seeded = (await db.select().from(schema.taxConfiguration).limit(1))[0];
  if (!seeded)
    throw new ApiError({ code: 'NOT_FOUND', details: { resource: 'tax_configuration' } });
  return seeded;
}

/** Checks a whole configuration (BR-F12-11, §5.4.1); throws the first problem. */
export async function validateChannelTaxConfig(
  cfg: Pick<
    Row,
    'strategy' | 'tax_app_id' | 'tax_integration_connection_id' | 'country_exceptions'
  >,
  providers: TaxProviders,
): Promise<void> {
  const own = [cfg.tax_app_id, cfg.tax_integration_connection_id].filter((id) => id !== null);
  if (own.length > 1) throw taxError('TAX_PROVIDER_INVALID', 'tax_app_id');
  if (cfg.strategy === 'tax_app') {
    if (own.length === 0) throw taxError('TAX_PROVIDER_REQUIRED', 'tax_app_id');
  }
  if (cfg.tax_app_id && !(await providers.isUsable('app', cfg.tax_app_id))) {
    throw taxError('TAX_PROVIDER_INVALID', 'tax_app_id');
  }
  if (
    cfg.tax_integration_connection_id &&
    !(await providers.isUsable('connection', cfg.tax_integration_connection_id))
  ) {
    throw taxError('TAX_PROVIDER_INVALID', 'tax_integration_connection_id');
  }
  const exceptions = cfg.country_exceptions;
  const countries = exceptions.map((entry) => entry.country);
  const duplicate = countries.find((code, index) => countries.indexOf(code) !== index);
  if (duplicate !== undefined) {
    throw taxError('COUNTRY_EXCEPTION_DUPLICATE', 'country_exceptions', { country: duplicate });
  }
  if (countries.length > 0) {
    const known = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(inArray(schema.country.code, countries));
    const set = new Set(known.map((row) => row.code));
    const missing = countries.filter((code) => !set.has(code));
    if (missing.length > 0) {
      throw new ApiError({
        code: 'INVALID_REFERENCE',
        field: 'country_exceptions',
        details: { countries: missing },
      });
    }
  }
  for (const [index, entry] of exceptions.entries()) {
    const ids = [entry.tax_app_id, entry.tax_integration_connection_id].filter(
      (id) => id !== undefined && id !== null,
    );
    if (ids.length > 1) {
      throw taxError('TAX_PROVIDER_INVALID', `country_exceptions[${String(index)}]`);
    }
    if (entry.strategy === 'tax_app' && ids.length === 0 && own.length === 0) {
      throw taxError('TAX_PROVIDER_REQUIRED', `country_exceptions[${String(index)}]`);
    }
  }
}

function present(row: Row): ChannelTaxConfig {
  return {
    channel_id: encodePublicId('chn', row.channel_id),
    charge_taxes: row.charge_taxes,
    prices_entered_with_tax: row.prices_entered_with_tax,
    display_gross_prices: row.display_gross_prices,
    gross_price_basis: row.gross_price_basis,
    zero_rated_gross_handling: row.zero_rated_gross_handling,
    strategy: row.strategy,
    tax_app_id: row.tax_app_id ? encodePublicId('app', row.tax_app_id) : null,
    tax_integration_connection_id: row.tax_integration_connection_id
      ? encodePublicId('icn', row.tax_integration_connection_id)
      : null,
    tax_app_failure_policy: row.tax_app_failure_policy,
    shipping_tax_mode: row.shipping_tax_mode,
    reverse_charge_enabled: row.reverse_charge_enabled,
    country_exceptions: row.country_exceptions,
    version: row.version,
    updated_at: iso(row.updated_at),
  };
}

async function insertDefaults(channel: ChannelRow, overrides: SettingsValues = {}): Promise<Row> {
  const defaults = await channelTaxDefaults({
    channelType: channel.channel_type,
    defaultCountry: channel.default_country,
  });
  const values = { ...defaults, ...overrides } as Record<string, unknown>;
  const insert: Insert = {
    channel_id: channel.id,
    charge_taxes: values['charge_taxes'] as boolean,
    prices_entered_with_tax: values['prices_entered_with_tax'] as boolean,
    display_gross_prices:
      (values['display_gross_prices'] as boolean | undefined) ??
      (values['prices_entered_with_tax'] as boolean),
    gross_price_basis: values['gross_price_basis'] as Insert['gross_price_basis'],
    zero_rated_gross_handling: values[
      'zero_rated_gross_handling'
    ] as Insert['zero_rated_gross_handling'],
    strategy: values['strategy'] as Insert['strategy'],
    tax_app_id: (values['tax_app_id'] as string | null | undefined) ?? null,
    tax_integration_connection_id:
      (values['tax_integration_connection_id'] as string | null | undefined) ?? null,
    tax_app_failure_policy:
      (values['tax_app_failure_policy'] as Insert['tax_app_failure_policy']) ?? null,
    shipping_tax_mode: (values['shipping_tax_mode'] as Insert['shipping_tax_mode']) ?? null,
    reverse_charge_enabled:
      (values['reverse_charge_enabled'] as boolean | null | undefined) ?? null,
    country_exceptions: (values['country_exceptions'] as CountryExceptionInput[] | undefined) ?? [],
    created_by_type: 'system',
    updated_by_type: 'system',
  };
  const [row] = await db
    .insert(schema.channelTaxConfig)
    .values(insert)
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  return (
    await db
      .select()
      .from(schema.channelTaxConfig)
      .where(sql`${schema.channelTaxConfig.channel_id} = ${channel.id}`)
  )[0] as Row;
}

/** F05 §8.3 provider of the 1:1 `channel_tax_config` row (F12 §8.9). */
export class ChannelTaxSettingsProvider implements ChannelSettingsProvider {
  readonly table = 'channel_tax_config';
  readonly module = 'F12';
  readonly isOneToOne = true;

  constructor(private readonly deps: Pick<TaxesDependencies, 'providers'>) {}

  defaultsFor(context: ProviderDefaultsContext): Promise<SettingsValues> {
    return channelTaxDefaults(context);
  }

  async create(channel: ChannelRow, values: SettingsValues): Promise<void> {
    const merged = { ...values };
    const exceptions = (merged['country_exceptions'] as CountryExceptionInput[] | undefined) ?? [];
    const ids = {
      tax_app_id: (merged['tax_app_id'] as string | null | undefined) ?? null,
      tax_integration_connection_id:
        (merged['tax_integration_connection_id'] as string | null | undefined) ?? null,
    };
    const app = ids.tax_app_id === null ? null : providerUuid('app', ids.tax_app_id);
    const connection =
      ids.tax_integration_connection_id === null
        ? null
        : providerUuid('icn', ids.tax_integration_connection_id);
    await validateChannelTaxConfig(
      {
        strategy: (merged['strategy'] as Row['strategy'] | undefined) ?? 'flat_rates',
        tax_app_id: app,
        tax_integration_connection_id: connection,
        country_exceptions: exceptions,
      },
      this.deps.providers,
    );
    await insertDefaults(channel, {
      ...merged,
      tax_app_id: app,
      tax_integration_connection_id: connection,
    });
  }

  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    const row = (
      await db
        .select()
        .from(schema.channelTaxConfig)
        .where(sql`${schema.channelTaxConfig.channel_id} = ${source.id}`)
    )[0];
    if (!row) return;
    // A tax app that does not exist in the target environment falls back to flat rates (§8.9).
    const usable = row.tax_app_id
      ? await this.deps.providers.isUsable('app', row.tax_app_id)
      : row.tax_integration_connection_id
        ? await this.deps.providers.isUsable('connection', row.tax_integration_connection_id)
        : true;
    await db
      .insert(schema.channelTaxConfig)
      .values({
        channel_id: target.id,
        charge_taxes: row.charge_taxes,
        prices_entered_with_tax: row.prices_entered_with_tax,
        display_gross_prices: row.display_gross_prices,
        gross_price_basis: row.gross_price_basis,
        zero_rated_gross_handling: row.zero_rated_gross_handling,
        strategy: usable ? row.strategy : 'flat_rates',
        tax_app_id: usable ? row.tax_app_id : null,
        tax_integration_connection_id: usable ? row.tax_integration_connection_id : null,
        tax_app_failure_policy: row.tax_app_failure_policy,
        shipping_tax_mode: row.shipping_tax_mode,
        reverse_charge_enabled: row.reverse_charge_enabled,
        country_exceptions: row.country_exceptions,
        metadata: row.metadata,
      })
      .onConflictDoNothing();
  }

  async reference(channelId: string): Promise<string | null> {
    const row = await db
      .select({ id: schema.channelTaxConfig.channel_id })
      .from(schema.channelTaxConfig)
      .where(sql`${schema.channelTaxConfig.channel_id} = ${channelId}`);
    return row[0] ? encodePublicId('chn', row[0].id) : null;
  }

  async readiness(channel: ChannelRow) {
    const fix = `/settings/channels/${encodePublicId('chn', channel.id)}?tab=taxes`;
    const row =
      (
        await db
          .select()
          .from(schema.channelTaxConfig)
          .where(sql`${schema.channelTaxConfig.channel_id} = ${channel.id}`)
      )[0] ?? (await insertDefaults(channel));
    const env = await taxConfiguration();
    const checks: {
      key: string;
      level: 'blocking' | 'warning' | 'ok';
      message: string;
      fix_link: string | null;
    }[] = [];
    const countries = (
      await db
        .select({ code: schema.channelCountry.country_code })
        .from(schema.channelCountry)
        .where(sql`${schema.channelCountry.channel_id} = ${channel.id}`)
    ).map((entry) => entry.code);

    if (row.strategy === 'tax_app') {
      const provider = row.tax_app_id
        ? await this.deps.providers.isUsable('app', row.tax_app_id)
        : row.tax_integration_connection_id
          ? await this.deps.providers.isUsable('connection', row.tax_integration_connection_id)
          : false;
      checks.push({
        key: 'tax.provider',
        level: provider ? 'ok' : 'blocking',
        message: provider
          ? 'The tax app is active.'
          : 'Taxes are calculated by an app, but no active tax app or connection is selected.',
        fix_link: fix,
      });
    }

    if (row.charge_taxes && env.missing_rate_policy === 'zero' && countries.length > 0) {
      const withRates = await db
        .select({ code: schema.taxClassCountryRate.country_code })
        .from(schema.taxClassCountryRate)
        .where(
          sql`${inArray(schema.taxClassCountryRate.country_code, countries)}
              and (${schema.taxClassCountryRate.tax_class_id} is null
                   or ${schema.taxClassCountryRate.tax_class_id} is not distinct from ${env.default_tax_class_id})`,
        );
      const covered = new Set(withRates.map((entry) => entry.code));
      const missing = countries.filter((code) => !covered.has(code)).sort();
      checks.push({
        key: 'tax.rates',
        level: missing.length === 0 ? 'ok' : 'warning',
        message:
          missing.length === 0
            ? 'Every country of the channel has a tax rate.'
            : `No tax rates for: ${missing.join(', ')}.`,
        fix_link: '/settings/taxes?tab=rates',
      });
    }

    if (
      row.charge_taxes &&
      env.origin_country &&
      !env.oss_registered &&
      env.eu_rate_basis === 'destination'
    ) {
      const eu = await db
        .select({ code: schema.country.code })
        .from(schema.country)
        .where(
          sql`${schema.country.is_eu_member} and ${inArray(schema.country.code, [env.origin_country, ...countries])}`,
        );
      const members = new Set(eu.map((entry) => entry.code));
      const crossBorder = countries.some(
        (code) => members.has(code) && code !== env.origin_country,
      );
      if (members.has(env.origin_country) && crossBorder) {
        checks.push({
          key: 'tax.oss',
          level: 'warning',
          message: 'Register for OSS or switch to origin rates.',
          fix_link: '/settings/taxes?tab=rates',
        });
      }
    }
    return checks;
  }
}

export async function loadChannel(ref: string): Promise<ChannelRow> {
  const id = decodePublicId('chn', ref);
  const row = (
    await db
      .select()
      .from(schema.channel)
      .where(
        id === undefined ? sql`${schema.channel.slug} = ${ref}` : sql`${schema.channel.id} = ${id}`,
      )
      .limit(1)
  )[0];
  if (!row)
    throw new ApiError({
      code: 'NOT_FOUND',
      field: 'channel_id',
      details: { resource: 'channel' },
    });
  return row;
}

export async function channelConfigOf(channel: ChannelRow, lock = false): Promise<Row> {
  const query = db
    .select()
    .from(schema.channelTaxConfig)
    .where(sql`${schema.channelTaxConfig.channel_id} = ${channel.id}`)
    .limit(1);
  const row = (await (lock ? query.for('update') : query))[0];
  // A channel created before F12.2 shipped gets its row on first use.
  return row ?? insertDefaults(channel);
}

/**
 * F12 `prices_entered_with_tax` of a channel (raw uuid), or null when the channel has no tax
 * configuration yet: for modules that snapshot prices (F15 → F18 order creation).
 */
export async function channelPricesEnteredWithTax(channelId: string): Promise<boolean | null> {
  const [row] = await db
    .select({ prices_entered_with_tax: schema.channelTaxConfig.prices_entered_with_tax })
    .from(schema.channelTaxConfig)
    .where(sql`${schema.channelTaxConfig.channel_id} = ${channelId}`)
    .limit(1);
  return row?.prices_entered_with_tax ?? null;
}

export function channelTaxHandlers(deps: TaxesDependencies) {
  async function effective(row: Row, channel: ChannelRow) {
    const env = await taxConfiguration();
    const countries = (
      await db
        .select({ code: schema.channelCountry.country_code })
        .from(schema.channelCountry)
        .where(sql`${schema.channelCountry.channel_id} = ${channel.id}`)
        .orderBy(schema.channelCountry.sort_order, schema.channelCountry.country_code)
    ).map((entry) => entry.code);
    const today = new Date().toISOString().slice(0, 10);
    const rates =
      countries.length === 0
        ? []
        : await db
            .select()
            .from(schema.taxClassCountryRate)
            .where(
              sql`${inArray(schema.taxClassCountryRate.country_code, countries)}
                  and ${schema.taxClassCountryRate.subdivision_code} is null
                  and (${schema.taxClassCountryRate.valid_from} is null or ${schema.taxClassCountryRate.valid_from} <= ${today}::date)
                  and (${schema.taxClassCountryRate.valid_until} is null or ${schema.taxClassCountryRate.valid_until} >= ${today}::date)`,
            );
    return countries.map((country) => {
      const exception = row.country_exceptions.find((entry) => entry.country === country);
      const rate =
        rates.find(
          (entry) =>
            entry.country_code === country && entry.tax_class_id === env.default_tax_class_id,
        ) ?? rates.find((entry) => entry.country_code === country && entry.tax_class_id === null);
      return {
        country,
        charge_taxes: exception?.charge_taxes ?? row.charge_taxes,
        strategy: exception?.strategy ?? row.strategy,
        display_gross_prices: exception?.display_gross_prices ?? row.display_gross_prices,
        shipping_tax_mode:
          exception?.shipping_tax_mode ?? row.shipping_tax_mode ?? env.shipping_tax_mode,
        tax_app_failure_policy:
          exception?.tax_app_failure_policy ??
          row.tax_app_failure_policy ??
          env.tax_app_failure_policy,
        reverse_charge_enabled: row.reverse_charge_enabled ?? env.reverse_charge_enabled,
        standard_rate: rate?.rate ?? null,
        has_exception: exception !== undefined,
      };
    });
  }

  const get: OperationHandler<typeof channelTaxConfigGet> = async (input) => {
    const channel = await loadChannel(input.channel_id);
    const row = await channelConfigOf(channel);
    return { ...present(row), effective_by_country: await effective(row, channel) };
  };

  const update: OperationHandler<typeof channelTaxConfigUpdate> = async (input, context) => {
    const channel = await loadChannel(input.channel_id);
    const current = await channelConfigOf(channel, true);
    assertExpectedVersion(current.version, input.expected_version);
    const patch: Partial<Insert> = {};
    const changed: string[] = [];
    const set = <K extends keyof Insert>(key: K, value: Insert[K] | undefined) => {
      if (value === undefined) return;
      if (JSON.stringify(current[key]) === JSON.stringify(value)) return;
      patch[key] = value;
      changed.push(key);
    };
    set('charge_taxes', input.charge_taxes);
    set('prices_entered_with_tax', input.prices_entered_with_tax);
    set('display_gross_prices', input.display_gross_prices);
    set('gross_price_basis', input.gross_price_basis);
    set('zero_rated_gross_handling', input.zero_rated_gross_handling);
    set('strategy', input.strategy);
    set('tax_app_failure_policy', input.tax_app_failure_policy);
    set('shipping_tax_mode', input.shipping_tax_mode);
    set('reverse_charge_enabled', input.reverse_charge_enabled);
    set('country_exceptions', input.country_exceptions);
    if (input.tax_app_id !== undefined) {
      const id = input.tax_app_id === null ? null : providerUuid('app', input.tax_app_id);
      if (input.tax_app_id !== null && id === null)
        throw taxError('TAX_PROVIDER_INVALID', 'tax_app_id');
      set('tax_app_id', id);
      // The two providers exclude each other.
      if (id !== null && input.tax_integration_connection_id === undefined) {
        set('tax_integration_connection_id', null);
      }
    }
    if (input.tax_integration_connection_id !== undefined) {
      const id =
        input.tax_integration_connection_id === null
          ? null
          : providerUuid('icn', input.tax_integration_connection_id);
      if (input.tax_integration_connection_id !== null && id === null) {
        throw taxError('TAX_PROVIDER_INVALID', 'tax_integration_connection_id');
      }
      set('tax_integration_connection_id', id);
      if (id !== null && input.tax_app_id === undefined) set('tax_app_id', null);
    }
    const next = { ...current, ...patch } as Row;
    await validateChannelTaxConfig(next, deps.providers);

    let bulkOperationId: string | null = null;
    if (patch.prices_entered_with_tax !== undefined) {
      const listings = await deps.listings.count(channel.id);
      if (listings > 0) {
        if (input.price_conversion === undefined) {
          throw taxError('PRICE_CONVERSION_REQUIRED', 'price_conversion', { listings });
        }
        bulkOperationId = await deps.conversion.convert({
          channelId: channel.id,
          toGross: next.prices_entered_with_tax,
          mode: input.price_conversion,
        });
      }
    }
    if (changed.length === 0) {
      return { ...present(current), bulk_operation_id: null };
    }
    const actor = actorOf(context);
    const [saved] = await db
      .update(schema.channelTaxConfig)
      .set({
        ...patch,
        version: sql`${schema.channelTaxConfig.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.channelTaxConfig.channel_id} = ${channel.id}`)
      .returning();
    const row = saved as Row;
    await emitEvent({
      type: 'channel_tax_config.updated',
      subject: { id: channel.id },
      channelId: channel.id,
      data: { channel_id: encodePublicId('chn', channel.id), changes: changed },
      actor,
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
    const environment = environmentOf(context);
    await deps.audit.write({
      operation: 'channel_tax_config.update',
      action: 'update',
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'channel_tax_config', id: channel.id, display: channel.name },
      actor: context.principal.actor,
      before: { ...current },
      after: { ...row },
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
    return { ...present(row), bulk_operation_id: bulkOperationId };
  };

  const availableApps: OperationHandler<typeof taxAppListAvailable> = async () => ({
    items: await deps.providers.list(),
  });

  return { get, update, availableApps };
}

export { invalid };
