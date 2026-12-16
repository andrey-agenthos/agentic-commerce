import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation } from '../columns.js';
import { environment } from './tenancy.js';

// F17 shipping & delivery, slice F17.5: the boxes a store ships in (`pkg`, §5.11). The packing
// estimate of §8.7 reads the active packages; inner sides are stored longest first.

export const PACKAGE_TYPES = ['box', 'envelope', 'soft_pack', 'tube', 'pallet'] as const;
export type PackageType = (typeof PACKAGE_TYPES)[number];

/** F17 §5.11 `shipping_package` (`pkg`). */
export const shippingPackage = pgTable(
  'shipping_package',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').$type<PackageType>().notNull().default('box'),
    inner_length_mm: numeric('inner_length_mm', { precision: 10, scale: 2 }).notNull(),
    inner_width_mm: numeric('inner_width_mm', { precision: 10, scale: 2 }).notNull(),
    inner_height_mm: numeric('inner_height_mm', { precision: 10, scale: 2 }).notNull(),
    outer_length_mm: numeric('outer_length_mm', { precision: 10, scale: 2 }),
    outer_width_mm: numeric('outer_width_mm', { precision: 10, scale: 2 }),
    outer_height_mm: numeric('outer_height_mm', { precision: 10, scale: 2 }),
    tare_weight_grams: numeric('tare_weight_grams', { precision: 12, scale: 3 })
      .notNull()
      .default('0'),
    max_weight_grams: numeric('max_weight_grams', { precision: 12, scale: 3 }),
    /** Carrier key → the carrier's predefined package type, e.g. `{ "inpost": "B" }`. */
    carrier_package_codes: jsonb('carrier_package_codes')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    is_default: boolean('is_default').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check('pkg_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('pkg_type_enum', sql`${t.type} IN ('box', 'envelope', 'soft_pack', 'tube', 'pallet')`),
    check(
      'pkg_inner_positive',
      sql`${t.inner_length_mm} > 0 AND ${t.inner_width_mm} > 0 AND ${t.inner_height_mm} > 0`,
    ),
    check(
      'pkg_inner_sorted',
      sql`${t.inner_length_mm} >= ${t.inner_width_mm} AND ${t.inner_width_mm} >= ${t.inner_height_mm}`,
    ),
    check(
      'pkg_outer_complete',
      sql`(${t.outer_length_mm} IS NULL) = (${t.outer_width_mm} IS NULL)
        AND (${t.outer_width_mm} IS NULL) = (${t.outer_height_mm} IS NULL)`,
    ),
    check(
      'pkg_outer_not_smaller',
      sql`${t.outer_length_mm} IS NULL OR (${t.outer_length_mm} >= ${t.inner_length_mm}
        AND ${t.outer_width_mm} >= ${t.inner_width_mm} AND ${t.outer_height_mm} >= ${t.inner_height_mm})`,
    ),
    check('pkg_tare_nonnegative', sql`${t.tare_weight_grams} >= 0`),
    check(
      'pkg_max_weight_above_tare',
      sql`${t.max_weight_grams} IS NULL OR ${t.max_weight_grams} > ${t.tare_weight_grams}`,
    ),
    uniqueIndex('ux_pkg_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('ux_pkg_default')
      .on(t.environment_id)
      .where(sql`${t.is_default}`),
  ],
);
export type ShippingPackageRow = typeof shippingPackage.$inferSelect;
