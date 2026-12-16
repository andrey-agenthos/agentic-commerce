import { shippingError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { pickupService, type PickupQuery, type PickupService } from '../inventory/pickup.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { warehouseCalendars } from '../warehouses/calendar.js';
import type { WarehouseCalendar } from './calendar.js';
import {
  CarrierBreakers,
  CarrierRuntime,
  LateBoundCarrierConnectors,
  NoAppCarriers,
  type AppCarriers,
  type CarrierConnectors,
} from './carriers/runtime.js';
import { parseDecimal } from './money.js';

// Ports of the shipping module (F17). Modules that do not exist yet plug in through them.

/** One reason a zone cannot be deleted (BR-F17-09): `{type:"checkout", count}`. */
export type ZoneBlocker = { type: string; count?: number; ids?: string[] };

export interface ZoneBlockers {
  /** What still ties the zone (raw uuid) down: active checkouts that selected one of its methods (F15). */
  find(zoneId: string): Promise<ZoneBlocker[]>;
}

/** F15 does not exist yet, so no checkout selects a method. */
export class NoZoneBlockers implements ZoneBlockers {
  find(): Promise<ZoneBlocker[]> {
    return Promise.resolve([]);
  }
}

export interface ShippingReferences {
  /** The ISO 3166-1 alpha-2 code is a known country (F05). */
  countryExists(code: string): Promise<boolean>;
  /** The ISO 3166-2 codes of a country's subdivisions (F05). */
  subdivisionCodes(country: string): Promise<Set<string>>;
}

export class DbShippingReferences implements ShippingReferences {
  async countryExists(code: string): Promise<boolean> {
    const rows = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code}`)
      .limit(1);
    return rows.length > 0;
  }

  async subdivisionCodes(country: string): Promise<Set<string>> {
    const rows = await db
      .select({ code: schema.countrySubdivision.code })
      .from(schema.countrySubdivision)
      .where(sql`${schema.countrySubdivision.country_code} = ${country}`);
    return new Set(rows.map((row) => row.code));
  }
}

/** What still ties a method (raw uuid) down: an active checkout that selected it (F15). */
export interface MethodBlockers {
  find(methodId: string): Promise<ZoneBlocker[]>;
}

export class NoMethodBlockers implements MethodBlockers {
  find(): Promise<ZoneBlocker[]> {
    return Promise.resolve([]);
  }
}

/** A cart line as shipping sees it: weight and size in 4-decimal units (grams, mm). */
export type CatalogVariant = {
  variant_id: string;
  product_id: string;
  requires_shipping: boolean;
  weight: bigint;
  /** Longest, middle, shortest side, or null when any side is unknown. */
  dims: [bigint, bigint, bigint] | null;
};

/** The catalog facts shipping needs (F07 products, F12 tax classes), behind one port. */
export interface ShippingCatalog {
  /** Variants by raw uuid; ids that do not exist are missing from the result. */
  variants(ids: readonly string[]): Promise<Map<string, CatalogVariant>>;
  taxClassExists(id: string): Promise<boolean>;
  /** The subset of the raw product ids that exist. */
  productsExist(ids: readonly string[]): Promise<Set<string>>;
}

export class DbShippingCatalog implements ShippingCatalog {
  async variants(ids: readonly string[]): Promise<Map<string, CatalogVariant>> {
    const out = new Map<string, CatalogVariant>();
    if (ids.length === 0) return out;
    const list = sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const rows = await db.execute<{
      id: string;
      product_id: string;
      requires: boolean;
      weight: string | null;
      l: string | null;
      w: string | null;
      h: string | null;
    }>(sql`select v.id, v.product_id,
        coalesce(v.is_shipping_required, t.is_shipping_required) as requires,
        coalesce(v.weight_grams, p.weight_grams, t.default_weight_grams) as weight,
        coalesce(v.length_mm, t.default_length_mm) as l,
        coalesce(v.width_mm, t.default_width_mm) as w,
        coalesce(v.height_mm, t.default_height_mm) as h
      from product_variant v
      join product p on p.id = v.product_id
      join product_type t on t.id = p.product_type_id
      where v.id in (${list}) and v.deleted_at is null`);
    for (const row of rows.rows) {
      const sides =
        row.l !== null && row.w !== null && row.h !== null
          ? ([parseDecimal(row.l), parseDecimal(row.w), parseDecimal(row.h)] as const)
          : null;
      out.set(row.id, {
        variant_id: row.id,
        product_id: row.product_id,
        requires_shipping: row.requires,
        weight: row.weight === null ? 0n : parseDecimal(row.weight),
        dims: sides
          ? ([...sides].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)) as [bigint, bigint, bigint])
          : null,
      });
    }
    return out;
  }

  async taxClassExists(id: string): Promise<boolean> {
    const rows = await db.execute(sql`select 1 from tax_class where id = ${id}::uuid limit 1`);
    return rows.rows.length > 0;
  }

  async productsExist(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const list = sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const rows = await db.execute<{ id: string }>(
      sql`select id from product where id in (${list}) and deleted_at is null`,
    );
    return new Set(rows.rows.map((row) => row.id));
  }
}

/**
 * The F10 facts delivery options read (§8.4 A and B, §8.9): click & collect points, the warehouses
 * that can ship a cart to a destination, and warehouse calendars. In-process calls into F10.
 */
export interface ShippingInventory {
  pickupPoints(query: PickupQuery): ReturnType<PickupService['pickupPoints']>;
  fulfillableWarehouses(
    query: Parameters<PickupService['fulfillableWarehouses']>[0],
  ): ReturnType<PickupService['fulfillableWarehouses']>;
  calendars(warehouseIds: readonly string[]): Promise<Map<string, WarehouseCalendar>>;
}

export class F10ShippingInventory implements ShippingInventory {
  private service: PickupService | undefined;

  private get pickup(): PickupService {
    this.service ??= pickupService(resolveInventoryDependencies());
    return this.service;
  }

  pickupPoints(query: PickupQuery) {
    return this.pickup.pickupPoints(query);
  }

  fulfillableWarehouses(query: Parameters<PickupService['fulfillableWarehouses']>[0]) {
    return this.pickup.fulfillableWarehouses(query);
  }

  calendars(warehouseIds: readonly string[]) {
    return warehouseCalendars(warehouseIds);
  }
}

/** What a pickup-point selection must satisfy (BR-F17-28). */
export type PickupPointRequirement = {
  provider: string | null;
  types: readonly string[];
  country: string | null;
};

/**
 * Carrier pickup points (lockers, parcel shops) behind `<provider>:<external id>` ids. F17.9 backs
 * it with the `pickup_point` cache; `validate` returns the point snapshot or throws
 * `PICKUP_POINT_INCOMPATIBLE`.
 */
export interface PickupPointDirectory {
  validate(id: string, requirement: PickupPointRequirement): Promise<Record<string, unknown>>;
}

/** Before F17.9: only the provider of the id is checked; the snapshot is the id itself. */
export class ProviderPrefixPickupPoints implements PickupPointDirectory {
  validate(id: string, requirement: PickupPointRequirement): Promise<Record<string, unknown>> {
    const at = id.indexOf(':');
    const provider = at > 0 ? id.slice(0, at) : '';
    if (provider === '' || provider !== requirement.provider || at === id.length - 1) {
      return Promise.reject(shippingError('PICKUP_POINT_INCOMPATIBLE', 'pickup_point_id'));
    }
    return Promise.resolve({ id, provider, external_id: id.slice(at + 1) });
  }
}

export type ShippingDependencies = {
  audit: AuditWriter;
  references: ShippingReferences;
  blockers: ZoneBlockers;
  methodBlockers: MethodBlockers;
  catalog: ShippingCatalog;
  inventory: ShippingInventory;
  pickupPoints: PickupPointDirectory;
  /** F17.7: the carrier adapter facade (F24 connections, app carriers, breaker, health). */
  carriers: CarrierRuntime;
  now: () => Date;
};

export type ShippingModuleOptions = Partial<Omit<ShippingDependencies, 'carriers'>> & {
  /** F24 `IntegrationService` for connection-bound carriers; bound at startup when omitted. */
  carrierConnectors?: CarrierConnectors;
  /** The `carrier.*` sync extension points of app carriers (F04.11). */
  appCarriers?: AppCarriers;
};

export function resolveShippingDependencies(
  options: ShippingModuleOptions = {},
): ShippingDependencies {
  const now = options.now ?? (() => new Date());
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbShippingReferences(),
    blockers: options.blockers ?? new NoZoneBlockers(),
    methodBlockers: options.methodBlockers ?? new NoMethodBlockers(),
    catalog: options.catalog ?? new DbShippingCatalog(),
    inventory: options.inventory ?? new F10ShippingInventory(),
    pickupPoints: options.pickupPoints ?? new ProviderPrefixPickupPoints(),
    carriers: new CarrierRuntime({
      connectors: options.carrierConnectors ?? new LateBoundCarrierConnectors(),
      apps: options.appCarriers ?? new NoAppCarriers(),
      breakers: new CarrierBreakers(() => now().getTime()),
      now,
    }),
    now,
  };
}
