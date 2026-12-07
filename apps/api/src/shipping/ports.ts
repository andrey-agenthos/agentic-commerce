import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';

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

export type ShippingDependencies = {
  audit: AuditWriter;
  references: ShippingReferences;
  blockers: ZoneBlockers;
};

export type ShippingModuleOptions = Partial<ShippingDependencies>;

export function resolveShippingDependencies(
  options: ShippingModuleOptions = {},
): ShippingDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbShippingReferences(),
    blockers: options.blockers ?? new NoZoneBlockers(),
  };
}
