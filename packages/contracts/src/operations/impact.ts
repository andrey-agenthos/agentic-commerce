// F06 §8.8 / §7.2: the ImpactReport every schema-changing operation returns for `dry_run` (and
// for a call without `confirm`), and the shape of its async hand-off. Used by the product type
// operations (F06.5, F06.7), value merge and delete (F06.7) and attribute delete.
import { z } from 'zod';

const Json = z.record(z.string(), z.unknown());

export const SCHEMA_CHANGE_SYNC_LIMIT = 10_000;
export const SCHEMA_CHANGE_BULK_KIND = 'attribute_schema_change';

/** A note on a change that went through, with a machine-readable code and its parameters. */
export const ImpactWarningSchema = z.object({ code: z.string(), details: Json.optional() });

/** What other modules say uses an attribute or value (registered reference providers, §8.8). */
export const ImpactReferencesSchema = z.object({
  collection_rules: z.array(Json).optional(),
  category_facet_configs: z.array(Json).optional(),
  promotion_rules: z.array(Json).optional(),
  voucher_applicability: z.array(Json).optional(),
  relation_rules: z.array(Json).optional(),
  search_settings: z.boolean().optional(),
});
export type ImpactReferences = z.infer<typeof ImpactReferencesSchema>;

export const ImpactReportSchema = z.object({
  operation: z.string(),
  blocked: z.boolean(),
  blocking_reasons: z.array(z.object({ code: z.string(), details: Json.optional() })),
  affected: z.object({
    product_types: z.number().int(),
    products: z.number().int(),
    variants: z.number().int(),
    pages: z.number().int(),
    assignments: z.number().int(),
    owned_values_deleted: z.number().int(),
    published_products: z.number().int().optional(),
    products_becoming_incomplete: z.number().int().optional(),
  }),
  references: ImpactReferencesSchema,
  /** `async` above 10 000 affected assignments: an F23 `bulk_operation` runs the change under a lock. */
  execution: z.enum(['sync', 'async']),
  /** `bop_…` of the queued job, on a confirmed async change. */
  bulk_operation_id: z.string().optional(),
  warnings: z.array(ImpactWarningSchema),
});
export type ImpactReport = z.infer<typeof ImpactReportSchema>;
