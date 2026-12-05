import type { schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';

export type TaxClassReferenceCounts = {
  product_types: number;
  products: number;
  shipping_methods: number;
};

/**
 * What the other modules hold against a tax class (BR-F12-03): product types (F06), products
 * (F07), shipping methods (F17). Until they carry `tax_class_id` nothing refers to a class
 * (91 rule 3); each module's slice swaps in its implementation.
 */
export interface TaxClassReferences {
  counts(classIds: readonly string[]): Promise<Map<string, TaxClassReferenceCounts>>;
  /** Repoints every reference of `from` to `to` (F06/F07/F17 internal ops) and returns how many moved. */
  reassign(from: string, to: string): Promise<TaxClassReferenceCounts>;
}

export const NO_REFERENCES: TaxClassReferenceCounts = {
  product_types: 0,
  products: 0,
  shipping_methods: 0,
};

export class NoTaxClassReferences implements TaxClassReferences {
  counts(classIds: readonly string[]): Promise<Map<string, TaxClassReferenceCounts>> {
    return Promise.resolve(new Map(classIds.map((id) => [id, { ...NO_REFERENCES }])));
  }
  reassign(): Promise<TaxClassReferenceCounts> {
    return Promise.resolve({ ...NO_REFERENCES });
  }
}

export type TaxesDependencies = {
  audit: AuditWriter;
  references: TaxClassReferences;
};

export type TaxClassRow = typeof schema.taxClass.$inferSelect;
export type TaxRateRow = typeof schema.taxClassCountryRate.$inferSelect;
export type TaxConfigurationRow = typeof schema.taxConfiguration.$inferSelect;
