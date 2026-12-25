import { z } from 'zod';
import { registry } from './registry.js';
import { RelationProductSummarySchema } from './merchandising-relation.js';

// F11.18 merchandising overview health (F11 §12.9): how well the catalogue is covered by relations.

/** §12.9: a product with at least this many complements counts as covered. */
export const COMPLEMENTS_TARGET = 3;
/** E8: with fewer orders the co-purchase thresholds rarely pass. */
export const SMALL_STORE_ORDERS = 500;

const CategoryRef = z.object({ id: z.string(), name: z.string() });

export const merchandisingHealth = registry.define({
  name: 'merchandising_health.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Merchandising health',
  summary:
    'Relation coverage of the active products: how many have at least three complements and how many have no relation, the best sellers among those, and category pairs customers buy together that few products link. `orders` is what the last co-purchase run read (null before the first run). Only active relations between active products count.',
  input: z.object({}),
  output: z.object({
    products: z.number().int(),
    with_complements: z.number().int(),
    without_relations: z.number().int(),
    /** Products without a relation, best sellers of the last 30 days first. */
    unrelated: z.array(z.object({ product: RelationProductSummarySchema, units_30d: z.number() })),
    /** `covered` of the `products` of the source category link a product of the target category. */
    opportunities: z.array(
      z.object({
        source_category: CategoryRef,
        target_category: CategoryRef,
        lift: z.string(),
        orders: z.number().int(),
        products: z.number().int(),
        covered: z.number().int(),
      }),
    ),
    orders: z.number().int().nullable(),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/merchandising-health' },
});
