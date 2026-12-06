import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';

// Ports of the warehouses module (F10). Modules that do not exist yet plug in through them.

/** One reason a warehouse cannot be deleted (BR-F10-06): `{type:"stock", count}`, `{type:"transfer", ids}`. */
export type WarehouseBlocker = { type: string; count?: number; ids?: string[] };

export interface WarehouseBlockers {
  /**
   * What still ties the warehouse (raw uuid) down: stock quantities (F10.3), open transfers
   * (F10.9), open stocktakes (F10.10), open fulfillments (F18). Empty while those slices are
   * not built.
   */
  find(warehouseId: string): Promise<WarehouseBlocker[]>;
}

export class NoWarehouseBlockers implements WarehouseBlockers {
  find(): Promise<WarehouseBlocker[]> {
    return Promise.resolve([]);
  }
}

/**
 * F10.3: stock rows that still hold units (on hand, allocated, reserved or incoming) tie the
 * warehouse down (BR-F10-06). Open transfers (F10.9), stocktakes (F10.10) and fulfillments (F18)
 * add their blockers when those modules exist.
 */
export class DbWarehouseBlockers implements WarehouseBlockers {
  async find(warehouseId: string): Promise<WarehouseBlocker[]> {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from stock
        where warehouse_id = ${warehouseId}
          and (quantity_on_hand <> 0 or quantity_allocated <> 0
            or quantity_reserved <> 0 or quantity_incoming <> 0)`,
    );
    const count = Number(found.rows[0]?.n ?? 0);
    return count > 0 ? [{ type: 'stock', count }] : [];
  }
}

export type GeocodeResult = {
  latitude: number;
  longitude: number;
  precision: 'rooftop' | 'street' | 'postal_code' | 'city';
};

export interface Geocoder {
  /** Coordinates of the address, or null when no geocoder is connected (F24) or none matches. */
  geocode(address: Record<string, unknown>): Promise<GeocodeResult | null>;
}

/** No geocoder is connected until F24 lands: `warehouse.geocode` answers INTEGRATION_UNAVAILABLE. */
export class NoGeocoder implements Geocoder {
  geocode(): Promise<GeocodeResult | null> {
    return Promise.resolve(null);
  }
}

export interface WarehouseReferences {
  /** The ISO 3166-1 alpha-2 code is a known country (F05). */
  countryExists(code: string): Promise<boolean>;
  /** The IANA time zone default of the store (F05 store settings). */
  storeTimezone(environmentId: string): Promise<string>;
}

export class DbWarehouseReferences implements WarehouseReferences {
  async countryExists(code: string): Promise<boolean> {
    const rows = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code}`)
      .limit(1);
    return rows.length > 0;
  }

  async storeTimezone(environmentId: string): Promise<string> {
    const rows = await db
      .select({ timezone: schema.storeSettings.timezone })
      .from(schema.storeSettings)
      .where(sql`${schema.storeSettings.environment_id} = ${environmentId}`)
      .limit(1);
    return rows[0]?.timezone ?? 'UTC';
  }
}

export type WarehouseDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  references: WarehouseReferences;
  blockers: WarehouseBlockers;
  geocoder: Geocoder;
};

export type WarehousesModuleOptions = Partial<WarehouseDependencies>;

export function resolveWarehouseDependencies(
  options: WarehousesModuleOptions = {},
): WarehouseDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    references: options.references ?? new DbWarehouseReferences(),
    blockers: options.blockers ?? new DbWarehouseBlockers(),
    geocoder: options.geocoder ?? new NoGeocoder(),
  };
}
