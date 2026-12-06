import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';

// Ports of the inventory module (F10.2, F10.3). Modules that do not exist yet plug in through them.

export interface InventoryReferences {
  /**
   * The currency stock costs are kept in (F22 `analytics_settings.reporting_currency`, §8.16, open
   * question 8). Null when none is known; the caller then must name the currency itself.
   */
  reportingCurrency(): Promise<string | null>;
}

/** F22 is not built: the currency of the default channel, else of the oldest channel. */
export class DbInventoryReferences implements InventoryReferences {
  async reportingCurrency(): Promise<string | null> {
    const rows = await db
      .select({ currency: schema.channel.currency_code })
      .from(schema.channel)
      .orderBy(sql`${schema.channel.is_default} desc, ${schema.channel.created_at} asc`)
      .limit(1);
    return rows[0]?.currency ?? null;
  }
}

export type InventoryDependencies = {
  audit: AuditWriter;
  references: InventoryReferences;
};

export type InventoryModuleOptions = Partial<InventoryDependencies>;

export function resolveInventoryDependencies(
  options: InventoryModuleOptions = {},
): InventoryDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbInventoryReferences(),
  };
}
