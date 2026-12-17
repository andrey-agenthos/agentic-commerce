import { ApiRequestError } from '@commerce/api-client';
import {
  RATE_ROUNDINGS,
  shippingMethodCreate,
  shippingMethodUpdate,
  type ErrorBody,
  type ShippingMethod,
} from '@commerce/contracts';
import type { Translate } from '../../../shared/i18n';
import { methodMessages as mm } from './method-messages';
import { shippingMessages as m } from './messages';
import { patternProblem } from './zone-form';

export type RateType =
  | 'flat'
  | 'per_item'
  | 'weight_based'
  | 'price_based'
  | 'table'
  | 'free'
  | 'carrier_calculated'
  | 'external_app';
export type Rounding = (typeof RATE_ROUNDINGS)[number];
export type OnFailure = 'fallback_price' | 'hide_method';
export type Fulfillment = 'ship_to_address' | 'pickup_point';
export type TierDimension = 'weight' | 'price' | 'quantity';

export const RATE_TYPES: readonly RateType[] = [
  'flat',
  'per_item',
  'weight_based',
  'price_based',
  'table',
  'free',
  'carrier_calculated',
  'external_app',
];
export const FULFILLMENT_TYPES: readonly Fulfillment[] = ['ship_to_address', 'pickup_point'];
export const TIER_DIMENSIONS: readonly TierDimension[] = ['weight', 'price', 'quantity'];

export const usesTiers = (rate: string) =>
  rate === 'weight_based' || rate === 'price_based' || rate === 'table';

export type ListingValues = {
  channel_id: string;
  listed: boolean;
  enabled: boolean;
  price: string;
  additional_item: string;
  min_order_value: string;
  max_order_value: string;
  free_above: string;
  handling_fee: string;
  fallback_price: string;
};

export type TierValues = {
  key: string;
  channel_id: string;
  min_value: string;
  max_value: string;
  destination_country: string;
  destination_postal_pattern: string;
  price: string;
  per_unit_amount: string;
  per_unit_size: string;
};

export type RuleValues = {
  key: string;
  country: string;
  inclusion: 'include' | 'exclude';
  pattern: string;
  note: string;
};

export type TranslationValues = { key: string; locale: string; name: string };

export type MethodValues = {
  name: string;
  internal_name: string;
  fulfillment_type: Fulfillment;
  rate_type: RateType;
  is_active: boolean;
  table_dimension: TierDimension;
  min_weight_grams: string;
  max_weight_grams: string;
  max_length_mm: string;
  max_width_mm: string;
  max_height_mm: string;
  listings: ListingValues[];
  tiers: TierValues[];
  postal_rules: RuleValues[];
  translations: TranslationValues[];
  exclude_ids: string;
  include_ids: string;
  /** Live carrier rates (F17.8, §5.5.1). */
  carrier_account_id: string;
  carrier_service_code: string;
  markup_percent: string;
  markup_fixed: string;
  rounding: Rounding;
  on_failure: OnFailure;
  cache_ttl_seconds: string;
  timeout_ms: string;
  use_carrier_estimate: boolean;
  /** App methods (F17.6): the app (`app_…`); its cache is `cache_ttl_seconds`. */
  external_app_id: string;
};

export const APP_METHOD_FIELDS = ['external_app_id', 'cache_ttl_seconds'] as const;

export const LIVE_RATE_FIELDS = [
  'carrier_account_id',
  'carrier_service_code',
  'markup_percent',
  'markup_fixed',
  'rounding',
  'on_failure',
  'cache_ttl_seconds',
  'timeout_ms',
  'use_carrier_estimate',
] as const;

const configString = (config: Record<string, unknown>, key: string) => {
  const value = config[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

const text = (value: string | null | undefined) => value ?? '';
/** Empty input is "not set". */
const nullable = (value: string) => (value.trim() === '' ? null : value.trim());
const AMOUNT = /^\d{1,15}(\.\d{1,4})?$/;

export function tierBasis(rate: string, dimension: TierDimension): TierDimension {
  return rate === 'weight_based' ? 'weight' : rate === 'price_based' ? 'price' : dimension;
}

let counter = 0;
/** A row key that is stable for the row's life (FE-43); new rows get a fresh one. */
export function newKey(): string {
  counter += 1;
  return `new-${String(counter)}`;
}

export function emptyListing(channelId: string): ListingValues {
  return {
    channel_id: channelId,
    listed: false,
    enabled: true,
    price: '',
    additional_item: '',
    min_order_value: '',
    max_order_value: '',
    free_above: '',
    handling_fee: '',
    fallback_price: '',
  };
}

export function emptyTier(channelId: string): TierValues {
  return {
    key: newKey(),
    channel_id: channelId,
    min_value: '0',
    max_value: '',
    destination_country: '',
    destination_postal_pattern: '',
    price: '',
    per_unit_amount: '',
    per_unit_size: '',
  };
}

export function emptyRule(): RuleValues {
  return { key: newKey(), country: '', inclusion: 'exclude', pattern: '', note: '' };
}

export function emptyTranslation(): TranslationValues {
  return { key: newKey(), locale: '', name: '' };
}

function dimensionOf(method: ShippingMethod): TierDimension {
  const value = method.rate_config['dimension'];
  return value === 'price' || value === 'quantity' ? value : 'weight';
}

/** Channels of the zone come first; a listing in a channel the zone no longer has stays editable. */
export function methodToValues(
  method: ShippingMethod,
  zoneChannelIds: readonly string[],
): MethodValues {
  const channelIds = [
    ...zoneChannelIds,
    ...method.channel_listings
      .map((listing) => listing.channel_id)
      .filter((id) => !zoneChannelIds.includes(id)),
  ];
  return {
    name: method.name,
    internal_name: text(method.internal_name),
    fulfillment_type:
      method.fulfillment_type === 'pickup_point' ? 'pickup_point' : 'ship_to_address',
    rate_type: (RATE_TYPES as readonly string[]).includes(method.rate_type)
      ? method.rate_type
      : 'flat',
    is_active: method.is_active,
    table_dimension: dimensionOf(method),
    min_weight_grams: text(method.min_weight_grams),
    max_weight_grams: text(method.max_weight_grams),
    max_length_mm: text(method.max_parcel.length_mm),
    max_width_mm: text(method.max_parcel.width_mm),
    max_height_mm: text(method.max_parcel.height_mm),
    listings: channelIds.map((channelId) => {
      const listing = method.channel_listings.find((item) => item.channel_id === channelId);
      if (!listing) return emptyListing(channelId);
      return {
        channel_id: channelId,
        listed: true,
        enabled: listing.is_enabled,
        price: text(listing.price),
        additional_item: text(listing.additional_item),
        min_order_value: text(listing.min_order_value),
        max_order_value: text(listing.max_order_value),
        free_above: text(listing.free_above),
        handling_fee: text(listing.handling_fee),
        fallback_price: text(listing.fallback_price),
      };
    }),
    tiers: method.tiers.map((tier) => ({
      key: tier.id,
      channel_id: tier.channel_id,
      min_value: tier.min_value,
      max_value: text(tier.max_value),
      destination_country: text(tier.destination_country),
      destination_postal_pattern: text(tier.destination_postal_pattern),
      price: tier.price,
      per_unit_amount: text(tier.per_unit_amount),
      per_unit_size: text(tier.per_unit_size),
    })),
    postal_rules: method.postal_rules.map((rule) => ({
      key: rule.id,
      country: text(rule.country),
      inclusion: rule.inclusion,
      pattern: rule.pattern,
      note: text(rule.note),
    })),
    translations: method.translations.map((translation) => ({
      key: translation.locale,
      locale: translation.locale,
      name: text(translation.name),
    })),
    exclude_ids: '',
    include_ids: '',
    carrier_account_id: text(method.carrier_account_id),
    carrier_service_code: text(method.carrier_service_code),
    markup_percent: configString(method.rate_config, 'markup_percent'),
    markup_fixed: configString(method.rate_config, 'markup_fixed'),
    rounding: (RATE_ROUNDINGS as readonly string[]).includes(
      configString(method.rate_config, 'rounding'),
    )
      ? (configString(method.rate_config, 'rounding') as Rounding)
      : 'none',
    on_failure:
      method.rate_config['on_failure'] === 'hide_method' ? 'hide_method' : 'fallback_price',
    cache_ttl_seconds: configString(method.rate_config, 'cache_ttl_seconds'),
    timeout_ms: configString(method.rate_config, 'timeout_ms'),
    use_carrier_estimate: method.use_carrier_estimate,
    external_app_id: text(method.external_app_id),
  };
}

/** §5.5.1 `rate_config` of a live-rate method from the editor's fields (empty = default). */
export function liveRateConfig(values: MethodValues): Record<string, unknown> {
  const whole = (value: string) => (value.trim() === '' ? undefined : Number(value.trim()));
  const config: Record<string, unknown> = {
    rounding: values.rounding,
    on_failure: values.on_failure,
  };
  if (values.markup_percent.trim() !== '') config['markup_percent'] = values.markup_percent.trim();
  if (values.markup_fixed.trim() !== '') config['markup_fixed'] = values.markup_fixed.trim();
  const ttl = whole(values.cache_ttl_seconds);
  if (ttl !== undefined) config['cache_ttl_seconds'] = ttl;
  const timeout = whole(values.timeout_ms);
  if (timeout !== undefined) config['timeout_ms'] = timeout;
  return config;
}

/** An unsaved method (version 0) the create page edits. */
export function draftMethod(zoneId: string): ShippingMethod {
  const now = new Date(0).toISOString();
  return {
    id: '',
    shipping_zone_id: zoneId,
    name: '',
    internal_name: null,
    description: null,
    fulfillment_type: 'ship_to_address',
    rate_type: 'flat',
    carrier_account_id: null,
    carrier_service_code: null,
    pickup_point_provider: null,
    pickup_point_types: [],
    external_app_id: null,
    min_weight_grams: null,
    max_weight_grams: null,
    max_parcel: { length_mm: null, width_mm: null, height_mm: null },
    max_parcels: null,
    use_dimensional_weight: false,
    dim_divisor: null,
    processing_days_override: null,
    cutoff_time_override: null,
    transit_days_min: null,
    transit_days_max: null,
    delivery_weekdays: [],
    use_carrier_estimate: false,
    tax_class_id: null,
    requires_phone: false,
    allows_cash_on_delivery: false,
    is_active: true,
    sort: 0,
    rate_config: {},
    local_delivery_config: null,
    label_defaults: {},
    external_reference: null,
    channel_listings: [],
    tiers: [],
    postal_rules: [],
    excluded_product_count: 0,
    translations: [],
    metadata: {},
    private_metadata: {},
    version: 0,
    created_at: now,
    updated_at: now,
  };
}

export function parseIds(source: string): string[] {
  return [...new Set(source.split(/[\s,;]+/).filter((id) => id !== ''))];
}

export function listingPayload(listing: ListingValues) {
  return {
    channel_id: listing.channel_id,
    price: nullable(listing.price),
    additional_item: nullable(listing.additional_item),
    min_order_value: nullable(listing.min_order_value),
    max_order_value: nullable(listing.max_order_value),
    free_above: nullable(listing.free_above),
    handling_fee: nullable(listing.handling_fee),
    fallback_price: nullable(listing.fallback_price),
    is_enabled: listing.enabled,
  };
}

/** The tiers of one channel as the API takes them; destinations only exist on table tiers. */
export function tiersPayload(values: MethodValues, channelId: string) {
  const listed = values.listings.some((l) => l.channel_id === channelId && l.listed);
  if (!listed || !usesTiers(values.rate_type)) return [];
  const table = values.rate_type === 'table';
  return values.tiers
    .filter((tier) => tier.channel_id === channelId)
    .map((tier, index) => ({
      min_value: tier.min_value.trim(),
      max_value: nullable(tier.max_value),
      destination_country: table
        ? (nullable(tier.destination_country)?.toUpperCase() ?? null)
        : null,
      destination_postal_pattern: table ? nullable(tier.destination_postal_pattern) : null,
      price: tier.price.trim(),
      per_unit_amount: nullable(tier.per_unit_amount),
      per_unit_size: nullable(tier.per_unit_size),
      sort: index,
    }));
}

export function rulesPayload(values: MethodValues) {
  return values.postal_rules.map((rule) => ({
    country: nullable(rule.country)?.toUpperCase() ?? null,
    inclusion: rule.inclusion,
    pattern: rule.pattern.trim(),
    note: nullable(rule.note),
  }));
}

function parcelPayload(values: MethodValues) {
  const parcel = {
    length_mm: nullable(values.max_length_mm),
    width_mm: nullable(values.max_width_mm),
    height_mm: nullable(values.max_height_mm),
  };
  return parcel.length_mm === null && parcel.width_mm === null && parcel.height_mm === null
    ? null
    : parcel;
}

const PARCEL_FIELDS = ['max_length_mm', 'max_width_mm', 'max_height_mm'];

/** The fields of `shipping_method.create` / `.update`; with `changed`, only those that changed. */
export function methodBody(
  values: MethodValues,
  changed: ReadonlySet<string> | null,
  rateConfig: Record<string, unknown>,
) {
  const take = (...fields: string[]) => changed === null || fields.some((f) => changed.has(f));
  const live = values.rate_type === 'carrier_calculated';
  const appRate = values.rate_type === 'external_app';
  const ttl = values.cache_ttl_seconds.trim();
  return {
    ...(take('name') ? { name: values.name.trim() } : {}),
    ...(take('internal_name') ? { internal_name: nullable(values.internal_name) } : {}),
    ...(take('rate_type') ? { rate_type: values.rate_type } : {}),
    ...(take('is_active') ? { is_active: values.is_active } : {}),
    ...(take('rate_type', 'table_dimension') && values.rate_type === 'table'
      ? { rate_config: { ...rateConfig, dimension: values.table_dimension } }
      : {}),
    ...(take('min_weight_grams') ? { min_weight_grams: nullable(values.min_weight_grams) } : {}),
    ...(take('max_weight_grams') ? { max_weight_grams: nullable(values.max_weight_grams) } : {}),
    ...(take(...PARCEL_FIELDS) ? { max_parcel: parcelPayload(values) } : {}),
    ...(take('carrier_account_id') && live
      ? { carrier_account_id: nullable(values.carrier_account_id) }
      : {}),
    ...(take('carrier_service_code') && live
      ? { carrier_service_code: nullable(values.carrier_service_code) }
      : {}),
    ...(take('use_carrier_estimate') && live
      ? { use_carrier_estimate: values.use_carrier_estimate }
      : {}),
    ...(live && take('rate_type', ...LIVE_RATE_FIELDS)
      ? { rate_config: liveRateConfig(values) }
      : {}),
    ...(take('rate_type', 'external_app_id') && appRate
      ? { external_app_id: nullable(values.external_app_id) }
      : {}),
    ...(appRate && take('rate_type', 'cache_ttl_seconds')
      ? { rate_config: ttl === '' ? {} : { cache_ttl_seconds: Number(ttl) } }
      : {}),
  };
}

/** What the contract schema validates before a save (FE-60). */
export function schemaPayload(values: MethodValues, id: string, zoneId: string) {
  const body = methodBody(values, null, {});
  if (id !== '') return { ...body, id };
  const listed = values.listings.filter((listing) => listing.listed);
  return {
    ...body,
    shipping_zone_id: zoneId,
    fulfillment_type: values.fulfillment_type,
    channel_listings: listed.map(listingPayload),
    tiers: listed.flatMap((listing) =>
      tiersPayload(values, listing.channel_id).map((tier) => ({
        ...tier,
        channel_id: listing.channel_id,
      })),
    ),
    postal_rules: rulesPayload(values),
    excluded_product_ids: parseIds(values.exclude_ids),
  };
}

export const createSchema = shippingMethodCreate.input;
export const updateSchema = shippingMethodUpdate.input;

type Issue = { name: string; message: string };

const isAmount = (value: string) => AMOUNT.test(value.trim());

/** The first overlap between tiers of one channel and destination, in the editor's row numbers. */
export function tierOverlap(
  tiers: readonly TierValues[],
  channelId: string,
): { row: number; other: number } | null {
  const rows = tiers.filter((tier) => tier.channel_id === channelId);
  const groups = new Map<string, { min: number; max: number | null; row: number }[]>();
  rows.forEach((tier, index) => {
    const key = [
      tier.destination_country.trim().toUpperCase(),
      tier.destination_postal_pattern.trim(),
    ].join('|');
    const list = groups.get(key) ?? [];
    list.push({
      min: Number(tier.min_value),
      max: tier.max_value.trim() === '' ? null : Number(tier.max_value),
      row: index + 1,
    });
    groups.set(key, list);
  });
  for (const list of groups.values()) {
    list.sort((a, b) => a.min - b.min);
    for (let i = 1; i < list.length; i += 1) {
      const previous = list[i - 1];
      const current = list[i];
      if (previous && current && (previous.max === null || current.min < previous.max)) {
        return { row: current.row, other: previous.row };
      }
    }
  }
  return null;
}

/** Rules the contract schema cannot word in the user's language. */
export function methodIssues(
  values: MethodValues,
  t: Translate,
  channelName: (id: string) => string,
): Issue[] {
  const issues: Issue[] = [];
  const add = (name: string, message: string) => issues.push({ name, message });
  if (values.name.trim() === '') add('name', t(mm.general.nameRequired));
  const amount = (name: string, value: string, required = false) => {
    if (value.trim() === '') {
      if (required) add(name, t(mm.invalid.pricesRequired));
    } else if (!isAmount(value)) add(name, t(mm.invalid.amount));
  };
  for (const name of ['min_weight_grams', 'max_weight_grams'] as const) {
    amount(name, values[name]);
  }
  for (const name of ['max_length_mm', 'max_width_mm', 'max_height_mm'] as const) {
    amount(name, values[name]);
  }
  const live = values.rate_type === 'carrier_calculated';
  if (live) {
    if (values.carrier_account_id === '') add('carrier_account_id', t(mm.live.accountRequired));
    if (
      values.markup_percent.trim() !== '' &&
      (!/^\d{1,3}(\.\d{1,2})?$/.test(values.markup_percent.trim()) ||
        Number(values.markup_percent) > 500)
    ) {
      add('markup_percent', t(mm.live.markupInvalid));
    }
    amount('markup_fixed', values.markup_fixed);
    const integer = (name: 'cache_ttl_seconds' | 'timeout_ms', min: number, max: number) => {
      const raw = values[name].trim();
      if (raw === '') return;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < min || value > max) {
        add(name, t(mm.live.rangeInvalid, { min, max }));
      }
    };
    integer('cache_ttl_seconds', 0, 86_400);
    integer('timeout_ms', 100, 8000);
  }
  if (values.rate_type === 'external_app') {
    if (!/^app_\w+$/.test(values.external_app_id.trim())) {
      add('external_app_id', t(mm.app.appRequired));
    }
    const raw = values.cache_ttl_seconds.trim();
    const ttl = Number(raw);
    if (raw !== '' && (!Number.isInteger(ttl) || ttl < 0 || ttl > 86_400)) {
      add('cache_ttl_seconds', t(mm.live.rangeInvalid, { min: 0, max: 86_400 }));
    }
  }
  values.listings.forEach((listing, index) => {
    if (!listing.listed) return;
    const at = (field: string) => `listings.${String(index)}.${field}`;
    const priced = values.rate_type === 'flat' || values.rate_type === 'per_item';
    amount(at('price'), listing.price, priced);
    if (live && values.on_failure === 'fallback_price' && listing.enabled) {
      if (listing.fallback_price.trim() === '')
        add(at('fallback_price'), t(mm.live.fallbackRequired));
    }
    for (const field of [
      'additional_item',
      'min_order_value',
      'max_order_value',
      'free_above',
      'handling_fee',
      'fallback_price',
    ] as const) {
      amount(at(field), listing[field]);
    }
    if (
      isAmount(listing.min_order_value) &&
      isAmount(listing.max_order_value) &&
      Number(listing.min_order_value) > Number(listing.max_order_value)
    ) {
      add(at('max_order_value'), t(mm.invalid.range));
    }
  });
  values.tiers.forEach((tier, index) => {
    const listed = values.listings.some((l) => l.channel_id === tier.channel_id && l.listed);
    if (!listed || !usesTiers(values.rate_type)) return;
    const at = (field: string) => `tiers.${String(index)}.${field}`;
    amount(at('min_value'), tier.min_value, true);
    amount(at('max_value'), tier.max_value);
    amount(at('price'), tier.price, true);
    amount(at('per_unit_amount'), tier.per_unit_amount);
    amount(at('per_unit_size'), tier.per_unit_size);
    if (
      isAmount(tier.min_value) &&
      isAmount(tier.max_value) &&
      Number(tier.max_value) <= Number(tier.min_value)
    ) {
      add(at('max_value'), t(mm.tiers.toAfterFrom));
    }
    if (
      tier.destination_country.trim() !== '' &&
      !/^[A-Za-z]{2}$/.test(tier.destination_country.trim())
    ) {
      add(at('destination_country'), t(mm.restrictions.countryInvalid));
    }
    const problem =
      tier.destination_postal_pattern.trim() === ''
        ? null
        : patternProblem(tier.destination_postal_pattern);
    if (problem) add(at('destination_postal_pattern'), t(m.problem[problem]));
  });
  if (issues.every((issue) => !issue.name.startsWith('tiers.'))) {
    for (const listing of values.listings) {
      if (!listing.listed || !usesTiers(values.rate_type)) continue;
      const overlap = tierOverlap(values.tiers, listing.channel_id);
      if (overlap) {
        add(
          'tiers',
          t(mm.tiers.overlap, {
            row: overlap.row,
            other: overlap.other,
            channel: channelName(listing.channel_id),
          }),
        );
        break;
      }
    }
  }
  values.postal_rules.forEach((rule, index) => {
    const at = (field: string) => `postal_rules.${String(index)}.${field}`;
    if (rule.pattern.trim() === '') add(at('pattern'), t(mm.restrictions.patternRequired));
    else {
      const problem = patternProblem(rule.pattern);
      if (problem) add(at('pattern'), t(m.problem[problem]));
    }
    if (rule.country.trim() !== '' && !/^[A-Za-z]{2}$/.test(rule.country.trim())) {
      add(at('country'), t(mm.restrictions.countryInvalid));
    }
  });
  const seen = new Set<string>();
  values.translations.forEach((translation, index) => {
    const locale = translation.locale.trim().toLowerCase();
    if (locale === '')
      add(`translations.${String(index)}.locale`, t(mm.translations.localeRequired));
    else if (seen.has(locale))
      add(`translations.${String(index)}.locale`, t(mm.translations.duplicate));
    seen.add(locale);
  });
  return issues;
}

export type MethodErrorContext = {
  t: Translate;
  channelName: (id: string) => string | undefined;
  /** The channel whose tiers were being saved, when the failing call was `set_tiers`. */
  tierChannel?: string | undefined;
};

const detailText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Re-words TIER_OVERLAP and ZONE_NOT_IN_CHANNEL with their details, pointing at the editor's inputs. */
export function localizeMethodError(
  error: ApiRequestError,
  context: MethodErrorContext,
): ApiRequestError {
  const body = error.body;
  if (!body) return error;
  const { t } = context;
  const errors = body.errors.map((item): ErrorBody['errors'][number] => {
    const details = item.details ?? {};
    if (item.code === 'TIER_OVERLAP') {
      const row = /\[(\d+)\]/.exec(item.field ?? '')?.[1];
      const other = details['other_index'];
      const known = row !== undefined && typeof other === 'number';
      const channel = context.tierChannel ? context.channelName(context.tierChannel) : undefined;
      return {
        ...item,
        field: 'tiers',
        message: known
          ? channel
            ? t(mm.tiers.overlap, { row: Number(row) + 1, other: other + 1, channel })
            : t(mm.tiers.overlapUnknown, { row: Number(row) + 1, other: other + 1 })
          : t(mm.tiers.overlapUnknown, { row: '?', other: '?' }),
      };
    }
    if (item.code === 'ZONE_NOT_IN_CHANNEL') {
      return {
        ...item,
        field: 'listings',
        message: t(mm.errors.zoneNotInChannel, {
          channel:
            context.channelName(detailText(details['channel_id'])) ?? t(mm.errors.unknownChannel),
        }),
      };
    }
    return item;
  });
  return new ApiRequestError(error.status, { ...body, errors }, error.requestId);
}
