import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz } from '../columns.js';
import { attribute, attributeValue } from './attributes.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';

// F06 §5.10–5.11 (slice F06.6): the values products and variants hold. One row per held value;
// the assignment service (`apps/api/src/attributes/assignments.ts`) is the only writer.
// `page_attribute_value` (§5.12) arrives with the F21 page tables.

/** F06 §5.10. */
export const productAttributeValue = pgTable(
  'product_attribute_value',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    attribute_value_id: uuid('attribute_value_id')
      .notNull()
      .references(() => attributeValue.id, { onDelete: 'cascade' }),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_id, t.attribute_id, t.attribute_value_id] }),
    check('product_attribute_value_sort_order', sql`${t.sort_order} BETWEEN 0 AND 99`),
    index('ix_product_attribute_value_value').on(
      t.environment_id,
      t.attribute_value_id,
      t.product_id,
    ),
    index('ix_product_attribute_value_attribute').on(
      t.environment_id,
      t.attribute_id,
      t.product_id,
    ),
  ],
);

/** F06 §5.11. `product_id` is the variant's product, kept in step by the assignment service. */
export const variantAttributeValue = pgTable(
  'variant_attribute_value',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    attribute_value_id: uuid('attribute_value_id')
      .notNull()
      .references(() => attributeValue.id, { onDelete: 'cascade' }),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.attribute_id, t.attribute_value_id] }),
    check('variant_attribute_value_sort_order', sql`${t.sort_order} BETWEEN 0 AND 99`),
    index('ix_variant_attribute_value_value').on(
      t.environment_id,
      t.attribute_value_id,
      t.variant_id,
    ),
    index('ix_variant_attribute_value_product').on(t.environment_id, t.product_id, t.attribute_id),
    index('ix_variant_attribute_value_attribute').on(
      t.environment_id,
      t.attribute_id,
      t.variant_id,
    ),
  ],
);

export type ProductAttributeValueRow = typeof productAttributeValue.$inferSelect;
export type VariantAttributeValueRow = typeof variantAttributeValue.$inferSelect;
