import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { citext } from './identity.js';
import { environment } from './tenancy.js';

// F06 §5 attributes and values (slice F06.1). The tables carry every column of the spec, so the
// later slices (free-value types F06.2, reference types F06.3) only add behaviour. Foreign keys to
// tables other modules own (`asset`, `product`, `product_variant`, `category`, `collection`, `page`,
// `brand`) are plain uuid columns until those tables exist; the module that
// lands them adds the constraint in its own migration.

export const ATTRIBUTE_TYPES = ['product_type', 'page_type', 'customer_type'] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

export const INPUT_TYPES = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'plain_text',
  'rich_text',
  'numeric',
  'date',
  'date_time',
  'file',
  'reference',
  'multi_reference',
  'url',
  'email',
] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export const ENTITY_TYPES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'page',
  'brand',
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const UNIT_SYSTEMS = [
  'none',
  'weight',
  'length',
  'area',
  'volume',
  'temperature',
  'time',
  'data_size',
  'custom',
] as const;
export type UnitSystem = (typeof UNIT_SYSTEMS)[number];

export const SEARCH_WEIGHTS = ['none', 'low', 'medium', 'high'] as const;
export type SearchWeight = (typeof SEARCH_WEIGHTS)[number];

export const VALUE_SORTS = ['manual', 'alphabetical', 'numeric_aware'] as const;
export type ValueSort = (typeof VALUE_SORTS)[number];

export const FACET_DISPLAYS = [
  'auto',
  'checkbox',
  'radio',
  'swatch',
  'buttons',
  'range_slider',
  'range_buckets',
  'toggle',
  'date_range',
] as const;
export type FacetDisplay = (typeof FACET_DISPLAYS)[number];

export const ATTRIBUTE_TRANSLATION_STATUSES = ['draft', 'published'] as const;
export const TRANSLATED_BY = ['human', 'machine'] as const;

export const ATTRIBUTE_GROUP_APPLIES_TO = [
  'product_type',
  'page_type',
  'customer_type',
  'both',
  'any',
] as const;
export type AttributeGroupAppliesTo = (typeof ATTRIBUTE_GROUP_APPLIES_TO)[number];

export type RangeBucket = {
  from?: string | undefined;
  to?: string | undefined;
  label?: string | undefined;
};

/** F06 §5.5: dashboard sections and storefront specification groups. */
export const attributeGroup = pgTable(
  'attribute_group',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    sort_order: integer('sort_order').notNull().default(0),
    is_collapsed_by_default: boolean('is_collapsed_by_default').notNull().default(false),
    visible_in_storefront: boolean('visible_in_storefront').notNull().default(true),
    applies_to: text('applies_to', { enum: ATTRIBUTE_GROUP_APPLIES_TO })
      .notNull()
      .default('product_type'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('attribute_group_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('attribute_group_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 100`),
    check('attribute_group_description_length', sql`char_length(${t.description}) <= 500`),
    uniqueIndex('ux_attribute_group_slug').on(t.environment_id, t.slug),
    index('ix_attribute_group_sort').on(t.environment_id, t.sort_order),
  ],
);

/** F06 §5.6 (new in the registry, OQ-F06-01). */
export const attributeGroupTranslation = pgTable(
  'attribute_group_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attribute_group_id: uuid('attribute_group_id')
      .notNull()
      .references(() => attributeGroup.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: text('description'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: ATTRIBUTE_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.attribute_group_id, t.locale] }),
    check('attribute_group_translation_name_length', sql`char_length(${t.name}) <= 100`),
    check(
      'attribute_group_translation_description_length',
      sql`char_length(${t.description}) <= 500`,
    ),
    index('ix_attribute_group_translation_locale').on(t.environment_id, t.locale),
  ],
);

export const attribute = pgTable(
  'attribute',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attribute_type: text('attribute_type', { enum: ATTRIBUTE_TYPES })
      .notNull()
      .default('product_type'),
    input_type: text('input_type', { enum: INPUT_TYPES }).notNull(),
    entity_type: text('entity_type', { enum: ENTITY_TYPES }),
    reference_type_ids: uuid('reference_type_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    previous_slugs: text('previous_slugs')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    description: text('description'),
    help_text: text('help_text'),
    placeholder: text('placeholder'),
    attribute_group_id: uuid('attribute_group_id').references(() => attributeGroup.id, {
      onDelete: 'set null',
    }),
    unit_system: text('unit_system', { enum: UNIT_SYSTEMS }).notNull().default('none'),
    unit: text('unit'),
    unit_label: text('unit_label'),
    input_config: jsonb('input_config')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    default_value: jsonb('default_value').$type<Record<string, unknown>>(),
    value_required: boolean('value_required').notNull().default(false),
    visible_in_storefront: boolean('visible_in_storefront').notNull().default(true),
    filterable_in_storefront: boolean('filterable_in_storefront').notNull().default(false),
    /** B1A.4: shown as a chip or flag on product cards and the product page. */
    badge_in_storefront: boolean('badge_in_storefront').notNull().default(false),
    filterable_in_dashboard: boolean('filterable_in_dashboard').notNull().default(true),
    available_in_grid: boolean('available_in_grid').notNull().default(true),
    storefront_search_weight: text('storefront_search_weight', { enum: SEARCH_WEIGHTS })
      .notNull()
      .default('none'),
    is_unique: boolean('is_unique').notNull().default(false),
    value_sort: text('value_sort', { enum: VALUE_SORTS }).notNull().default('manual'),
    facet_display: text('facet_display', { enum: FACET_DISPLAYS }).notNull().default('auto'),
    range_buckets: jsonb('range_buckets').$type<RangeBucket[]>(),
    external_reference: text('external_reference'),
    value_count: integer('value_count').notNull().default(0),
    usage_count: integer('usage_count').notNull().default(0),
    assigned_type_count: integer('assigned_type_count').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check('attribute_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 255`),
    check('attribute_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 100`),
    check('attribute_description_length', sql`char_length(${t.description}) <= 1000`),
    check('attribute_help_text_length', sql`char_length(${t.help_text}) <= 500`),
    check('attribute_placeholder_length', sql`char_length(${t.placeholder}) <= 255`),
    check('attribute_previous_slugs_size', sql`cardinality(${t.previous_slugs}) <= 10`),
    check('attribute_reference_type_ids_size', sql`cardinality(${t.reference_type_ids}) <= 100`),
    check(
      'attribute_entity_type_iff_reference',
      sql`(${t.entity_type} IS NOT NULL) = (${t.input_type} IN ('reference', 'multi_reference'))`,
    ),
    check(
      'attribute_unit_system_numeric_only',
      sql`${t.unit_system} = 'none' OR ${t.input_type} = 'numeric'`,
    ),
    check(
      'attribute_unit_iff_catalog_system',
      sql`(${t.unit} IS NOT NULL) = (${t.unit_system} NOT IN ('none', 'custom'))`,
    ),
    check(
      'attribute_unit_label_iff_custom',
      sql`(${t.unit_label} IS NOT NULL) = (${t.unit_system} = 'custom')`,
    ),
    check('attribute_unit_label_length', sql`char_length(${t.unit_label}) <= 32`),
    check('attribute_external_reference_length', sql`char_length(${t.external_reference}) <= 255`),
    check(
      'attribute_range_buckets_size',
      sql`${t.range_buckets} IS NULL OR (jsonb_typeof(${t.range_buckets}) = 'array' AND jsonb_array_length(${t.range_buckets}) <= 20)`,
    ),
    check(
      'attribute_counts_non_negative',
      sql`${t.value_count} >= 0 AND ${t.usage_count} >= 0 AND ${t.assigned_type_count} >= 0`,
    ),
    check(
      'attribute_filterable_requires_visible',
      sql`NOT ${t.filterable_in_storefront} OR ${t.visible_in_storefront}`,
    ),
    uniqueIndex('ux_attribute_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_attribute_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_attribute_previous_slugs').using('gin', t.environment_id, t.previous_slugs),
    index('ix_attribute_type_input').on(t.environment_id, t.attribute_type, t.input_type),
    index('ix_attribute_filterable_storefront')
      .on(t.environment_id, t.filterable_in_storefront)
      .where(sql`${t.filterable_in_storefront}`),
    index('ix_attribute_group').on(t.environment_id, t.attribute_group_id),
    index('ix_attribute_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
  ],
);

export const attributeTranslation = pgTable(
  'attribute_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    help_text: text('help_text'),
    placeholder: text('placeholder'),
    unit_label: text('unit_label'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: ATTRIBUTE_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.attribute_id, t.locale] }),
    check('attribute_translation_name_length', sql`char_length(${t.name}) <= 255`),
    check('attribute_translation_help_text_length', sql`char_length(${t.help_text}) <= 500`),
    check('attribute_translation_placeholder_length', sql`char_length(${t.placeholder}) <= 255`),
    check('attribute_translation_unit_label_length', sql`char_length(${t.unit_label}) <= 32`),
    index('ix_attribute_translation_locale').on(t.environment_id, t.locale),
  ],
);

/** Columns whose presence depends on the value kind (F06 §5.3 CHECK block). */
const TYPED = [
  'boolean_value',
  'plain_text',
  'rich_text',
  'rich_text_plaintext',
  'numeric_value',
  'numeric_value_base',
  'date_value',
  'date_time_value',
  'file_asset_id',
  'url_value',
  'email_value',
] as const;
const SWATCH = ['swatch_hex', 'swatch_asset_id'] as const;
const OWNER = ['owner_product_id', 'owner_variant_id', 'owner_page_id'] as const;
const REFERENCE = [
  'reference_product_id',
  'reference_variant_id',
  'reference_category_id',
  'reference_collection_id',
  'reference_page_id',
  'reference_brand_id',
] as const;
const ALL_KIND_COLUMNS: readonly string[] = [...TYPED, ...SWATCH, ...OWNER, ...REFERENCE];

/**
 * One branch of the per-kind CHECK: `required` columns are NOT NULL, `allowed` may be either, every
 * other kind-specific column is NULL. `owned` rows have exactly one owner, the others none.
 */
function kindBranch(
  kinds: readonly string[],
  opts: {
    required?: readonly string[];
    allowed?: readonly string[];
    slug: string;
    owned?: boolean;
  },
): string {
  const required = opts.required ?? [];
  const allowed = opts.allowed ?? [];
  const nulls = ALL_KIND_COLUMNS.filter(
    (c) =>
      !required.includes(c) && !allowed.includes(c) && !(opts.owned && OWNER.includes(c as never)),
  );
  const parts = [
    `value_kind IN (${kinds.map((k) => `'${k}'`).join(', ')})`,
    opts.slug,
    ...required.map((c) => `${c} IS NOT NULL`),
    ...nulls.map((c) => `${c} IS NULL`),
  ];
  if (opts.owned) parts.push(`num_nonnulls(${OWNER.join(', ')}) = 1`, 'is_archived = false');
  return `(${parts.join(' AND ')})`;
}

const VALUE_KIND_CHECK = [
  kindBranch(['dropdown', 'multiselect'], { slug: 'slug IS NOT NULL' }),
  kindBranch(['swatch'], {
    slug: 'slug IS NOT NULL AND (swatch_hex IS NOT NULL OR swatch_asset_id IS NOT NULL)',
    allowed: SWATCH,
  }),
  kindBranch(['boolean'], {
    slug: "slug IN ('true', 'false') AND boolean_value = (slug = 'true')",
    required: ['boolean_value'],
  }),
  kindBranch(['reference', 'multi_reference'], {
    slug: 'slug IS NOT NULL AND num_nonnulls(' + REFERENCE.join(', ') + ') = 1',
    allowed: REFERENCE,
  }),
  kindBranch(['plain_text'], { slug: 'slug IS NULL', required: ['plain_text'], owned: true }),
  kindBranch(['rich_text'], {
    slug: 'slug IS NULL',
    required: ['rich_text'],
    allowed: ['rich_text_plaintext'],
    owned: true,
  }),
  kindBranch(['numeric'], {
    slug: 'slug IS NULL',
    required: ['numeric_value', 'numeric_value_base'],
    owned: true,
  }),
  kindBranch(['date'], { slug: 'slug IS NULL', required: ['date_value'], owned: true }),
  kindBranch(['date_time'], { slug: 'slug IS NULL', required: ['date_time_value'], owned: true }),
  kindBranch(['file'], { slug: 'slug IS NULL', required: ['file_asset_id'], owned: true }),
  kindBranch(['url'], { slug: 'slug IS NULL', required: ['url_value'], owned: true }),
  kindBranch(['email'], { slug: 'slug IS NULL', required: ['email_value'], owned: true }),
].join(' OR ');

export const attributeValue = pgTable(
  'attribute_value',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    value_kind: text('value_kind', { enum: INPUT_TYPES }).notNull(),
    name: text('name').notNull(),
    slug: text('slug'),
    previous_slugs: text('previous_slugs')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    sort_order: integer('sort_order').notNull().default(0),
    is_archived: boolean('is_archived').notNull().default(false),
    swatch_hex: text('swatch_hex'),
    swatch_asset_id: uuid('swatch_asset_id'),
    boolean_value: boolean('boolean_value'),
    plain_text: text('plain_text'),
    rich_text: jsonb('rich_text').$type<Record<string, unknown>>(),
    rich_text_plaintext: text('rich_text_plaintext'),
    numeric_value: numeric('numeric_value', { precision: 20, scale: 6 }),
    numeric_value_base: numeric('numeric_value_base', { precision: 30, scale: 9 }),
    date_value: date('date_value', { mode: 'string' }),
    date_time_value: timestamptz('date_time_value'),
    file_asset_id: uuid('file_asset_id'),
    url_value: text('url_value'),
    email_value: citext('email_value'),
    reference_product_id: uuid('reference_product_id'),
    reference_variant_id: uuid('reference_variant_id'),
    reference_category_id: uuid('reference_category_id'),
    reference_collection_id: uuid('reference_collection_id'),
    reference_page_id: uuid('reference_page_id'),
    reference_brand_id: uuid('reference_brand_id'),
    owner_product_id: uuid('owner_product_id'),
    owner_variant_id: uuid('owner_variant_id'),
    owner_page_id: uuid('owner_page_id'),
    unique_key: text('unique_key'),
    usage_count: integer('usage_count').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('attribute_value_kind', sql.raw(`(${VALUE_KIND_CHECK})`)),
    check('attribute_value_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 255`),
    check('attribute_value_previous_slugs_size', sql`cardinality(${t.previous_slugs}) <= 10`),
    check(
      'attribute_value_swatch_hex_format',
      sql`${t.swatch_hex} IS NULL OR ${t.swatch_hex} ~ '^#[0-9A-F]{6}([0-9A-F]{2})?$'`,
    ),
    check(
      'attribute_value_plain_text_length',
      sql`${t.plain_text} IS NULL OR char_length(${t.plain_text}) <= 10000`,
    ),
    check(
      'attribute_value_url_length',
      sql`${t.url_value} IS NULL OR char_length(${t.url_value}) <= 2048`,
    ),
    check(
      'attribute_value_email_length',
      sql`${t.email_value} IS NULL OR char_length(${t.email_value}::text) <= 254`,
    ),
    check('attribute_value_usage_count', sql`${t.usage_count} >= 0`),
    check(
      'attribute_value_external_reference_length',
      sql`char_length(${t.external_reference}) <= 255`,
    ),
    uniqueIndex('ux_attribute_value_slug')
      .on(t.environment_id, t.attribute_id, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
    // BR-F06-12: one "Navy" per attribute among the choices a person picks from.
    uniqueIndex('ux_attribute_value_name')
      .on(t.environment_id, t.attribute_id, sql`lower(${t.name})`)
      .where(sql`${t.value_kind} IN ('dropdown', 'multiselect', 'swatch', 'boolean')`),
    uniqueIndex('ux_attribute_value_external_reference')
      .on(t.environment_id, t.attribute_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_product')
      .on(t.environment_id, t.attribute_id, t.reference_product_id)
      .where(sql`${t.reference_product_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_variant')
      .on(t.environment_id, t.attribute_id, t.reference_variant_id)
      .where(sql`${t.reference_variant_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_category')
      .on(t.environment_id, t.attribute_id, t.reference_category_id)
      .where(sql`${t.reference_category_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_collection')
      .on(t.environment_id, t.attribute_id, t.reference_collection_id)
      .where(sql`${t.reference_collection_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_page')
      .on(t.environment_id, t.attribute_id, t.reference_page_id)
      .where(sql`${t.reference_page_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_reference_brand')
      .on(t.environment_id, t.attribute_id, t.reference_brand_id)
      .where(sql`${t.reference_brand_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_boolean')
      .on(t.environment_id, t.attribute_id, t.boolean_value)
      .where(sql`${t.value_kind} = 'boolean'`),
    uniqueIndex('ux_attribute_value_unique_key')
      .on(t.environment_id, t.attribute_id, t.unique_key)
      .where(sql`${t.unique_key} IS NOT NULL`),
    // An owner has at most one owned row per attribute (all owned types are single-valued).
    uniqueIndex('ux_attribute_value_owner_product')
      .on(t.environment_id, t.attribute_id, t.owner_product_id)
      .where(sql`${t.owner_product_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_owner_variant')
      .on(t.environment_id, t.attribute_id, t.owner_variant_id)
      .where(sql`${t.owner_variant_id} IS NOT NULL`),
    uniqueIndex('ux_attribute_value_owner_page')
      .on(t.environment_id, t.attribute_id, t.owner_page_id)
      .where(sql`${t.owner_page_id} IS NOT NULL`),
    index('ix_attribute_value_sort').on(t.environment_id, t.attribute_id, t.sort_order),
    index('ix_attribute_value_numeric')
      .on(t.environment_id, t.attribute_id, t.numeric_value_base)
      .where(sql`${t.numeric_value_base} IS NOT NULL`),
    index('ix_attribute_value_date').on(t.environment_id, t.attribute_id, t.date_value),
    index('ix_attribute_value_date_time').on(t.environment_id, t.attribute_id, t.date_time_value),
    index('ix_attribute_value_previous_slugs').using('gin', t.environment_id, t.previous_slugs),
    index('ix_attribute_value_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('ix_attribute_value_file_asset').on(t.environment_id, t.file_asset_id),
    index('ix_attribute_value_swatch_asset').on(t.environment_id, t.swatch_asset_id),
  ],
);

export const attributeValueTranslation = pgTable(
  'attribute_value_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attribute_value_id: uuid('attribute_value_id')
      .notNull()
      .references(() => attributeValue.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    plain_text: text('plain_text'),
    rich_text: jsonb('rich_text').$type<Record<string, unknown>>(),
    rich_text_plaintext: text('rich_text_plaintext'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: ATTRIBUTE_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.attribute_value_id, t.locale] }),
    check('attribute_value_translation_name_length', sql`char_length(${t.name}) <= 255`),
    index('ix_attribute_value_translation_locale').on(t.environment_id, t.locale),
  ],
);

export const PRODUCT_TYPE_KINDS = [
  'standard',
  'gift_card',
  'bundle',
  'digital',
  'service',
] as const;
export type ProductTypeKind = (typeof PRODUCT_TYPE_KINDS)[number];
export const SELECTION_DISPLAYS = ['auto', 'dropdown', 'buttons', 'swatch', 'image'] as const;
export type SelectionDisplay = (typeof SELECTION_DISPLAYS)[number];

/** F06 §5.7. `tax_class_id` is a plain uuid until F12 lands `tax_class` (its migration adds the FK). */
export const productType = pgTable(
  'product_type',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    kind: text('kind', { enum: PRODUCT_TYPE_KINDS }).notNull().default('standard'),
    has_variants: boolean('has_variants').notNull().default(true),
    is_shipping_required: boolean('is_shipping_required').notNull().default(true),
    tax_class_id: uuid('tax_class_id'),
    default_weight_grams: numeric('default_weight_grams', { precision: 12, scale: 3 }),
    default_length_mm: numeric('default_length_mm', { precision: 10, scale: 2 }),
    default_width_mm: numeric('default_width_mm', { precision: 10, scale: 2 }),
    default_height_mm: numeric('default_height_mm', { precision: 10, scale: 2 }),
    track_inventory_default: boolean('track_inventory_default'),
    variant_name_template: text('variant_name_template'),
    sku_template: text('sku_template'),
    variant_selection_count: smallint('variant_selection_count').notNull().default(0),
    product_count: integer('product_count').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('product_type_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 255`),
    check('product_type_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 100`),
    check('product_type_description_length', sql`char_length(${t.description}) <= 2000`),
    check(
      'product_type_default_weight_range',
      sql`${t.default_weight_grams} IS NULL OR ${t.default_weight_grams} BETWEEN 0 AND 10000000`,
    ),
    check(
      'product_type_default_dimensions_non_negative',
      sql`coalesce(${t.default_length_mm}, 0) >= 0 AND coalesce(${t.default_width_mm}, 0) >= 0 AND coalesce(${t.default_height_mm}, 0) >= 0`,
    ),
    check(
      'product_type_template_length',
      sql`char_length(${t.variant_name_template}) <= 255 AND char_length(${t.sku_template}) <= 255`,
    ),
    check(
      'product_type_shipping_by_kind',
      sql`NOT (${t.kind} IN ('digital', 'service') AND ${t.is_shipping_required})`,
    ),
    check(
      'product_type_service_tracks_no_inventory',
      sql`NOT (${t.kind} = 'service' AND ${t.track_inventory_default} IS DISTINCT FROM false)`,
    ),
    check(
      'product_type_selection_count_range',
      sql`${t.variant_selection_count} BETWEEN 0 AND 5 AND (${t.has_variants} OR ${t.variant_selection_count} = 0)`,
    ),
    check('product_type_product_count_non_negative', sql`${t.product_count} >= 0`),
    check(
      'product_type_external_reference_length',
      sql`char_length(${t.external_reference}) <= 255`,
    ),
    uniqueIndex('ux_product_type_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_product_type_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('ux_product_type_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_product_type_kind').on(t.environment_id, t.kind),
  ],
);

/** F06 §5.8: product-level attributes of a type. */
export const productTypeAttribute = pgTable(
  'product_type_attribute',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_type_id: uuid('product_type_id')
      .notNull()
      .references(() => productType.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    sort_order: integer('sort_order').notNull().default(0),
    attribute_group_id: uuid('attribute_group_id').references(() => attributeGroup.id, {
      onDelete: 'set null',
    }),
    value_required_override: boolean('value_required_override'),
    /** B1A.4: a key specification of the type (≤ 6 per type across both levels). */
    is_key_spec: boolean('is_key_spec').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_type_id, t.attribute_id] }),
    check('product_type_attribute_sort_order', sql`${t.sort_order} >= 0`),
    index('ix_product_type_attribute_attribute').on(t.environment_id, t.attribute_id),
    index('ix_product_type_attribute_order').on(t.environment_id, t.product_type_id, t.sort_order),
  ],
);

/** F06 §5.9: variant-level attributes of a type; the selection ones are the variant axes. */
export const productTypeVariantAttribute = pgTable(
  'product_type_variant_attribute',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_type_id: uuid('product_type_id')
      .notNull()
      .references(() => productType.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    sort_order: integer('sort_order').notNull().default(0),
    is_variant_selection: boolean('is_variant_selection').notNull().default(false),
    selection_display: text('selection_display', { enum: SELECTION_DISPLAYS })
      .notNull()
      .default('auto'),
    attribute_group_id: uuid('attribute_group_id').references(() => attributeGroup.id, {
      onDelete: 'set null',
    }),
    value_required_override: boolean('value_required_override'),
    /** B1A.4: a key specification of the type (≤ 6 per type across both levels). */
    is_key_spec: boolean('is_key_spec').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_type_id, t.attribute_id] }),
    check('product_type_variant_attribute_sort_order', sql`${t.sort_order} >= 0`),
    index('ix_product_type_variant_attribute_attribute').on(t.environment_id, t.attribute_id),
    index('ix_product_type_variant_attribute_order').on(
      t.environment_id,
      t.product_type_id,
      t.sort_order,
    ),
    index('ix_product_type_variant_attribute_selection')
      .on(t.environment_id, t.product_type_id)
      .where(sql`${t.is_variant_selection}`),
  ],
);

export type AttributeRow = typeof attribute.$inferSelect;
export type ProductTypeRow = typeof productType.$inferSelect;
export type ProductTypeAttributeRow = typeof productTypeAttribute.$inferSelect;
export type ProductTypeVariantAttributeRow = typeof productTypeVariantAttribute.$inferSelect;
export type AttributeGroupRow = typeof attributeGroup.$inferSelect;
export type AttributeValueRow = typeof attributeValue.$inferSelect;
