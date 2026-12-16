// F10 §8.20, §9.9, §9.10 click & collect (slice F10.13): the pickup points of a cart, the fulfillable
// warehouses of a destination (F17 reads both in-process; they are also Admin operations for apps
// that build their own checkout) and the Storefront operation `variant.availability_by_store`.
// Handlers: apps/api/src/inventory/pickup.handlers.ts.
import { z } from 'zod';
import { AvailabilityDestinationSchema } from './inventory-availability.js';
import { STOREFRONT_STOCK_STATUS } from './storefront-product.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Json = z.record(z.string(), z.unknown());
const Quantity = z.number().int().min(1).max(1_000_000);
export const MAX_PICKUP_LINES = 500;
export const MAX_STORE_VARIANTS = 50;

/** `{latitude, longitude}` of the shopper, for distances (no geocoder before F24). */
export const NearSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

/** What a shopper may see of a click & collect warehouse (never a private one, BR-F10-02). */
export const PickupWarehouseSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  address: Json,
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  opening_hours: Json,
  pickup_instructions: z.string().nullable(),
  timezone: z.string(),
  click_and_collect_option: z.enum(['local_stock', 'all_warehouses']),
});

/** F10 §8.20 PickupPoint (a collection point in F17's terms). */
export const PickupPointSchema = z.object({
  warehouse: PickupWarehouseSchema,
  is_available: z.boolean(),
  /** When the order can be collected; null when the point cannot serve the cart. */
  ready_at: z.iso.datetime().nullable(),
  /** `local`: from the point's own stock; `transfer`: other warehouses send the goods first. */
  readiness: z.enum(['local', 'transfer']).nullable(),
  distance_km: z.number().nullable(),
});
export type PickupPoint = z.infer<typeof PickupPointSchema>;

export const inventoryPickupPoints = registry.define({
  name: 'inventory.pickup_points',
  surface: 'admin',
  kind: 'read_action',
  title: 'List click & collect points for a cart',
  summary:
    "F10 §8.20: the active click & collect warehouses of the channel and whether each can serve the cart. A `local_stock` point needs every line from its own sellable stock; an `all_warehouses` point needs the channel to have it, and when the point lacks stock `ready_at` follows the transfer estimate from the warehouses that send it (2 business days after their ship-by date, F17). `ready_at` is aligned to the opening hours. Sorted available first, then by distance (with `near`), then channel order. `checkout_id` keeps the checkout's own reservations from counting against it; `at` evaluates at another moment.",
  input: z.object({
    channel_id: Reference,
    lines: z.array(z.object({ variant_id: Reference, quantity: Quantity })).max(MAX_PICKUP_LINES),
    checkout_id: Reference.optional(),
    near: NearSchema.optional(),
    locale: z.string().min(2).max(35).optional(),
    at: z.iso.datetime().optional(),
  }),
  output: z.object({ items: z.array(PickupPointSchema) }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/pickup-points' },
});

export const FulfillableWarehouseSchema = z.object({
  warehouse_id: z.string(),
  /** The warehouse holds every line on its own. */
  can_fulfill_all: z.boolean(),
  /** The variants it lacks. */
  missing: z.array(z.string()),
});

export const inventoryFulfillableWarehouses = registry.define({
  name: 'inventory.fulfillable_warehouses',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the warehouses that can ship to a destination',
  summary:
    'F10 §8.2, §9.9: the channel warehouses that may ship to the destination (active, shipping enabled, in a shipping zone that covers it), in channel priority, each with whether it holds every line on its own. `needs_stock` is false when no line is tracked (untracked or preorder variants need no warehouse). F17 uses the first warehouse that can fulfill everything as the source of delivery estimates.',
  input: z.object({
    channel_id: Reference,
    destination: AvailabilityDestinationSchema.optional(),
    lines: z
      .array(z.object({ variant_id: Reference, quantity: Quantity }))
      .max(MAX_PICKUP_LINES)
      .optional(),
    checkout_id: Reference.optional(),
  }),
  output: z.object({ items: z.array(FulfillableWarehouseSchema), needs_stock: z.boolean() }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/fulfillable-warehouses' },
});

export const StoreAvailabilitySchema = z.object({
  warehouse: PickupWarehouseSchema.extend({ distance_km: z.number().nullable() }),
  stock_status: z.enum(STOREFRONT_STOCK_STATUS),
  is_available: z.boolean(),
  /** Per the channel's stock display mode (F10 §8.18); null when hidden. */
  quantity_available: z.number().int().nullable(),
  /** Minutes until one unit can be collected; null when it cannot. */
  ready_in_minutes: z.number().int().nullable(),
});

const Coordinate = (min: number, max: number) => z.coerce.number().min(min).max(max).optional();

export const variantAvailabilityByStore = registry.define({
  name: 'variant.availability_by_store',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Availability in pickup stores',
  summary:
    "F10 §9.10: for each variant, the click & collect stores of the channel with their stock status and when a unit can be collected. A `local_stock` store shows its own stock, an `all_warehouses` store the channel's. Private warehouses are never listed (their stock still counts in `is_available`). With `latitude`/`longitude` stores are sorted by distance and limited to `radius_km` (default 50, at most 200); stores without coordinates come last. `country` keeps the stores of one country. `variant_ids` is a comma-separated list of at most 50.",
  input: z.object({
    variant_ids: z
      .string()
      .min(1)
      .max(MAX_STORE_VARIANTS * 40),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    latitude: Coordinate(-90, 90),
    longitude: Coordinate(-180, 180),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    radius_km: z.coerce.number().min(0.1).max(200).optional(),
  }),
  output: z.object({
    items: z.array(z.object({ variant_id: z.string(), stores: z.array(StoreAvailabilitySchema) })),
  }),
  http: { method: 'GET', path: '/variant/availability-by-store' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});
