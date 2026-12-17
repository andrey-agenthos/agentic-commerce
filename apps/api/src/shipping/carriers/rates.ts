import {
  CarrierAdapterRatesSchema,
  CarrierRateQuoteSchema,
  carrierQuoteRates,
  decodePublicId,
  encodePublicId,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EventContext } from '../../attributes/support.js';
import type { ExchangeRateLookup } from '../../price-lists/ports.js';
import { packFor, unitsOf, type Destination, type MethodCfg, type Profile } from '../engine.js';
import { divRoundHalfUp, ONE } from '../money.js';
import type { CarrierRuntime } from './runtime.js';

// F17 §8.8 live carrier rates (slice F17.8): the parcels of the cart per `package_strategy`, the
// rate request, the quote cache per request hash (BR-F17-23), the adapter call through the
// account's breaker with the method's `timeout_ms`, the quote of the method's service (or the
// cheapest) and the conversion into the channel currency (BR-F17-25).

type AccountRow = schema.CarrierAccountRow;

/** One parcel as carriers take it (grams, mm; sides only when known). */
export type RateParcel = {
  weight_grams: number;
  length_mm?: number;
  width_mm?: number;
  height_mm?: number;
};

export type LiveRate = {
  /** In the channel currency, 4-decimal units (before markup and rounding). */
  amount: bigint;
  service_code: string;
  /** The carrier's own amount and currency. */
  carrier_amount: string;
  carrier_currency: string;
  transit_days_min: number | null;
  transit_days_max: number | null;
  estimated_delivery_on: string | null;
  reference: string | null;
  expires_at: Date | null;
  cached: boolean;
};

export type LiveRateResult =
  | { ok: true; rate: LiveRate }
  | {
      ok: false;
      /** `circuit_open`, `timeout`, `no_rate`, `no_origin`, `currency_mismatch`, `no_exchange_rate`, … */
      reason: string;
      /** `rate_currency_mismatch = hide_method`: hidden, no fallback. */
      hide: boolean;
    };

export type LiveRateInput = {
  account: AccountRow;
  method: MethodCfg;
  serviceCode: string | null;
  profile: Profile;
  origin: Record<string, unknown> | null;
  destination: Destination;
  /** Channel currency and its decimals; the declared value is the cart subtotal in it. */
  currency: string;
  decimals: number;
  shipDate: string | null;
  now: Date;
  context: EventContext;
};

/** §5.5.1 defaults. */
export const DEFAULT_RATE_TIMEOUT_MS = 4000;
const CACHE_LIMIT = 5000;

const units = (value: bigint) => Number(value) / Number(ONE);
const unitsText = (value: bigint) => {
  const whole = value / ONE;
  const fraction = (value % ONE).toString().padStart(4, '0');
  return `${whole.toString()}.${fraction}`;
};

/** `amount × rate` for a decimal rate of any precision, rounded half up to 4-decimal units. */
export function convertAmount(amount: bigint, rate: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (!match) throw new Error(`Not a decimal rate: ${rate}`);
  const fraction = match[2] ?? '';
  const scaled = BigInt(`${match[1] ?? '0'}${fraction}`);
  return divRoundHalfUp(amount * scaled, 10n ** BigInt(fraction.length));
}

function sidesOf(sides: readonly bigint[] | null): Omit<RateParcel, 'weight_grams'> {
  if (!sides) return {};
  const [length, width, height] = sides;
  if (length === undefined || width === undefined || height === undefined) return {};
  return { length_mm: units(length), width_mm: units(width), height_mm: units(height) };
}

/** §8.8 `parcels` per `rate_config.package_strategy`: the packing (§8.7), one default package, or one per unit. */
export function rateParcels(
  method: MethodCfg,
  profile: Profile,
  account: Pick<AccountRow, 'services'>,
  serviceCode: string | null,
): RateParcel[] {
  const strategy = method.rate_config['package_strategy'] ?? 'pack';
  if (strategy === 'per_item') {
    return unitsOf(profile).map((unit) => ({
      weight_grams: units(unit.weight),
      ...sidesOf(unit.dims),
    }));
  }
  if (strategy === 'single_default_package') {
    const service = account.services.find((entry) => entry.code === serviceCode);
    const wanted = service?.default_package_id
      ? decodePublicId('pkg', service.default_package_id)
      : undefined;
    const box =
      profile.packages.find((entry) => entry.id === wanted) ??
      profile.packages.find((entry) => entry.is_default) ??
      null;
    return [
      {
        weight_grams: units(profile.actual_weight + (box?.tare ?? 0n)),
        ...sidesOf(box?.outer ?? null),
      },
    ];
  }
  const packing = packFor(method, profile);
  if (!packing.ok) return [{ weight_grams: units(profile.actual_weight) }];
  return packing.parcels.map((parcel) => ({
    weight_grams: units(parcel.gross_weight),
    ...sidesOf(parcel.outer),
  }));
}

type Quote = z.output<typeof CarrierRateQuoteSchema>;

/** F24 `get_rates` rates in the §9.8 quote shape. */
function fromAdapter(output: unknown): Quote[] | null {
  const parsed = CarrierAdapterRatesSchema.safeParse(output);
  if (!parsed.success) return null;
  return parsed.data.rates.map((rate) => ({
    service_code: rate.service_code,
    amount: rate.amount.amount,
    currency: rate.amount.currency,
    transit_days_min: rate.estimated_days?.min ?? null,
    transit_days_max: rate.estimated_days?.max ?? rate.estimated_days?.min ?? null,
    estimated_delivery_on: rate.delivery_date ?? null,
    rate_reference: rate.carrier_reference ?? null,
    expires_at: rate.expires_at ?? null,
  }));
}

function fromApp(output: unknown): Quote[] | null {
  const parsed = z.array(CarrierRateQuoteSchema).safeParse(output);
  return parsed.success ? parsed.data : null;
}

/** The quotes of a `get_rates` answer (connector) or `carrier.quote_rates` answer (app); null when invalid. */
export function quotesOf(account: Pick<AccountRow, 'app_id'>, output: unknown): Quote[] | null {
  return account.app_id === null ? fromAdapter(output) : fromApp(output);
}

/** The quote of the method's service, or the cheapest when the method names none. */
function pick(quotes: readonly Quote[], serviceCode: string | null): Quote | undefined {
  if (serviceCode !== null) return quotes.find((quote) => quote.service_code === serviceCode);
  return [...quotes].sort((a, b) => Number(a.amount) - Number(b.amount))[0];
}

type CacheEntry = { quotes: Quote[]; expiresAt: number };

export class LiveRates {
  readonly #cache = new Map<string, CacheEntry>();

  constructor(
    private readonly runtime: CarrierRuntime,
    private readonly exchangeRates: ExchangeRateLookup,
  ) {}

  /** Forgets the cached quotes (tests, and a changed carrier account). */
  clear(): void {
    this.#cache.clear();
  }

  /** §8.8 `live_rate`: a cached or fresh quote in the channel currency. */
  async quote(input: LiveRateInput): Promise<LiveRateResult> {
    const fail = (reason: string, hide = false): LiveRateResult => ({ ok: false, reason, hide });
    const { account, method } = input;
    if (!account.is_active || !account.capabilities.rates) return fail('account_unavailable');
    if (input.origin === null) return fail('no_origin');
    const config = method.rate_config;
    const parcels = rateParcels(method, input.profile, account, input.serviceCode);
    const destination = {
      country: input.destination.country,
      ...(input.destination.country_area ? { country_area: input.destination.country_area } : {}),
      ...(input.destination.postal_code ? { postal_code: input.destination.postal_code } : {}),
    };
    const declared = { amount: unitsText(input.profile.subtotal), currency: input.currency };
    const request =
      account.app_id === null
        ? {
            ship_from: input.origin,
            ship_to: destination,
            packages: parcels,
            declared_value: declared,
            ...(input.serviceCode !== null ? { services: [input.serviceCode] } : {}),
            ...(input.shipDate !== null ? { ship_date: input.shipDate } : {}),
          }
        : {
            carrier_account_id: encodePublicId('cra', account.id),
            mode: account.mode,
            service_codes: input.serviceCode !== null ? [input.serviceCode] : [],
            origin: input.origin,
            destination,
            parcels,
            declared_value: declared,
            cod: false,
            ship_date: input.shipDate,
            currency_hint: input.currency,
          };
    // BR-F17-23: one call per (account, request, currency) within the TTL.
    const key = createHash('sha256')
      .update(JSON.stringify([account.id, request, input.currency]))
      .digest('hex');
    const ttlSeconds =
      typeof config['cache_ttl_seconds'] === 'number'
        ? config['cache_ttl_seconds']
        : account.rate_cache_ttl_seconds;
    const now = input.now.getTime();
    let entry = this.#cache.get(key);
    let cached = true;
    if (!entry || entry.expiresAt <= now) {
      cached = false;
      const timeout =
        typeof config['timeout_ms'] === 'number' ? config['timeout_ms'] : DEFAULT_RATE_TIMEOUT_MS;
      const result = await this.runtime.call(account, 'get_rates', request, input.context, {
        appPoint: carrierQuoteRates,
        deadlineMs: timeout,
        failOpen: true,
      });
      if (!result.ok) {
        return fail(
          result.error.adapter_code === 'CIRCUIT_OPEN' ? 'circuit_open' : 'carrier_error',
        );
      }
      const quotes = account.app_id === null ? fromAdapter(result.output) : fromApp(result.output);
      if (quotes === null) return fail('invalid_rates');
      const earliest = quotes
        .map((quote) => (quote.expires_at ? Date.parse(quote.expires_at) : Infinity))
        .reduce((a, b) => Math.min(a, b), Infinity);
      entry = {
        quotes,
        expiresAt: Math.min(now + ttlSeconds * 1000, earliest),
      };
      if (ttlSeconds > 0) {
        if (this.#cache.size >= CACHE_LIMIT) {
          for (const [stale, value] of this.#cache) {
            if (value.expiresAt <= now) this.#cache.delete(stale);
          }
          if (this.#cache.size >= CACHE_LIMIT) this.#cache.clear();
        }
        this.#cache.set(key, entry);
      }
    }
    const quote = pick(entry.quotes, input.serviceCode);
    if (!quote) return fail('no_rate');
    if (!/^\d+(\.\d+)?$/.test(quote.amount)) return fail('invalid_rates');
    let amount = convertAmount(ONE, quote.amount);
    const currency = quote.currency.toUpperCase();
    if (currency !== input.currency) {
      // BR-F17-25: convert with the F05 exchange rate at quote time, or hide.
      if (config['rate_currency_mismatch'] === 'hide_method')
        return fail('currency_mismatch', true);
      const found = await this.exchangeRates.rate(currency, input.currency, input.now);
      if (!found) return fail('no_exchange_rate');
      amount = convertAmount(amount, found.rate);
    }
    const quoteExpiry = quote.expires_at ? new Date(quote.expires_at) : null;
    const cacheExpiry = ttlSeconds > 0 ? new Date(entry.expiresAt) : null;
    return {
      ok: true,
      rate: {
        amount,
        service_code: quote.service_code,
        carrier_amount: quote.amount,
        carrier_currency: currency,
        transit_days_min: quote.transit_days_min ?? null,
        transit_days_max: quote.transit_days_max ?? quote.transit_days_min ?? null,
        estimated_delivery_on: quote.estimated_delivery_on ?? null,
        reference: quote.rate_reference ?? null,
        expires_at: quoteExpiry ?? cacheExpiry,
        cached,
      },
    };
  }
}
