import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz } from '../columns.js';
import { attribute, attributeValue } from './attributes.js';
import { page } from './content.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';

// F06 §5.10–5.12 (slices F06.6 and F21.3): the values products, variants and pages hold. One row per held value;
// the assignment service (`apps/api/src/attributes/assignments.ts`) is the only writer.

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

/** F06 §5.12: what F21 pages hold; the attributes are those of the page type (`page_type_attribute`). */
export const pageAttributeValue = pgTable(
  'page_attribute_value',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    page_id: uuid('page_id')
      .notNull()
      .references(() => page.id, { onDelete: 'cascade' }),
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
    primaryKey({ columns: [t.page_id, t.attribute_id, t.attribute_value_id] }),
    check('page_attribute_value_sort_order', sql`${t.sort_order} BETWEEN 0 AND 99`),
    index('ix_page_attribute_value_value').on(t.environment_id, t.attribute_value_id, t.page_id),
    index('ix_page_attribute_value_attribute').on(t.environment_id, t.attribute_id, t.page_id),
  ],
);

export type ProductAttributeValueRow = typeof productAttributeValue.$inferSelect;
export type VariantAttributeValueRow = typeof variantAttributeValue.$inferSelect;

export const SCHEMA_CHANGE_SCOPES = ['attribute', 'product_type'] as const;

/**
 * F06 §7.2 (slice F06.7): the lock an async schema change holds on an attribute or a product type
 * so no other schema change touches it (`SCHEMA_CHANGE_IN_PROGRESS`). Rows are written when the
 * change is queued and removed when the job ends, whatever its outcome. Owner edits ignore it.
 */
export const schemaChangeLock = pgTable(
  'schema_change_lock',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    scope_kind: text('scope_kind', { enum: SCHEMA_CHANGE_SCOPES }).notNull(),
    scope_id: uuid('scope_id').notNull(),
    /** `bop_…` of the F23 bulk operation that runs the change. */
    bulk_operation_id: text('bulk_operation_id').notNull(),
    operation: text('operation').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.scope_kind, t.scope_id] }),
    index('ix_schema_change_lock_operation').on(t.environment_id, t.bulk_operation_id),
  ],
);
