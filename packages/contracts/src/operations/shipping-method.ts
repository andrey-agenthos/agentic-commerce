// F17 §9.3 shipping methods (slice F17.2): methods, channel listings, rate tiers, postal rules,
// product exclusions, translations, `delivery.simulate` (§9.5) and the method events (§10.1).
// Handlers: apps/api/src/shipping.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';
import { PackingSchema } from './shipping-package.js';

export const FULFILLMENT_TYPES = ['ship_to_address', 'pickup_point', 'local_delivery'] as const;
/** Rate types F17.2 builds; `carrier_calculated` is F17.8, `external_app` F17.6. */
export const SIMPLE_RATE_TYPES = [
  'flat',
  'price_based',
  'weight_based',
  'per_item',
  'table',
  'free',
] as const;
/** The rate types a method can be created with. */
export const BUILT_RATE_TYPES = [
  ...SIMPLE_RATE_TYPES,
  'carrier_calculated',
  'external_app',
] as const;
export const RATE_TYPES = [...SIMPLE_RATE_TYPES, 'carrier_calculated', 'external_app'] as const;

/** §5.5.1 `rate_config.rounding` of live carrier rates (§8.5 `apply_markup_rounding`). */
export const RATE_ROUNDINGS = [
  'none',
  'up_to_whole',
  'up_to_99',
  'up_to_49_99',
  'nearest_whole',
  'nearest_0_10',
] as const;
export const PACKAGE_STRATEGIES = ['pack', 'single_default_package', 'per_item'] as const;
/** The checkout latency budget caps a live rate call (§5.5.1 `timeout_ms`). */
export const MAX_RATE_TIMEOUT_MS = 8000;

/** §5.5.1 `rate_config` of `carrier_calculated` (F17.8); every field has a default. */
export const CarrierRateConfigSchema = z
  .object({
    markup_percent: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,2})?$/)
      .refine((value) => Number(value) <= 500)
      .optional(),
    markup_fixed: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,4})?$/)
      .optional(),
    rounding: z.enum(RATE_ROUNDINGS).optional(),
    cache_ttl_seconds: z.number().int().min(0).max(86_400).optional(),
    timeout_ms: z.number().int().min(100).max(MAX_RATE_TIMEOUT_MS).optional(),
    on_failure: z.enum(['fallback_price', 'hide_method']).optional(),
    rate_currency_mismatch: z.enum(['convert', 'hide_method']).optional(),
    package_strategy: z.enum(PACKAGE_STRATEGIES).optional(),
  })
  .strict();
export type CarrierRateConfig = z.infer<typeof CarrierRateConfigSchema>;
export const TIER_BASES = ['weight', 'price', 'quantity'] as const;
export const PICKUP_POINT_PROVIDERS = [
  'inpost',
  'dhl_pop',
  'dpd_pickup',
  'orlen_paczka',
  'poczta_polska',
  'ups_access_point',
  'gls_parcelshop',
  'other',
] as const;
export const PICKUP_POINT_TYPES = ['locker', 'shop', 'post_office', 'depot'] as const;

export const MAX_METHODS_PER_ZONE = 100;
export const MAX_TIERS_PER_METHOD_CHANNEL = 500;
export const MAX_POSTAL_RULES_PER_METHOD = 2000;
export const MAX_EXCLUDED_PRODUCTS_PER_METHOD = 10_000;
export const MAX_EXCLUDE_BATCH = 1000;
export const MAX_BULK_LISTING_ITEMS = 100;

/** The eligibility and price codes of F17 §8.4.1 and §8.5 (plus `METHOD_INACTIVE`, `NO_ZONE`). */
export const DELIVERY_REASON_CODES = [
  'NOT_IN_CHANNEL',
  'MISCONFIGURED',
  'POSTAL_EXCLUDED',
  'POSTAL_NOT_INCLUDED',
  'PRODUCT_EXCLUDED',
  'ORDER_VALUE_TOO_LOW',
  'ORDER_VALUE_TOO_HIGH',
  'WEIGHT_OUT_OF_RANGE',
  'PARCEL_TOO_LARGE',
  'TOO_MANY_PARCELS',
  'NO_TIER',
  'METHOD_INACTIVE',
  'NO_WAREHOUSE_CAN_SHIP',
  'OUTSIDE_DELIVERY_AREA',
  'GEOCODE_FAILED',
  'CARRIER_UNAVAILABLE',
  /** §8.4 D: an app's `checkout.filter_shipping_methods` / `order.filter_shipping_methods` removed it. */
  'FILTERED_BY_APP',
] as const;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `shm_…` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);
/** A decimal string with up to four places; the channel currency's own decimals are checked server side. */
export const AmountInput = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Amount = z.string();
const Weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7);

export const ListingInput = z.object({
  channel_id: z.string().min(1).max(300),
  price: Nullable(AmountInput),
  additional_item: Nullable(AmountInput),
  min_order_value: Nullable(AmountInput),
  max_order_value: Nullable(AmountInput),
  free_above: Nullable(AmountInput),
  handling_fee: Nullable(AmountInput),
  fallback_price: Nullable(AmountInput),
  is_enabled: z.boolean().optional(),
});

export const TierInput = z.object({
  min_value: AmountInput.optional(),
  /** Exclusive; null or absent = no upper bound. */
  max_value: Nullable(AmountInput),
  destination_country: Nullable(z.string().length(2)),
  destination_subdivision: Nullable(z.string().min(1).max(20)),
  destination_postal_pattern: Nullable(z.string().min(1).max(200)),
  price: AmountInput,
  per_unit_amount: Nullable(AmountInput),
  per_unit_size: Nullable(AmountInput),
  sort: z.number().int().min(0).max(100000).optional(),
});

export const PostalRuleInput = z.object({
  country: Nullable(z.string().length(2)),
  inclusion: z.enum(['include', 'exclude']),
  pattern: z.string().min(1).max(200),
  note: Nullable(z.string().max(200)),
});

export const ListingSchema = z.object({
  channel_id: z.string(),
  currency: z.string(),
  price: Amount.nullable(),
  additional_item: Amount.nullable(),
  min_order_value: Amount.nullable(),
  max_order_value: Amount.nullable(),
  free_above: Amount.nullable(),
  handling_fee: Amount.nullable(),
  fallback_price: Amount.nullable(),
  is_enabled: z.boolean(),
});

export const TierSchema = z.object({
  id: z.string(),
  channel_id: z.string(),
  basis: z.enum(TIER_BASES),
  min_value: z.string(),
  max_value: z.string().nullable(),
  destination_country: z.string().nullable(),
  destination_subdivision: z.string().nullable(),
  destination_postal_pattern: z.string().nullable(),
  price: z.string(),
  per_unit_amount: z.string().nullable(),
  per_unit_size: z.string().nullable(),
  currency: z.string(),
  sort: z.number().int(),
});

export const PostalRuleSchema = z.object({
  id: z.string(),
  country: z.string().nullable(),
  inclusion: z.enum(['include', 'exclude']),
  pattern: z.string(),
  note: z.string().nullable(),
});

export const MethodTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  description: Json.nullable(),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  is_outdated: z.boolean(),
});

export const ShippingMethodSchema = z.object({
  id: z.string(),
  shipping_zone_id: z.string(),
  name: z.string(),
  internal_name: z.string().nullable(),
  description: Json.nullable(),
  fulfillment_type: z.enum(FULFILLMENT_TYPES),
  rate_type: z.enum(RATE_TYPES),
  carrier_account_id: z.string().nullable(),
  carrier_service_code: z.string().nullable(),
  pickup_point_provider: z.string().nullable(),
  pickup_point_types: z.array(z.string()),
  external_app_id: z.string().nullable(),
  min_weight_grams: z.string().nullable(),
  max_weight_grams: z.string().nullable(),
  max_parcel: z.object({
    length_mm: z.string().nullable(),
    width_mm: z.string().nullable(),
    height_mm: z.string().nullable(),
  }),
  max_parcels: z.number().int().nullable(),
  use_dimensional_weight: z.boolean(),
  dim_divisor: z.number().int().nullable(),
  processing_days_override: z.number().int().nullable(),
  cutoff_time_override: z.string().nullable(),
  transit_days_min: z.number().int().nullable(),
  transit_days_max: z.number().int().nullable(),
  delivery_weekdays: z.array(z.number().int()),
  use_carrier_estimate: z.boolean(),
  tax_class_id: z.string().nullable(),
  requires_phone: z.boolean(),
  allows_cash_on_delivery: z.boolean(),
  is_active: z.boolean(),
  sort: z.number().int(),
  rate_config: Json,
  local_delivery_config: Json.nullable(),
  label_defaults: Json,
  external_reference: z.string().nullable(),
  channel_listings: z.array(ListingSchema),
  tiers: z.array(TierSchema),
  postal_rules: z.array(PostalRuleSchema),
  excluded_product_count: z.number().int(),
  translations: z.array(MethodTranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ShippingMethod = z.infer<typeof ShippingMethodSchema>;

const MethodFields = {
  name: z.string().min(1).max(200),
  internal_name: Nullable(z.string().max(200)),
  description: Nullable(Json),
  fulfillment_type: z.enum(FULFILLMENT_TYPES).optional(),
  rate_type: z.enum(RATE_TYPES).optional(),
  carrier_account_id: Nullable(z.string().min(1).max(300)),
  carrier_service_code: Nullable(z.string().max(100)),
  pickup_point_provider: Nullable(z.enum(PICKUP_POINT_PROVIDERS)),
  pickup_point_types: z.array(z.enum(PICKUP_POINT_TYPES)).max(4).optional(),
  external_app_id: Nullable(z.string().min(1).max(300)),
  min_weight_grams: Nullable(AmountInput),
  max_weight_grams: Nullable(AmountInput),
  max_parcel: Nullable(
    z.object({
      length_mm: Nullable(AmountInput),
      width_mm: Nullable(AmountInput),
      height_mm: Nullable(AmountInput),
    }),
  ),
  max_parcels: Nullable(z.number().int().min(1).max(50)),
  use_dimensional_weight: z.boolean().optional(),
  dim_divisor: Nullable(z.number().int().min(1000).max(10_000)),
  processing_days_override: Nullable(z.number().int().min(0).max(30)),
  cutoff_time_override: Nullable(z.string().max(8)),
  transit_days_min: Nullable(z.number().int().min(0).max(60)),
  transit_days_max: Nullable(z.number().int().min(0).max(90)),
  delivery_weekdays: Weekdays.optional(),
  use_carrier_estimate: z.boolean().optional(),
  tax_class_id: Nullable(z.string().min(1).max(300)),
  requires_phone: z.boolean().optional(),
  allows_cash_on_delivery: z.boolean().optional(),
  is_active: z.boolean().optional(),
  sort: z.number().int().min(0).max(100000).optional(),
  rate_config: Json.optional(),
  local_delivery_config: Nullable(Json),
  label_defaults: Json.optional(),
  external_reference: Nullable(z.string().max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

/** Every field but the fulfillment type (fixed at creation) is optional on update. */
const { name: NameField, ...WithoutName } = MethodFields;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the fulfillment type is fixed at creation
const { fulfillment_type: _fixed, ...OtherFields } = WithoutName;
const UpdatableFields = { name: NameField.optional(), ...OtherFields };

export const shippingMethodList = registry.define({
  name: 'shipping_method.list',
  surface: 'admin',
  kind: 'list',
  title: 'List shipping methods',
  summary:
    'Shipping methods by sort within their zone. Filter by zone_id, channel_id (methods with a listing there), rate_type, fulfillment_type, carrier_account_id and is_active; `search` matches the name and internal name; sort by name, sort, created_at or updated_at.',
  input: listInput(),
  output: listOutput(ShippingMethodSchema),
  permissions: ['shipping:read'],
});

export const shippingMethodGet = registry.define({
  name: 'shipping_method.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a shipping method',
  summary:
    'One method by id or `ext:<external_reference>` with listings, tiers, postal rules and translations.',
  input: z.object({ id: Reference }),
  output: ShippingMethodSchema,
  permissions: ['shipping:read'],
});

export const shippingMethodCreate = registry.define({
  name: 'shipping_method.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a shipping method',
  summary:
    'Creates a delivery method in a zone with its per-channel listings (`channel_listings`), rate `tiers` (for the channels they name), postal rules and excluded products. Rates: flat, per_item, weight_based, price_based, table or free. The zone must be assigned to every listed channel (ZONE_NOT_IN_CHANNEL); tiers must not overlap (TIER_OVERLAP).',
  input: z.object({
    shipping_zone_id: z.string().min(1).max(300),
    ...MethodFields,
    channel_listings: z.array(ListingInput).max(200).optional(),
    tiers: z
      .array(TierInput.extend({ channel_id: z.string().min(1).max(300) }))
      .max(MAX_TIERS_PER_METHOD_CHANNEL)
      .optional(),
    postal_rules: z.array(PostalRuleInput).max(MAX_POSTAL_RULES_PER_METHOD).optional(),
    excluded_product_ids: z.array(z.string().min(1).max(300)).max(MAX_EXCLUDE_BATCH).optional(),
  }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write'],
});

export const shippingMethodUpdate = registry.define({
  name: 'shipping_method.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a shipping method',
  summary:
    'Changes fields of a method (not its zone or fulfillment type). `expected_version` guards against concurrent edits (CONFLICT). Listings, tiers, rules and exclusions have their own operations.',
  input: z.object({ id: Reference, ...UpdatableFields }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write'],
});

export const shippingMethodDelete = registry.define({
  name: 'shipping_method.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a shipping method',
  summary:
    'Deletes the method with its listings, tiers and rules. Blocked with DEPENDENCY while an active checkout has selected it; deactivate the method instead.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['shipping:delete'],
});

export const shippingMethodSetChannelListings = registry.define({
  name: 'shipping_method.set_channel_listings',
  surface: 'admin',
  kind: 'action',
  title: 'Set the channel listings of a method',
  summary:
    'Upserts listings (price, additional item price, order value limits, free-above threshold, handling fee, fallback price, enabled) and removes the listings of `remove_channel_ids`. The zone must be assigned to the channel (ZONE_NOT_IN_CHANNEL).',
  input: z.object({
    id: Reference,
    upsert: z.array(ListingInput).max(200).optional(),
    remove_channel_ids: z.array(z.string().min(1).max(300)).max(200).optional(),
  }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingMethodSetTiers = registry.define({
  name: 'shipping_method.set_tiers',
  surface: 'admin',
  kind: 'action',
  title: 'Set the rate tiers of a method in a channel',
  summary:
    'Replaces all tiers of the method in one channel. weight_based tiers are in grams, price_based in the channel currency, table tiers follow `rate_config.dimension` (weight, price or quantity) and may name a destination country, region or postal pattern. `min_value` is inclusive, `max_value` exclusive (null = no upper bound). Overlapping ranges for the same destination are TIER_OVERLAP.',
  input: z.object({
    id: Reference,
    channel_id: z.string().min(1).max(300),
    tiers: z.array(TierInput).max(MAX_TIERS_PER_METHOD_CHANNEL),
  }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingMethodSetPostalRules = registry.define({
  name: 'shipping_method.set_postal_rules',
  surface: 'admin',
  kind: 'action',
  title: 'Set the postal rules of a method',
  summary:
    'Replaces the include/exclude postal patterns of the method (`rules`), or adds and removes rules by id. A method with include rules for a country is offered only to matching postal codes; excludes win.',
  input: z.object({
    id: Reference,
    rules: z.array(PostalRuleInput).max(MAX_POSTAL_RULES_PER_METHOD).optional(),
    add: z.array(PostalRuleInput).max(MAX_POSTAL_RULES_PER_METHOD).optional(),
    remove: z.array(z.string().min(1).max(300)).max(MAX_POSTAL_RULES_PER_METHOD).optional(),
  }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingMethodExcludeProducts = registry.define({
  name: 'shipping_method.exclude_products',
  surface: 'admin',
  kind: 'action',
  title: 'Exclude products from a method',
  summary:
    'Hides the method for carts that contain any of the products (up to 1 000 per call, 10 000 per method).',
  input: z.object({
    id: Reference,
    product_ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_EXCLUDE_BATCH),
  }),
  output: z.object({ excluded_product_count: z.number().int(), added: z.number().int() }),
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingMethodIncludeProducts = registry.define({
  name: 'shipping_method.include_products',
  surface: 'admin',
  kind: 'action',
  title: 'Include excluded products again',
  summary: 'Removes products from the exclusion list of a method.',
  input: z.object({
    id: Reference,
    product_ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_EXCLUDE_BATCH),
  }),
  output: z.object({ excluded_product_count: z.number().int(), removed: z.number().int() }),
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingMethodTranslate = registry.define({
  name: 'shipping_method.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a shipping method',
  summary: 'Sets the shopper-facing name and description of a method in one locale.',
  input: z.object({
    id: Reference,
    locale: Locale,
    name: Nullable(z.string().max(200)),
    description: Nullable(Json),
    translated_by: z.enum(['human', 'machine']).optional(),
    status: z.enum(['draft', 'published']).optional(),
  }),
  output: ShippingMethodSchema,
  permissions: ['shipping:write', 'translations:write'],
  idempotent: true,
});

export const shippingMethodReorder = registry.define({
  name: 'shipping_method.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the methods of a zone',
  summary: '`method_ids` is the full list of the zone in the new order and must equal its methods.',
  input: z.object({
    zone_id: z.string().min(1).max(300),
    method_ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_METHODS_PER_ZONE),
  }),
  output: z.object({ method_ids: z.array(z.string()) }),
  permissions: ['shipping:write'],
  idempotent: true,
});

export const BulkListingItem = z.object({
  method_id: z.string().min(1).max(300),
  channel_id: z.string().min(1).max(300),
  price: Nullable(AmountInput),
  additional_item: Nullable(AmountInput),
  min_order_value: Nullable(AmountInput),
  max_order_value: Nullable(AmountInput),
  free_above: Nullable(AmountInput),
  handling_fee: Nullable(AmountInput),
  fallback_price: Nullable(AmountInput),
  is_enabled: z.boolean().optional(),
});

export const BULK_ADJUST_FIELDS = [
  'price',
  'additional_item',
  'min_order_value',
  'max_order_value',
  'free_above',
  'handling_fee',
  'fallback_price',
] as const;

export const shippingMethodBulkUpdateListings = registry.define({
  name: 'shipping_method.bulk_update_listings',
  surface: 'admin',
  kind: 'action',
  bulk: true,
  title: 'Update many method listings',
  summary:
    'Either `items` (up to 100 listing patches, each by method and channel) or `adjust` ({field, mode set|add|percent, value}) over the listings of one channel narrowed by zone_id, method_ids, rate_type or fulfillment_type. `dry_run` returns the changes without writing them.',
  input: z.object({
    items: z.array(BulkListingItem).max(MAX_BULK_LISTING_ITEMS).optional(),
    adjust: z
      .object({
        channel_id: z.string().min(1).max(300),
        zone_id: z.string().min(1).max(300).optional(),
        method_ids: z.array(z.string().min(1).max(300)).max(MAX_BULK_LISTING_ITEMS).optional(),
        rate_type: z.array(z.enum(RATE_TYPES)).max(8).optional(),
        fulfillment_type: z.array(z.enum(FULFILLMENT_TYPES)).max(3).optional(),
        field: z.enum(BULK_ADJUST_FIELDS),
        mode: z.enum(['set', 'add', 'percent']),
        value: z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/),
      })
      .optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    results: z.array(
      z.object({
        method_id: z.string(),
        channel_id: z.string(),
        field: z.string().optional(),
        before: z.string().nullable().optional(),
        after: z.string().nullable().optional(),
        ok: z.boolean(),
        error: z.string().optional(),
      }),
    ),
    dry_run: z.boolean(),
  }),
  permissions: ['shipping:write'],
});

// ---------------------------------------------------------------------------------------------
// delivery.simulate (§9.5, §12.7)

export const SimulateDestination = z.object({
  country: z.string().length(2),
  country_area: Nullable(z.string().max(128)),
  postal_code: Nullable(z.string().max(20)),
  city: Nullable(z.string().max(256)),
});

const Money = z.object({ amount: z.string(), currency: z.string() });

export const SimulatedMethodSchema = z.object({
  method_id: z.string(),
  zone_id: z.string(),
  zone_name: z.string(),
  name: z.string(),
  fulfillment_type: z.enum(FULFILLMENT_TYPES),
  rate_type: z.enum(RATE_TYPES),
  offered: z.boolean(),
  reason_code: z.enum(DELIVERY_REASON_CODES).nullable(),
  reason_details: Json.nullable(),
  price: Money.nullable(),
  original_price: Money.nullable(),
  is_free_by_threshold: z.boolean(),
  /** A fallback price stood in for a live carrier rate (F17.8, BR-F17-24). */
  is_estimated_price: z.boolean(),
  estimate: Json.nullable(),
  /** The packing of the cart for the method (§8.7): parcels, boxes, billable weight (F17.5). */
  packing: PackingSchema.nullable(),
});

export const deliverySimulate = registry.define({
  name: 'delivery.simulate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Simulate delivery options',
  summary:
    'Evaluates every method of the zones that cover the destination in a channel against a cart (`lines` of variant and quantity, an optional `subtotal` after discounts in the channel price basis) and explains each: offered or the first failing rule, price, original price before a free-above threshold. Read-only; the dashboard Test shipping tool and the MCP `delivery_simulate` tool use it.',
  input: z.object({
    channel_id: z.string().min(1).max(300),
    destination: SimulateDestination,
    lines: z
      .array(
        z.object({
          variant_id: z.string().min(1).max(300),
          quantity: z.number().int().min(1).max(100_000),
        }),
      )
      .max(200),
    subtotal: Nullable(AmountInput),
    at: Nullable(z.iso.datetime()),
  }),
  output: z.object({
    channel_id: z.string(),
    currency: z.string(),
    requires_shipping: z.boolean(),
    zone_ids: z.array(z.string()),
    default_zone_used: z.boolean(),
    no_zone: z.boolean(),
    methods: z.array(SimulatedMethodSchema),
    options: z.array(SimulatedMethodSchema),
    packing: z.object({
      actual_weight_grams: z.string(),
      billable_weight_grams: z.string(),
      unit_count: z.number().int(),
      line_count: z.number().int(),
      dimensions_unknown: z.boolean(),
      subtotal: z.string(),
    }),
  }),
  permissions: ['shipping:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const ShippingMethodEventSchema = ShippingMethodSchema.omit({
  private_metadata: true,
  translations: true,
});

const SAMPLE_METHOD = {
  id: 'shm_2KqX7mQ2nWc9RtYb1KzLpE',
  shipping_zone_id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'InPost Paczkomat 24/7',
  internal_name: null,
  description: null,
  fulfillment_type: 'pickup_point' as const,
  rate_type: 'flat' as const,
  carrier_account_id: null,
  carrier_service_code: null,
  pickup_point_provider: 'inpost',
  pickup_point_types: ['locker'],
  external_app_id: null,
  min_weight_grams: null,
  max_weight_grams: '25000.000',
  max_parcel: { length_mm: '640.00', width_mm: '380.00', height_mm: '410.00' },
  max_parcels: 1,
  use_dimensional_weight: false,
  dim_divisor: null,
  processing_days_override: null,
  cutoff_time_override: null,
  transit_days_min: 1,
  transit_days_max: 2,
  delivery_weekdays: [1, 2, 3, 4, 5, 6],
  use_carrier_estimate: false,
  tax_class_id: null,
  requires_phone: true,
  allows_cash_on_delivery: true,
  is_active: true,
  sort: 0,
  rate_config: {},
  local_delivery_config: null,
  label_defaults: {},
  external_reference: null,
  channel_listings: [
    {
      channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
      currency: 'PLN',
      price: '13.99',
      additional_item: null,
      min_order_value: null,
      max_order_value: null,
      free_above: '199.00',
      handling_fee: null,
      fallback_price: null,
      is_enabled: true,
    },
  ],
  tiers: [],
  postal_rules: [],
  excluded_product_count: 0,
  metadata: {},
  version: 1,
  created_at: '2026-12-06T10:00:00.000Z',
  updated_at: '2026-12-06T10:00:00.000Z',
};

export const shippingMethodCreated = eventRegistry.define({
  type: 'shipping.method.created',
  emitterModule: 'F17',
  subjectType: 'shipping_method',
  description: 'A shipping method was created.',
  data: ShippingMethodEventSchema,
  sample: SAMPLE_METHOD,
  requiredPermission: 'shipping:read',
});
export const shippingMethodUpdated = eventRegistry.define({
  type: 'shipping.method.updated',
  emitterModule: 'F17',
  subjectType: 'shipping_method',
  description:
    'A shipping method changed (fields, listings, tiers, rules, exclusions or a channel currency change); `changes` lists the fields.',
  data: ShippingMethodEventSchema,
  sample: SAMPLE_METHOD,
  requiredPermission: 'shipping:read',
});
export const shippingMethodDeleted = eventRegistry.define({
  type: 'shipping.method.deleted',
  emitterModule: 'F17',
  subjectType: 'shipping_method',
  description: 'A shipping method was deleted.',
  data: z.object({
    id: z.string(),
    shipping_zone_id: z.string(),
    name: z.string(),
    external_reference: z.string().nullable(),
  }),
  sample: {
    id: 'shm_2KqX7mQ2nWc9RtYb1KzLpE',
    shipping_zone_id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE',
    name: 'InPost Paczkomat 24/7',
    external_reference: null,
  },
  requiredPermission: 'shipping:read',
});
