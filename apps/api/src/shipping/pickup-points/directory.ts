import {
  shippingError,
  type CarrierAdapterPickupPoint,
  type CarrierPickupPoint,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { PickupPointDirectory, PickupPointRequirement } from '../ports.js';

// F17 §5.15 / §8.13 the pickup point cache (slice F17.9): ids, distance, opening hours, the
// adapter → row mapping, upserts and BR-F17-28 validation.

type PointRow = schema.PickupPointRow;
type Center = { lat: number; lng: number };

/** The pickup point network of a carrier (F24 definition key → `pickup_point_provider`). */
const PROVIDER_OF_CARRIER: Record<string, string> = {
  inpost: 'inpost',
  dpd_pl: 'dpd_pickup',
  dhl_pl: 'dhl_pop',
  gls_pl: 'gls_parcelshop',
  poczta_polska: 'poczta_polska',
  orlen_paczka: 'orlen_paczka',
  ups: 'ups_access_point',
};

export function providerOfCarrier(carrier: string): string {
  return PROVIDER_OF_CARRIER[carrier] ?? 'other';
}

/** The carriers whose accounts can search or sync a provider's points. */
export function carriersOfProvider(provider: string): string[] {
  return Object.entries(PROVIDER_OF_CARRIER)
    .filter(([, value]) => value === provider)
    .map(([carrier]) => carrier);
}

/** `<provider>:<external_id>` → its parts, or null. */
export function parsePointId(id: string): { provider: string; externalId: string } | null {
  const at = id.indexOf(':');
  if (at <= 0 || at === id.length - 1) return null;
  return { provider: id.slice(0, at), externalId: id.slice(at + 1) };
}

const EARTH_RADIUS_KM = 6371.0088;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in km (§8.13 haversine). */
export function haversineKm(a: Center, b: Center): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The box around a circle, for the index (`ix_pp_geo`) before the exact distance. */
export function boundingBox(center: Center, radiusKm: number) {
  const dLat = (radiusKm / EARTH_RADIUS_KM) * (180 / Math.PI);
  const cos = Math.max(0.01, Math.cos(rad(center.lat)));
  const dLng = dLat / cos;
  return {
    minLat: center.lat - dLat,
    maxLat: center.lat + dLat,
    minLng: center.lng - dLng,
    maxLng: center.lng + dLng,
  };
}

/** Points have no time zone of their own: the country's (v1 covers the markets we ship to). */
const COUNTRY_TIME_ZONES: Record<string, string> = {
  PL: 'Europe/Warsaw',
  BA: 'Europe/Sarajevo',
  HR: 'Europe/Zagreb',
  RS: 'Europe/Belgrade',
  ME: 'Europe/Podgorica',
  SI: 'Europe/Ljubljana',
  DE: 'Europe/Berlin',
  AT: 'Europe/Vienna',
  CZ: 'Europe/Prague',
  SK: 'Europe/Bratislava',
  HU: 'Europe/Budapest',
  LT: 'Europe/Vilnius',
  LV: 'Europe/Riga',
  EE: 'Europe/Tallinn',
  GB: 'Europe/London',
  FR: 'Europe/Paris',
  IT: 'Europe/Rome',
  ES: 'Europe/Madrid',
  NL: 'Europe/Amsterdam',
  BE: 'Europe/Brussels',
};

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

type Interval = { open: string; close: string };

/** F10 §5.1.1 opening hours at an instant, in the country's time zone (exceptions win). */
export function isOpenAt(
  point: {
    opening_hours: Record<string, unknown> | null;
    is_24_7: boolean;
    country: string | null;
  },
  at: Date,
): boolean {
  if (point.is_24_7) return true;
  const hours = point.opening_hours;
  if (!hours) return false;
  const zone = COUNTRY_TIME_ZONES[point.country ?? ''] ?? 'UTC';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const date = `${parts['year'] ?? ''}-${parts['month'] ?? ''}-${parts['day'] ?? ''}`;
  const time = `${parts['hour'] ?? '00'}:${parts['minute'] ?? '00'}`;
  const day = DAYS.find((name) => name === (parts['weekday'] ?? '').slice(0, 3).toLowerCase());
  const exceptions = Array.isArray(hours['exceptions'])
    ? (hours['exceptions'] as { date?: string; intervals?: Interval[] }[])
    : [];
  const exception = exceptions.find((entry) => entry.date === date);
  const regular = (hours['regular'] ?? {}) as Record<string, Interval[] | undefined>;
  const intervals = exception?.intervals ?? (day ? (regular[day] ?? []) : []);
  return intervals.some((interval) => interval.open <= time && time < interval.close);
}

const ADAPTER_TYPE: Record<CarrierAdapterPickupPoint['type'], PointRow['type']> = {
  locker: 'locker',
  parcel_shop: 'shop',
  shop: 'shop',
  post_office: 'post_office',
  depot: 'depot',
};
const ADAPTER_STATUS = {
  operational: 'active',
  limited: 'temporarily_unavailable',
  closed: 'removed',
} as const;

/** The F17 types → the F24 search filter (`parcel_shop` for shops). */
export function adapterTypes(types: readonly string[]): string[] {
  return [...new Set(types.map((type) => (type === 'shop' ? 'parcel_shop' : type)))];
}

/** An adapter point → the row values of `pickup_point` (§5.15). */
export function pointValues(
  point: CarrierAdapterPickupPoint,
  environmentId: string,
  defaultProvider: string,
  carrierAccountId: string | null,
): typeof schema.pickupPoint.$inferInsert {
  const capabilities = new Set(point.capabilities ?? []);
  const regular: Record<string, Interval[]> = {};
  for (const slot of point.opening_hours ?? []) {
    (regular[slot.day] ??= []).push({ open: slot.open, close: slot.close });
  }
  const address = Object.fromEntries(
    Object.entries(point.address).filter(([, value]) => value !== undefined),
  );
  return {
    environment_id: environmentId,
    provider: point.provider ?? defaultProvider,
    carrier_account_id: carrierAccountId,
    external_id: point.external_id,
    name: point.name,
    type: ADAPTER_TYPE[point.type],
    address: { ...address, country: point.address.country.toUpperCase() },
    latitude: point.lat.toFixed(6),
    longitude: point.lng.toFixed(6),
    location_description: point.location_description ?? null,
    opening_hours: point.opening_hours ? { regular } : null,
    is_24_7: point.is_24_7 ?? false,
    services: {
      cod: capabilities.has('cod'),
      parcel_send: capabilities.has('send'),
      parcel_collect: true,
      returns: capabilities.has('return'),
      accessible: capabilities.has('accessible'),
    },
    max_parcel: point.max_parcel ?? null,
    status: ADAPTER_STATUS[point.status ?? 'operational'],
  };
}

/**
 * Inserts or refreshes points (natural key `(provider, external_id)`); `last_seen_at` is the
 * transaction's `now()`, so a full sync can mark the points it did not see as removed.
 */
export async function upsertPoints(
  rows: readonly (typeof schema.pickupPoint.$inferInsert)[],
): Promise<number> {
  const t = schema.pickupPoint;
  let count = 0;
  for (let start = 0; start < rows.length; start += 500) {
    const chunk = rows.slice(start, start + 500);
    if (chunk.length === 0) continue;
    const written = await db
      .insert(t)
      .values(chunk.map((row) => ({ ...row, last_seen_at: sql`now()` })))
      .onConflictDoUpdate({
        target: [t.environment_id, t.provider, t.external_id],
        set: {
          carrier_account_id: sql`coalesce(excluded.carrier_account_id, ${t.carrier_account_id})`,
          name: sql`excluded.name`,
          type: sql`excluded.type`,
          address: sql`excluded.address`,
          latitude: sql`excluded.latitude`,
          longitude: sql`excluded.longitude`,
          location_description: sql`excluded.location_description`,
          opening_hours: sql`excluded.opening_hours`,
          is_24_7: sql`excluded.is_24_7`,
          services: sql`excluded.services`,
          max_parcel: sql`excluded.max_parcel`,
          status: sql`excluded.status`,
          last_seen_at: sql`now()`,
          version: sql`${t.version} + 1`,
        },
      })
      .returning({ id: t.id });
    count += written.length;
  }
  return count;
}

/** §9.7 output of a point. */
export function presentPoint(row: PointRow, distanceKm: number | null): CarrierPickupPoint {
  const max = row.max_parcel;
  return {
    id: `${row.provider}:${row.external_id}`,
    provider: row.provider,
    external_id: row.external_id,
    name: row.name,
    type: row.type,
    address: row.address,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    distance_km: distanceKm === null ? null : Math.round(distanceKm * 1000) / 1000,
    location_description: row.location_description,
    opening_hours: row.opening_hours,
    is_24_7: row.is_24_7,
    services: row.services,
    max_parcel: max
      ? Object.fromEntries(Object.entries(max).filter(([, value]) => value !== undefined))
      : null,
    status: row.status,
  };
}

export async function findPoint(provider: string, externalId: string): Promise<PointRow | null> {
  const [row] = await db
    .select()
    .from(schema.pickupPoint)
    .where(
      sql`${schema.pickupPoint.provider} = ${provider} and ${schema.pickupPoint.external_id} = ${externalId}`,
    )
    .limit(1);
  return row ?? null;
}

/** Whether a parcel fits the point's limits (sides compared longest to longest). */
export function parcelFits(
  max: schema.PickupPointMaxParcel | null,
  parcel: PickupPointRequirement['parcel'],
): boolean {
  if (!max || !parcel) return true;
  if (max.weight_grams !== undefined && parcel.weight_grams > max.weight_grams) return false;
  const limits = [max.length_mm, max.width_mm, max.height_mm];
  if (parcel.dims_mm === null || limits.some((value) => value === undefined)) return true;
  const sides = (limits as number[]).sort((a, b) => b - a);
  const dims = [...parcel.dims_mm].sort((a, b) => b - a);
  return dims.every((side, index) => side <= (sides[index] ?? Infinity));
}

/**
 * BR-F17-28 against the `pickup_point` cache: the point exists and is `active`, belongs to the
 * method's provider and allowed types, lies in the destination country and takes the parcel.
 */
export class CachedPickupPoints implements PickupPointDirectory {
  async validate(
    id: string,
    requirement: PickupPointRequirement,
  ): Promise<Record<string, unknown>> {
    const fail = () => shippingError('PICKUP_POINT_INCOMPATIBLE', 'pickup_point_id');
    const parsed = parsePointId(id);
    if (!parsed || parsed.provider !== requirement.provider) throw fail();
    const row = await findPoint(parsed.provider, parsed.externalId);
    if (!row || row.status !== 'active') throw fail();
    if (requirement.types.length > 0 && !requirement.types.includes(row.type)) throw fail();
    if (requirement.country !== null && row.country !== requirement.country) throw fail();
    if (!parcelFits(row.max_parcel, requirement.parcel)) throw fail();
    const point = presentPoint(row, null);
    return {
      id: point.id,
      provider: point.provider,
      external_id: point.external_id,
      name: point.name,
      type: point.type,
      address: point.address,
      latitude: point.latitude,
      longitude: point.longitude,
      opening_hours: point.opening_hours,
      is_24_7: point.is_24_7,
    };
  }
}
