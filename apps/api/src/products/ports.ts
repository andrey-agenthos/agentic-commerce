import { db, eq, schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';

/** What products need of the store settings (F05 `store_settings`, F07 OQ-F07-03). */
export type CatalogSettings = {
  skuRequired: boolean;
  trackInventoryDefault: boolean;
  weightUnit: (typeof schema.WEIGHT_UNITS)[number];
  /** BR-F07-45; F05 has no such setting yet, so it defaults to true. */
  requireCategoryOnPublish: boolean;
  omnibusMode: 'off' | 'eu';
};

export interface CatalogSettingsReader {
  read(environmentId: string): Promise<CatalogSettings>;
}

/** Reads `store_settings` of the environment; defaults when the row is missing. */
export class DatabaseCatalogSettings implements CatalogSettingsReader {
  async read(environmentId: string): Promise<CatalogSettings> {
    const [row] = await db
      .select({
        catalog: schema.storeSettings.catalog_settings,
        weightUnit: schema.storeSettings.weight_unit,
      })
      .from(schema.storeSettings)
      .where(eq(schema.storeSettings.environment_id, environmentId))
      .limit(1);
    const catalog = (row?.catalog ?? {}) as Record<string, unknown>;
    return {
      skuRequired: catalog['sku_required'] === true,
      trackInventoryDefault: catalog['track_inventory_default'] !== false,
      weightUnit: row?.weightUnit ?? 'kg',
      requireCategoryOnPublish: catalog['require_category_on_publish'] !== false,
      omnibusMode: catalog['omnibus_mode'] === 'off' ? 'off' : 'eu',
    };
  }
}

export type ProductDependencies = {
  settings: CatalogSettingsReader;
  audit: AuditWriter;
  /** The clock, replaceable in tests. */
  now: () => Date;
};
