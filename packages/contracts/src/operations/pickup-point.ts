// F17 §9.7 / §8.13 pickup points (slice F17.9): the cached directory of carrier lockers and parcel
// shops, searched by distance; ids are `<provider>:<external_id>`. Handlers:
// apps/api/src/shipping/pickup-points.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';
import { PICKUP_POINT_PROVIDERS, PICKUP_POINT_TYPES } from './shipping-method.js';

export const PICKUP_POINT_STATUSES = ['active', 'temporarily_unavailable', 'removed'] as const;
export const PICKUP_SEARCH_DEFAULT_RADIUS_KM = 5;
export const PICKUP_SEARCH_MAX_RADIUS_KM = 50;
export const PICKUP_SEARCH_DEFAULT_LIMIT = 20;
export const PICKUP_SEARCH_MAX_LIMIT = 100;

const Country = z
  .string()
  .regex(/^[A-Za-z]{2}$/)
  .transform((value) => value.toUpperCase());
const Flag = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');
const Coordinate = z.coerce.number();

export const PickupPointServicesSchema = z.object({
  cod: z.boolean().optional(),
  parcel_send: z.boolean().optional(),
  parcel_collect: z.boolean().optional(),
  returns: z.boolean().optional(),
  accessible: z.boolean().optional(),
});

export const CarrierPickupPointSchema = z.object({
  /** `<provider>:<external_id>`, e.g. `inpost:WAW23M`. */
  id: z.string(),
  provider: z.string(),
  external_id: z.string(),
  name: z.string(),
  type: z.enum(PICKUP_POINT_TYPES),
  address: z.record(z.string(), z.unknown()),
  latitude: z.number(),
  longitude: z.number(),
  /** Distance from the search center; null outside a search. */
  distance_km: z.number().nullable(),
  location_description: z.string().nullable(),
  opening_hours: z.record(z.string(), z.unknown()).nullable(),
  is_24_7: z.boolean(),
  services: PickupPointServicesSchema,
  max_parcel: z
    .object({
      length_mm: z.number().optional(),
      width_mm: z.number().optional(),
      height_mm: z.number().optional(),
      weight_grams: z.number().optional(),
    })
    .nullable(),
  status: z.enum(PICKUP_POINT_STATUSES),
});
export type CarrierPickupPoint = z.infer<typeof CarrierPickupPointSchema>;

/** §8.13 search query: a provider (or a method's), a center and filters. */
export const PickupPointSearchInput = z.object({
  provider: z.enum(PICKUP_POINT_PROVIDERS).optional(),
  shipping_method_id: z.string().min(1).max(100).optional(),
  lat: Coordinate.pipe(z.number().min(-90).max(90)).optional(),
  lng: Coordinate.pipe(z.number().min(-180).max(180)).optional(),
  country: Country.optional(),
  postal_code: z.string().min(1).max(20).optional(),
  city: z.string().min(1).max(256).optional(),
  radius_km: z.coerce
    .number()
    .positive()
    .max(PICKUP_SEARCH_MAX_RADIUS_KM)
    .default(PICKUP_SEARCH_DEFAULT_RADIUS_KM),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PICKUP_SEARCH_MAX_LIMIT)
    .default(PICKUP_SEARCH_DEFAULT_LIMIT),
  /** Comma-separated subset of locker, shop, post_office, depot. */
  types: z.string().max(100).optional(),
  cod: Flag.optional(),
  open_now: Flag.optional(),
  is_24_7: Flag.optional(),
});

export const PickupPointSearchOutput = z.object({
  center: z.object({ lat: z.number(), lng: z.number() }),
  points: z.array(CarrierPickupPointSchema),
});

const SEARCH_SUMMARY =
  'F17 §8.13: active pickup points of a provider (or of the provider of `shipping_method_id`) within `radius_km` (≤ 50) of a center, sorted by distance. The center is `lat`/`lng`, else the centroid of the cached points of `postal_code` or `city` in `country` (GEOCODE_FAILED when none). Filters: `types` (comma-separated), `cod`, `open_now`, `is_24_7`. When the cache has fewer than `limit` points and the carrier supports live search, the adapter is asked and its points are cached.';

export const pickupPointsSearch = registry.define({
  name: 'pickup_points.search',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Search pickup points',
  summary: SEARCH_SUMMARY,
  input: PickupPointSearchInput,
  output: PickupPointSearchOutput,
  http: { method: 'GET', path: '/pickup-points' },
  permissions: [],
});

export const pickupPointsGet = registry.define({
  name: 'pickup_points.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a pickup point',
  summary: 'One pickup point by `<provider>:<external_id>` (removed points are not found).',
  input: z.object({ id: z.string().min(3).max(120) }),
  output: CarrierPickupPointSchema,
  http: { method: 'GET', path: '/pickup-points/{id}' },
  permissions: [],
});

/** The dashboard picker (§12.9): the same search for staff. */
export const pickupPointSearch = registry.define({
  name: 'pickup_point.search',
  surface: 'admin',
  kind: 'read_action',
  title: 'Search pickup points',
  summary: SEARCH_SUMMARY,
  input: PickupPointSearchInput,
  output: PickupPointSearchOutput,
  http: { method: 'GET', path: '/pickup-point/search' },
  permissions: ['shipping:read'],
});

export const carrierAccountSyncPickupPoints = registry.define({
  name: 'carrier_account.sync_pickup_points',
  surface: 'admin',
  kind: 'action',
  title: 'Sync pickup points',
  summary:
    "Loads the carrier's pickup point directory for `countries` (default: the countries the carrier supports) into the cache. `full: true` marks points the carrier no longer lists as `removed`. CAPABILITY_NOT_SUPPORTED when the carrier cannot sync. Emits `pickup_point.sync_completed`.",
  input: z.object({
    id: z.string().min(1).max(300),
    countries: z.array(Country).min(1).max(10).optional(),
    full: z.boolean().optional(),
  }),
  output: z.object({
    carrier_account_id: z.string(),
    provider: z.string(),
    countries: z.array(z.string()),
    upserted: z.number().int(),
    removed: z.number().int(),
  }),
  permissions: ['shipping:carriers'],
});

export const pickupPointSyncCompleted = eventRegistry.define({
  type: 'pickup_point.sync_completed',
  emitterModule: 'F17',
  subjectType: 'carrier_account',
  description: 'A pickup point sync of a carrier account finished.',
  data: z.object({
    carrier_account_id: z.string(),
    provider: z.string(),
    countries: z.array(z.string()),
    upserted: z.number().int(),
    removed: z.number().int(),
  }),
  sample: {
    carrier_account_id: 'cra_2KqX7mQ2nWc9RtYb1KzLpE',
    provider: 'inpost',
    countries: ['PL'],
    upserted: 24810,
    removed: 12,
  },
  requiredPermission: 'shipping:read',
});
