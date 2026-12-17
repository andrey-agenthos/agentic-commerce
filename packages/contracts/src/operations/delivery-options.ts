// F17 §8.4, §8.9, §8.12, §9.1, §9.5, §9.7, §9.10 delivery options for checkout (slice F17.3): the
// DeliveryOption shape F15 stores, the Admin resolver operations (F15 and F18 also call the same
// functions in-process, apps/api/src/shipping/delivery-options.ts) and the Storefront estimator and
// free-shipping nudge. `checkout.delivery_options` and `checkout.set_delivery` are F15 operations.
// Handlers: apps/api/src/shipping/delivery-options.handlers.ts.
import { z } from 'zod';
import { PickupWarehouseSchema } from './inventory-pickup.js';
import { registry } from './registry.js';
import { AmountInput, DELIVERY_REASON_CODES, SimulateDestination } from './shipping-method.js';

const Reference = z.string().min(1).max(300);
const Json = z.record(z.string(), z.unknown());
const Money = z.object({ amount: z.string(), currency: z.string() });
export const MAX_DELIVERY_LINES = 500;
export const MAX_ESTIMATE_LINES = 50;

export const DELIVERY_OPTION_TYPES = [
  'shipping',
  'local_delivery',
  'pickup_point',
  'collection_point',
  'external',
] as const;

/** §8.9 promised delivery range (BR-F17-32), snapshotted at checkout completion (BR-F17-34). */
export const DeliveryEstimateSchema = z.object({
  ship_by_date: z.iso.date(),
  min_date: z.iso.date(),
  max_date: z.iso.date(),
  processing_days: z.number().int(),
  transit_days_min: z.number().int(),
  transit_days_max: z.number().int(),
  source_warehouse_id: z.string(),
  cutoff_applied: z.boolean(),
  timezone: z.string(),
});

/** §9.1 DeliveryOption. A collection point carries `warehouse` and `ready_at` (F10 §8.20). */
export const DeliveryOptionSchema = z.object({
  id: z.string(),
  type: z.enum(DELIVERY_OPTION_TYPES),
  name: z.string(),
  description: Json.nullable(),
  price: Money.nullable(),
  original_price: Money.nullable(),
  is_free_by_threshold: z.boolean(),
  is_estimated_price: z.boolean(),
  tax_class_id: z.string().nullable(),
  carrier: z.string().nullable(),
  service_code: z.string().nullable(),
  requires_pickup_point: z.boolean(),
  pickup_point_provider: z.string().nullable(),
  pickup_point_types: z.array(z.string()),
  requires_phone: z.boolean(),
  allows_cash_on_delivery: z.boolean(),
  estimate: DeliveryEstimateSchema.nullable(),
  quote_reference: z.string().nullable(),
  quote_expires_at: z.iso.datetime().nullable(),
  is_available: z.boolean(),
  unavailable_reason: z.string().nullable(),
  warehouse: PickupWarehouseSchema.nullable(),
  ready_at: z.iso.datetime().nullable(),
  metadata: Json,
});
export type DeliveryOption = z.infer<typeof DeliveryOptionSchema>;

/** §8.12 the nearest free-shipping threshold (F15 merges it with F13 near-miss hints). */
export const FreeShippingProgressSchema = z.object({
  threshold: Money,
  remaining: Money,
  method_id: z.string(),
  method_name: z.string(),
  is_qualified: z.boolean(),
  basis: z.literal('subtotal_after_discounts'),
});

export const DeliveryExplanationSchema = z.object({
  method_id: z.string().nullable(),
  code: z.enum([...DELIVERY_REASON_CODES, 'NO_ZONE']),
  details: Json.nullable(),
});

/**
 * §8.4 context. F15 builds it from a checkout; until F15 exists the caller passes it. `subtotal` is
 * after discounts in the channel's price basis; `at` fixes the clock (estimates, ready times).
 */
export const DeliveryContextInput = z.object({
  channel_id: Reference,
  destination: SimulateDestination.nullable().optional(),
  lines: z
    .array(
      z.object({
        variant_id: Reference,
        quantity: z.number().int().min(1).max(100_000),
      }),
    )
    .max(MAX_DELIVERY_LINES),
  subtotal: AmountInput.nullable().optional(),
  checkout_id: Reference.optional(),
  locale: z.string().min(2).max(35).optional(),
  at: z.iso.datetime().optional(),
});

export const DeliveryOptionsOutput = z.object({
  requires_shipping: z.boolean(),
  needs_address: z.boolean(),
  currency: z.string(),
  options: z.array(DeliveryOptionSchema),
  explanations: z.array(DeliveryExplanationSchema),
  free_shipping: FreeShippingProgressSchema.nullable(),
});

export const deliveryListOptions = registry.define({
  name: 'delivery.list_options',
  surface: 'admin',
  kind: 'read_action',
  title: 'List delivery options for a cart',
  summary:
    'F17 §8.4: the delivery options of a cart — click & collect points of the channel (F10), then the methods of the zones covering the destination with price, promised delivery range and free-shipping state — including unavailable ones with `unavailable_reason`, plus `explanations` for methods that are not offered and the nearest free-shipping threshold. Without a destination only collection points are listed (`needs_address`). A cart without shippable lines returns `requires_shipping: false` and no options. Read-only; F15 checkout calls the same resolver.',
  input: DeliveryContextInput,
  output: DeliveryOptionsOutput,
  http: { method: 'POST', path: '/delivery/options' },
  permissions: ['checkouts:read'],
});

export const deliveryQuote = registry.define({
  name: 'delivery.quote',
  surface: 'admin',
  kind: 'read_action',
  title: 'Quote a delivery option',
  summary:
    'F17 §9.10 `quote`: the current price and estimate of one option (`shm_…` method or `wh_…` collection point) for the cart. `OPTION_NO_LONGER_AVAILABLE` when the option is not offered any more.',
  input: DeliveryContextInput.extend({ option_id: Reference }),
  output: z.object({ option: DeliveryOptionSchema }),
  http: { method: 'POST', path: '/delivery/quote' },
  permissions: ['checkouts:read'],
});

/** §5.16 the delivery snapshot F15 stores on `checkout_delivery` and F18 on `sales_order.delivery`. */
export const DeliverySnapshotSchema = z.object({
  delivery_type: z.enum(DELIVERY_OPTION_TYPES),
  option_id: z.string(),
  shipping_method_id: z.string().nullable(),
  pickup_warehouse_id: z.string().nullable(),
  external_method_id: z.string().nullable(),
  external_app_id: z.string().nullable(),
  name: z.string(),
  carrier: z.string().nullable(),
  service_code: z.string().nullable(),
  pickup_point_provider: z.string().nullable(),
  pickup_point_external_id: z.string().nullable(),
  pickup_point_snapshot: Json.nullable(),
  price_amount: z.string(),
  original_price_amount: z.string().nullable(),
  currency: z.string(),
  tax_class_id: z.string().nullable(),
  estimate: DeliveryEstimateSchema.nullable(),
  ready_at: z.iso.datetime().nullable(),
  quote_reference: z.string().nullable(),
  quote_expires_at: z.iso.datetime().nullable(),
});
export type DeliverySnapshot = z.infer<typeof DeliverySnapshotSchema>;

export const deliveryValidateSelection = registry.define({
  name: 'delivery.validate_selection',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate a delivery selection',
  summary:
    'F17 §9.10 `validate_selection` and `snapshot`: re-quotes the option (`OPTION_NO_LONGER_AVAILABLE`), checks the pickup point of a pickup-point method (`PICKUP_POINT_REQUIRED`, `PICKUP_POINT_INCOMPATIBLE`, BR-F17-28) and the phone of a method that requires one (`PHONE_REQUIRED`, BR-F17-18), and returns the delivery snapshot F15 stores on the checkout and F18 on the order.',
  input: DeliveryContextInput.extend({
    option_id: Reference,
    pickup_point_id: Reference.optional(),
    phone: z.string().min(1).max(40).optional(),
  }),
  output: z.object({ option: DeliveryOptionSchema, snapshot: DeliverySnapshotSchema }),
  http: { method: 'POST', path: '/delivery/validate-selection' },
  permissions: ['checkouts:read'],
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.7)

const Country = z
  .string()
  .regex(/^[A-Za-z]{2}$/)
  .transform((code) => code.toUpperCase());

export const shippingEstimate = registry.define({
  name: 'shipping.estimate',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Estimate shipping',
  summary:
    'F17 §9.7: the shipping options a cart would get at a destination, with price and promised delivery range — for the product page ("Delivery by Thursday") and the cart estimator. Only available options; click & collect points are listed by the checkout. `lines` is a comma-separated list of `variant_id:quantity` (at most 50; a product page sends one variant with quantity 1). Cached for 5 minutes per input.',
  input: z.object({
    lines: z
      .string()
      .min(1)
      .max(MAX_ESTIMATE_LINES * 50),
    country: Country,
    postal_code: z.string().max(20).optional(),
    country_area: z.string().max(128).optional(),
    subtotal: AmountInput.optional(),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({
    requires_shipping: z.boolean(),
    currency: z.string(),
    options: z.array(DeliveryOptionSchema),
    free_shipping: FreeShippingProgressSchema.nullable(),
  }),
  http: { method: 'GET', path: '/shipping/estimate' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const shippingFreeShippingThreshold = registry.define({
  name: 'shipping.free_shipping_threshold',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Free shipping threshold',
  summary:
    'F17 §8.12: the nearest free-shipping threshold of the channel for a country (default: the channel default country) and a subtotal after discounts — the threshold, what remains to reach it, the method that offers it and whether the subtotal already qualifies. `free_shipping` is null when no method offers free shipping.',
  input: z.object({
    country: Country.optional(),
    subtotal: AmountInput.optional(),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({ free_shipping: FreeShippingProgressSchema.nullable() }),
  http: { method: 'GET', path: '/shipping/free-shipping-threshold' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});
