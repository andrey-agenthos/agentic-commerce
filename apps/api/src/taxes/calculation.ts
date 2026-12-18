// F12 §8.1, §8.5, §8.10, §9.2, §9.4 (slice F12.3): loads what the flat-rate engine needs inside the
// environment scope and binds `tax.calculate`, `tax.simulate` and `tax.estimate_display_price`.
import {
  decodePublicId,
  encodePublicId,
  type taxCalculate,
  type taxEstimateDisplayPrice,
  type taxSimulate,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import type { ChannelRow } from '../channels/present.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { channelConfigOf, loadChannel, taxConfiguration } from './channel-tax.js';
import {
  calculateFlatRates,
  estimateDisplayPrice,
  type ClassInfo,
  type EngineConfig,
  type EngineInput,
  type RateRow,
  type Territory,
} from './engine/engine.js';
import { parseDecimal } from './engine/money.js';
import { invalid } from './errors.js';
import { CustomerGroupPricingContext } from '../customers/groups.js';
import { exemptionMatcher } from './exemptions.js';
import { buyerVat, VatValidator, ViesRestRegistry } from './vat.js';
import type { TaxesDependencies } from './ports.js';

type ChannelConfigRow = Awaited<ReturnType<typeof channelConfigOf>>;
type EnvRow = Awaited<ReturnType<typeof taxConfiguration>>;

/** §8.1: the channel configuration with the country exception laid over it. */
export function effectiveEngineConfig(
  row: ChannelConfigRow,
  env: EnvRow,
  country: string,
): EngineConfig {
  const exception = row.country_exceptions.find((entry) => entry.country === country);
  return {
    charge_taxes: exception?.charge_taxes ?? row.charge_taxes,
    shipping_mode: exception?.shipping_tax_mode ?? row.shipping_tax_mode ?? env.shipping_tax_mode,
    reverse_charge: row.reverse_charge_enabled ?? env.reverse_charge_enabled,
    entered_gross: row.prices_entered_with_tax,
    display_gross: exception?.display_gross_prices ?? row.display_gross_prices,
    gross_basis: row.gross_price_basis,
    zero_rated_gross: row.zero_rated_gross_handling,
  };
}

const today = () => new Date().toISOString().slice(0, 10);

async function territoryOf(countries: readonly string[]): Promise<Territory> {
  const rows = await db
    .select({
      code: schema.country.code,
      eu: schema.country.is_eu_member,
      vat: schema.country.is_eu_vat_territory,
      excluded: schema.country.vat_excluded_subdivisions,
    })
    .from(schema.country)
    .where(inArray(schema.country.code, [...new Set(countries)]));
  const by = new Map(rows.map((row) => [row.code, row]));
  return {
    isEuMember: (code) => by.get(code)?.eu === true,
    inEuVatTerritory: (code, subdivision) => {
      const row = by.get(code);
      if (row?.vat !== true) return false;
      return subdivision === null || !row.excluded.includes(subdivision);
    },
  };
}

async function loadRates(countries: readonly string[]): Promise<RateRow[]> {
  const rows = await db
    .select()
    .from(schema.taxClassCountryRate)
    .where(inArray(schema.taxClassCountryRate.country_code, [...new Set(countries)]));
  return rows.map((row) => ({
    tax_class_id: row.tax_class_id,
    country_code: row.country_code,
    subdivision_code: row.subdivision_code,
    rate: row.rate,
    label: row.label,
    valid_from: row.valid_from,
    valid_until: row.valid_until,
  }));
}

async function loadClasses(ids: readonly string[]): Promise<Map<string, ClassInfo>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.taxClass)
    .where(inArray(schema.taxClass.id, [...new Set(ids)]));
  return new Map(
    rows.map((row) => [
      row.id,
      { id: row.id, code: row.code, name: row.name, rate_category: row.rate_category },
    ]),
  );
}

async function classIdOf(ref: string | null | undefined): Promise<string | null> {
  if (ref === null || ref === undefined) return null;
  const id = decodePublicId('txc', ref);
  const found = (
    await db
      .select({ id: schema.taxClass.id })
      .from(schema.taxClass)
      .where(
        id === undefined
          ? sql`${schema.taxClass.code} = ${ref}`
          : sql`${schema.taxClass.id} = ${id}`,
      )
      .limit(1)
  )[0];
  if (!found) throw invalid('tax_class_id', `Unknown tax class ${ref}`);
  return found.id;
}

type LineRef = {
  tax_class_id?: string | null | undefined;
  kind?: 'standard' | 'gift_card' | undefined;
};

export type Prepared = {
  channel: ChannelRow;
  strategy: ChannelConfigRow['strategy'];
  /** §8.5 `failure_policy` of the tax app path (channel, else environment). */
  failurePolicy: EnvRow['tax_app_failure_policy'];
  /** `tax_configuration.tax_app_timeout_ms`. */
  timeoutMs: number;
  engine: Omit<EngineInput, 'lines' | 'shipping' | 'trace' | 'source' | 'isEstimate' | 'now'>;
  /** The class of the line at `index` of the `lineRefs` the preparation was given. */
  classOf(index: number): ClassInfo;
  shippingClass(): ClassInfo;
};

/** Loads what one calculation needs (also F15's pipeline step 6, `checkout-taxes.ts`). */
export async function prepare(
  channelRef: string,
  address: { country?: string | undefined; country_area?: string | null | undefined },
  taxPoint: string | undefined,
  refs: { lineRefs: readonly LineRef[]; shippingRef?: string | null | undefined },
): Promise<Prepared> {
  const channel = await loadChannel(channelRef);
  const [row, env] = await Promise.all([channelConfigOf(channel), taxConfiguration()]);
  const country = address.country ?? channel.default_country;
  const config = effectiveEngineConfig(row, env, country);
  const countries = [
    country,
    channel.default_country,
    ...(env.origin_country ? [env.origin_country] : []),
  ];
  const [territory, rates, currency] = await Promise.all([
    territoryOf(countries),
    loadRates(countries),
    db
      .select({ decimals: schema.currency.decimals })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${channel.currency_code}`)
      .limit(1),
  ]);
  const explicit = await Promise.all(refs.lineRefs.map((ref) => classIdOf(ref.tax_class_id)));
  const shippingExplicit = await classIdOf(refs.shippingRef);
  const wanted = [
    ...explicit,
    shippingExplicit,
    env.default_tax_class_id,
    env.default_shipping_tax_class_id,
    env.gift_card_tax_class_id,
  ].filter((id): id is string => id !== null);
  const classes = await loadClasses(wanted);
  const fallback: ClassInfo = {
    id: null,
    code: 'none',
    name: 'None',
    rate_category: 'standard',
  };
  const byId = (id: string | null) => (id === null ? undefined : classes.get(id));
  return {
    channel,
    strategy: row.strategy,
    failurePolicy: row.tax_app_failure_policy ?? env.tax_app_failure_policy,
    timeoutMs: env.tax_app_timeout_ms,
    engine: {
      currency: channel.currency_code,
      decimals: currency[0]?.decimals ?? 2,
      channelDefaultCountry: channel.default_country,
      address: { country, country_area: address.country_area ?? null },
      taxPoint: taxPoint ?? today(),
      config,
      env: {
        origin_country: env.origin_country,
        origin_subdivision: env.origin_subdivision,
        eu_rate_basis: env.eu_rate_basis,
        missing_rate_policy: env.missing_rate_policy,
        registered_countries: env.vat_registrations.map((entry) => entry.country),
      },
      territory,
      rates,
    },
    classOf: (index) => {
      const chosen = byId(explicit[index] ?? null);
      if (chosen) return chosen;
      if (refs.lineRefs[index]?.kind === 'gift_card') {
        return byId(env.gift_card_tax_class_id) ?? byId(env.default_tax_class_id) ?? fallback;
      }
      return byId(env.default_tax_class_id) ?? fallback;
    },
    shippingClass: () =>
      byId(shippingExplicit) ??
      byId(env.default_shipping_tax_class_id) ??
      byId(env.default_tax_class_id) ??
      fallback,
  };
}

const money = (value: string, field: string): bigint => {
  try {
    return parseDecimal(value);
  } catch {
    throw invalid(field, `Not an amount: ${value}`);
  }
};

export type DisplayPrice = ReturnType<typeof estimateDisplayPrice>;

/**
 * §8.10 for the storefront price of F12.9: the display amounts of several amounts (4-decimal
 * units) in one channel, each with its tax class (raw uuid; null = the default class). Flat rates
 * only, flagged `is_estimate`; `country` defaults to the channel's country.
 */
export async function estimateDisplayPrices(
  channelId: string,
  country: string | undefined,
  items: readonly { amount: bigint; tax_class_id: string | null; gift_card: boolean }[],
): Promise<DisplayPrice[]> {
  if (items.length === 0) return [];
  const prepared = await prepare(encodePublicId('chn', channelId), { country }, undefined, {
    lineRefs: items.map((item) => ({
      tax_class_id: item.tax_class_id === null ? null : encodePublicId('txc', item.tax_class_id),
      kind: item.gift_card ? ('gift_card' as const) : ('standard' as const),
    })),
  });
  return items.map((item, index) =>
    estimateDisplayPrice(prepared.engine, prepared.classOf(index), item.amount),
  );
}

export function calculationHandlers(deps: TaxesDependencies) {
  const validator = new VatValidator(deps.vat ?? new ViesRestRegistry());
  type Calculation = Parameters<OperationHandler<typeof taxCalculate>>[0];

  async function run(input: Calculation, trace: boolean) {
    const prepared = await prepare(input.channel_id, input.address, input.tax_point_date, {
      lineRefs: input.lines,
      shippingRef: input.shipping?.tax_class_id,
    });
    const isEstimate = input.purpose === 'estimate';
    const customerId =
      input.customer_id === undefined ? null : (decodePublicId('cus', input.customer_id) ?? null);
    if (input.customer_id !== undefined && customerId === null) {
      throw invalid('customer_id', 'Not a customer id.');
    }
    // F12.5 BR-F12-30: the customer's (and its groups') exemptions for the destination.
    const exemptions = await exemptionMatcher(
      customerId,
      deps.customers ?? new CustomerGroupPricingContext(),
      prepared.engine.address,
      input.tax_point_date ?? new Date().toISOString().slice(0, 10),
    );
    // F12.4 BR-F12-21: a valid buyer VAT ID of the destination allows reverse charge.
    const vat = await buyerVat(validator, input.vat_id, prepared.engine, {
      subject: 'calculation',
    });
    // F12.6 adds the tax app path; until then a channel set to `tax_app` falls back to flat rates.
    const usesApp = prepared.strategy === 'tax_app';
    const result = calculateFlatRates({
      ...prepared.engine,
      lines: input.lines.map((line, index) => ({
        id: line.id,
        quantity: line.quantity,
        total: money(line.total, `lines[${String(index)}].total`),
        taxClass: prepared.classOf(index),
        isShippingRequired: line.is_shipping_required ?? true,
      })),
      shipping: input.shipping
        ? {
            total: money(input.shipping.total, 'shipping.total'),
            taxClass: prepared.shippingClass(),
          }
        : null,
      exemptionFor: exemptions.exemptionFor,
      buyerVatValidFor: vat.validFor,
      buyerVatEvidence: vat.evidence,
      isEstimate,
      source: usesApp ? 'fallback_flat_rates' : 'flat_rates',
      trace,
      now: new Date(),
    });
    if (usesApp) {
      result.warnings.push({ code: 'TAX_APP_NOT_AVAILABLE', details: {} });
    }
    return result;
  }

  const calculate: OperationHandler<typeof taxCalculate> = (input) =>
    run(input, input.trace === true);

  const simulate: OperationHandler<typeof taxSimulate> = async (input) => {
    const variants = input.lines.flatMap((line) => (line.variant_id ? [line.variant_id] : []));
    const resolved: Map<string, string> =
      variants.length > 0 ? await deps.classes.forVariants(variants) : new Map<string, string>();
    return run(
      {
        channel_id: input.channel_id,
        address: input.address,
        lines: input.lines.map((line, index) => ({
          id: `line_${String(index + 1)}`,
          tax_class_id:
            line.tax_class_id ?? (line.variant_id ? (resolved.get(line.variant_id) ?? null) : null),
          ...(line.kind ? { kind: line.kind } : {}),
          quantity: line.quantity,
          total: line.total,
        })),
        ...(input.shipping ? { shipping: input.shipping } : {}),
        ...(input.tax_point_date ? { tax_point_date: input.tax_point_date } : {}),
        purpose: 'calculation',
      },
      true,
    );
  };

  const estimate: OperationHandler<typeof taxEstimateDisplayPrice> = async (input) => {
    const prepared = await prepare(input.channel_id, { country: input.country }, undefined, {
      lineRefs: input.items,
    });
    return {
      items: input.items.map((item, index) =>
        estimateDisplayPrice(
          prepared.engine,
          prepared.classOf(index),
          money(item.amount, `items[${String(index)}].amount`),
        ),
      ),
    };
  };

  return { calculate, simulate, estimate };
}
