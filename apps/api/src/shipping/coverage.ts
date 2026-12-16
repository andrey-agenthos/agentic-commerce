import {
  coverageSpecificity,
  zoneCountryMatches,
  type AvailabilityDestination,
  type Destination,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { ZoneCoverage, ZoneMatch } from '../inventory/ports.js';

// F17 §8.1 zone matching and the in-process contract `F17.zones_covering(channel_id, address)` that
// F10 (fulfillable warehouses, availability) and F17.3 (delivery options) consume.

export type CoverageRow = {
  country: string;
  subdivision_codes: string[];
  postal_include: string[];
  postal_exclude: string[];
};

export type CoverageZone = {
  /** The raw uuid of the zone. */
  id: string;
  name: string;
  is_default: boolean;
  /** Raw uuids of the warehouses assigned to the zone (`shipping_zone_warehouse`). */
  warehouse_ids: string[];
  countries: CoverageRow[];
};

export type CoveringZone = {
  id: string;
  name: string;
  is_default: boolean;
  /** 3 postal patterns, 2 regions, 1 whole country, 0 the default zone. */
  specificity: 0 | 1 | 2 | 3;
  warehouse_ids: string[];
};

/** `zones_covering` (§8.1) on already loaded zones: all covering zones, or the default zone. */
export function resolveZonesCovering(
  zones: readonly CoverageZone[],
  channelCountries: ReadonlySet<string>,
  destination: Destination,
): CoveringZone[] {
  const matches: CoveringZone[] = [];
  for (const zone of zones) {
    if (zone.is_default) continue;
    let best: 0 | 1 | 2 | 3 = 0;
    for (const row of zone.countries) {
      const specificity = zoneCountryMatches(row, destination);
      if (specificity > best) best = specificity;
    }
    if (best > 0) {
      matches.push({
        id: zone.id,
        name: zone.name,
        is_default: false,
        specificity: best,
        warehouse_ids: zone.warehouse_ids,
      });
    }
  }
  if (matches.length > 0) return matches;
  const fallback = zones.find((zone) => zone.is_default);
  if (fallback && channelCountries.has(destination.country.toUpperCase())) {
    return [
      {
        id: fallback.id,
        name: fallback.name,
        is_default: true,
        specificity: 0,
        warehouse_ids: fallback.warehouse_ids,
      },
    ];
  }
  return [];
}

/** `zones_for_methods` (BR-F17-05): only the zones of the highest matching specificity. */
export function topSpecificity(covering: readonly CoveringZone[]): CoveringZone[] {
  const top = Math.max(0, ...covering.map((zone) => zone.specificity));
  return covering.filter((zone) => zone.specificity === top);
}

type ZoneJoin = {
  id: string;
  name: string;
  is_default: boolean;
  warehouse_ids: string[] | null;
  countries: CoverageRow[] | null;
};

/** The active zones assigned to a channel with their country rows and warehouses. */
export async function loadChannelZones(channelId: string): Promise<CoverageZone[]> {
  const result = await db.execute<ZoneJoin>(sql`
    select z.id, z.name, z.is_default,
      (select coalesce(array_agg(w.warehouse_id order by w.warehouse_id), '{}')
         from shipping_zone_warehouse w where w.shipping_zone_id = z.id) as warehouse_ids,
      (select coalesce(jsonb_agg(jsonb_build_object(
          'country', c.country, 'subdivision_codes', c.subdivision_codes,
          'postal_include', c.postal_include, 'postal_exclude', c.postal_exclude)
          order by c.country), '[]'::jsonb)
         from shipping_zone_country c where c.shipping_zone_id = z.id) as countries
    from shipping_zone z
    join shipping_zone_channel zc on zc.shipping_zone_id = z.id
    where zc.channel_id = ${channelId} and z.is_active
    order by z.name`);
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    is_default: row.is_default,
    warehouse_ids: row.warehouse_ids ?? [],
    countries: row.countries ?? [],
  }));
}

export async function channelCountryCodes(channelId: string): Promise<Set<string>> {
  const result = await db.execute<{ country_code: string }>(
    sql`select country_code from channel_country where channel_id = ${channelId}`,
  );
  return new Set(result.rows.map((row) => row.country_code));
}

/**
 * `F17.zones_covering(channel_id, address)` (F17 §8.1, §9.10): the active zones of the channel that
 * cover the destination, or the channel's default zone when none does and the country is sold in
 * the channel. For F10 any covering zone qualifies, so specificity is not applied here.
 * `channelId` is the raw uuid; the call runs inside the caller's scope.
 */
export async function zonesCovering(
  channelId: string,
  address: Destination,
): Promise<CoveringZone[]> {
  // One transaction client runs one query at a time (pg deprecates queued parallel queries).
  const zones = await loadChannelZones(channelId);
  const countries = await channelCountryCodes(channelId);
  return resolveZonesCovering(zones, countries, address);
}

/** `zones_for_methods` (BR-F17-05) for the delivery options of F17.3. */
export async function zonesForMethods(
  channelId: string,
  address: Destination,
): Promise<CoveringZone[]> {
  const covering = await zonesCovering(channelId, address);
  return covering.length > 0 && covering[0]?.is_default ? covering : topSpecificity(covering);
}

export { coverageSpecificity };

/**
 * F10's `ZoneCoverage` port backed by F17 zones (§8.1): the warehouses of every zone that covers
 * the destination. A channel without any zone yet has no zone data (null: every channel warehouse
 * counts), so environments that have not set up shipping keep selling.
 */
export class ShippingZoneCoverage implements ZoneCoverage {
  readonly source = 'f17' as const;

  async zonesCovering(
    channelId: string,
    destination: AvailabilityDestination,
  ): Promise<ZoneMatch | null> {
    const zones = await loadChannelZones(channelId);
    if (zones.length === 0) return null;
    const countries = await channelCountryCodes(channelId);
    const covering = resolveZonesCovering(zones, countries, destination);
    return {
      zoneIds: covering.map((zone) => zone.id),
      warehouseIds: new Set(covering.flatMap((zone) => zone.warehouse_ids)),
    };
  }
}
