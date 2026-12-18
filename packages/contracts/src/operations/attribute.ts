// F06 §9.1–9.2 attributes and attribute values (slice F06.1), §10 events. Handlers:
// apps/api/src/attributes. Attribute groups (F06.4), product types (F06.5), assignments (F06.6),
// merge and impact analysis (F06.7) add their operations in their own slices.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { ImpactReportSchema } from './impact.js';
import { registry } from './registry.js';

export const ATTRIBUTE_TYPE_VALUES = ['product_type', 'page_type', 'customer_type'] as const;
export const INPUT_TYPE_VALUES = [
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
export const ENTITY_TYPE_VALUES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'page',
  'brand',
] as const;
export const UNIT_SYSTEM_VALUES = [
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
export const SEARCH_WEIGHT_VALUES = ['none', 'low', 'medium', 'high'] as const;
export const VALUE_SORT_VALUES = ['manual', 'alphabetical', 'numeric_aware'] as const;
export const FACET_DISPLAY_VALUES = [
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

/** Maximum rows of a bulk call (F06 §14). */
export const MAX_BULK_ITEMS = 100;
export const MAX_BULK_VALUES = 1000;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `atr_…`, `slug:<slug>` or `ext:<external_reference>` (F06 §9). */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

// ---------------------------------------------------------------------------------------------
// Output shapes

export const TranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  help_text: z.string().nullable().optional(),
  placeholder: z.string().nullable().optional(),
  unit_label: z.string().nullable().optional(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  is_outdated: z.boolean(),
});
export type AttributeTranslation = z.infer<typeof TranslationSchema>;

export const RangeBucketSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  label: z.string().max(100).optional(),
});

export const AttributeValueSchema = z.object({
  id: z.string(),
  attribute_id: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  previous_slugs: z.array(z.string()),
  sort_order: z.number().int(),
  is_archived: z.boolean(),
  swatch: z.object({ hex: z.string().nullable(), asset: z.string().nullable() }).nullable(),
  external_reference: z.string().nullable(),
  usage_count: z.number().int(),
  translations: z.array(
    z.object({
      locale: z.string(),
      name: z.string().nullable(),
      status: z.enum(['draft', 'published']),
      translated_by: z.enum(['human', 'machine']),
      is_outdated: z.boolean(),
    }),
  ),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type AttributeValue = z.infer<typeof AttributeValueSchema>;

export const AttributeSchema = z.object({
  id: z.string(),
  attribute_type: z.enum(ATTRIBUTE_TYPE_VALUES),
  input_type: z.enum(INPUT_TYPE_VALUES),
  entity_type: z.enum(ENTITY_TYPE_VALUES).nullable(),
  reference_type_ids: z.array(z.string()),
  name: z.string(),
  slug: z.string(),
  previous_slugs: z.array(z.string()),
  description: z.string().nullable(),
  help_text: z.string().nullable(),
  placeholder: z.string().nullable(),
  /** The default attribute group (F06.4); null until groups exist. */
  group: z.object({ id: z.string(), slug: z.string(), name: z.string() }).nullable(),
  unit_system: z.enum(UNIT_SYSTEM_VALUES),
  unit: z.string().nullable(),
  unit_label: z.string().nullable(),
  input_config: Json,
  default_value: Json.nullable(),
  value_required: z.boolean(),
  visible_in_storefront: z.boolean(),
  filterable_in_storefront: z.boolean(),
  /** Shown as a chip or flag in the storefront (B1A.4); needs `visible_in_storefront`. */
  badge_in_storefront: z.boolean(),
  filterable_in_dashboard: z.boolean(),
  available_in_grid: z.boolean(),
  storefront_search_weight: z.enum(SEARCH_WEIGHT_VALUES),
  is_unique: z.boolean(),
  value_sort: z.enum(VALUE_SORT_VALUES),
  facet_display: z.enum(FACET_DISPLAY_VALUES),
  range_buckets: z.array(RangeBucketSchema).nullable(),
  external_reference: z.string().nullable(),
  value_count: z.number().int(),
  usage_count: z.number().int(),
  assigned_type_count: z.number().int(),
  translations: z.array(TranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Attribute = z.infer<typeof AttributeSchema>;

/** What a delete would touch (a first cut of the F06.7 ImpactReport). */
export const AttributeImpactSchema = z.object({
  product_types: z.number().int(),
  products: z.number().int(),
  variants: z.number().int(),
  pages: z.number().int(),
  values: z.number().int(),
});

const ItemError = z.object({
  code: z.string(),
  field: z.string().optional(),
  message: z.string(),
  message_key: z.string(),
  details: Json.optional(),
});

// ---------------------------------------------------------------------------------------------
// Input shapes

export const AttributeValueCreateInput = z.object({
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(100).optional(),
  swatch_hex: z.string().max(9).optional(),
  swatch_asset: z.string().max(100).optional(),
  external_reference: z.string().min(1).max(255).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
});

const attributeFields = {
  description: Nullable(z.string().max(1000)),
  help_text: Nullable(z.string().max(500)),
  placeholder: Nullable(z.string().max(255)),
  group_id: Nullable(z.string().max(100)),
  unit_system: z.enum(UNIT_SYSTEM_VALUES).optional(),
  unit: Nullable(z.string().max(32)),
  unit_label: Nullable(z.string().max(32)),
  input_config: Json.optional(),
  default_value: Nullable(Json),
  value_required: z.boolean().optional(),
  visible_in_storefront: z.boolean().optional(),
  filterable_in_storefront: z.boolean().optional(),
  badge_in_storefront: z.boolean().optional(),
  filterable_in_dashboard: z.boolean().optional(),
  available_in_grid: z.boolean().optional(),
  storefront_search_weight: z.enum(SEARCH_WEIGHT_VALUES).optional(),
  is_unique: z.boolean().optional(),
  value_sort: z.enum(VALUE_SORT_VALUES).optional(),
  facet_display: z.enum(FACET_DISPLAY_VALUES).optional(),
  range_buckets: Nullable(z.array(RangeBucketSchema).max(20)),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

const AttributeCreateFields = z.object({
  attribute_type: z.enum(ATTRIBUTE_TYPE_VALUES).default('product_type'),
  input_type: z.enum(INPUT_TYPE_VALUES),
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(100).optional(),
  entity_type: z.enum(ENTITY_TYPE_VALUES).optional(),
  reference_type_ids: z.array(z.string().max(100)).max(100).optional(),
  ...attributeFields,
  values: z.array(AttributeValueCreateInput).max(MAX_BULK_VALUES).optional(),
});

const AttributeUpdateFields = z.object({
  name: z.string().min(1).max(255).optional(),
  slug: z.string().min(1).max(100).optional(),
  entity_type: z.enum(ENTITY_TYPE_VALUES).optional(),
  reference_type_ids: z.array(z.string().max(100)).max(100).optional(),
  ...attributeFields,
});

const BulkResults = <Item extends z.ZodType>(item: Item) =>
  z.object({
    results: z.array(
      z.object({
        index: z.number().int(),
        item: item.optional(),
        errors: z.array(ItemError),
      }),
    ),
  });

const ErrorPolicy = z.enum(['reject_everything', 'reject_failed_rows']);

// ---------------------------------------------------------------------------------------------
// Attribute operations (§9.2.1)

export const attributeList = registry.define({
  name: 'attribute.list',
  surface: 'admin',
  kind: 'list',
  title: 'List attributes',
  summary:
    'Attributes of the environment. Filter by attribute_type, input_type, group_id, the filterable and required flags, usage_count, slug or name; sort by name, slug, created_at, updated_at, usage_count or input_type.',
  input: listInput(),
  output: listOutput(AttributeSchema),
  permissions: ['attributes:read'],
});

export const attributeGet = registry.define({
  name: 'attribute.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an attribute',
  summary: 'One attribute by id, `slug:<slug>` (also an old slug) or `ext:<external_reference>`.',
  input: z.object({ id: Reference, locale: Locale.optional() }),
  output: AttributeSchema,
  permissions: ['attributes:read'],
});

export const attributeCreate = registry.define({
  name: 'attribute.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an attribute',
  summary:
    'Defines a typed field. Choice attributes (dropdown, multiselect, swatch) can be created with up to 1 000 values; a boolean attribute gets its two values automatically.',
  input: AttributeCreateFields,
  output: AttributeSchema.extend({ values: z.array(AttributeValueSchema).optional() }),
  permissions: ['attributes:write'],
});

export const attributeUpdate = registry.define({
  name: 'attribute.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an attribute',
  summary:
    'Changes the mutable fields. The slug can change here only while no type uses the attribute (`SLUG_LOCKED` otherwise: use attribute.change_slug). `attribute_type`, `input_type` and `entity_type` are fixed.',
  input: AttributeUpdateFields.extend({ id: Reference }),
  output: AttributeSchema,
  permissions: ['attributes:write'],
});

export const attributeChangeSlug = registry.define({
  name: 'attribute.change_slug',
  surface: 'admin',
  kind: 'action',
  title: 'Change the slug of an attribute',
  summary:
    'Renames the slug of an attribute in use. The old slug is kept in `previous_slugs` so storefront filter URLs keep working. Needs `confirm: true`.',
  input: z.object({ id: Reference, slug: z.string().min(1).max(100), confirm: z.boolean() }),
  output: AttributeSchema,
  permissions: ['attributes:write'],
});

export const attributeDelete = registry.define({
  name: 'attribute.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an attribute',
  summary:
    'Deletes an attribute with its values and the assignments that use it. Without `confirm: true` (or with `dry_run: true`) nothing is deleted and the impact report is returned. An attribute that tells variants apart in a type whose products have several variants cannot be deleted (`ATTRIBUTE_IN_USE_AS_SELECTION`). Above 10 000 assignments the delete runs as a bulk operation under a schema-change lock.',
  input: z.object({
    id: Reference,
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: z.object({
    deleted: z.boolean(),
    impact: AttributeImpactSchema,
    /** The §8.8 report: references from other modules, published products, sync or async execution. */
    report: ImpactReportSchema.optional(),
  }),
  permissions: ['attributes:delete'],
  destructive: true,
});

export const attributeBulkCreate = registry.define({
  name: 'attribute.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create attributes in bulk',
  summary:
    'Creates up to 100 attributes. `reject_failed_rows` (default) creates the valid rows and reports the others; `reject_everything` creates none when any row fails.',
  input: z.object({
    items: z.array(AttributeCreateFields).min(1).max(MAX_BULK_ITEMS),
    error_policy: ErrorPolicy.default('reject_failed_rows'),
  }),
  output: BulkResults(AttributeSchema),
  permissions: ['attributes:write'],
  bulk: true,
});

export const attributeBulkUpsert = registry.define({
  name: 'attribute.bulk_upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Upsert attributes in bulk',
  summary:
    'Creates or updates up to 100 attributes matched by `external_reference`, then by `slug`. Values of choice attributes are upserted by `external_reference`, then by slug.',
  input: z.object({
    items: z
      .array(
        AttributeCreateFields.extend({
          input_type: z.enum(INPUT_TYPE_VALUES),
        }),
      )
      .min(1)
      .max(MAX_BULK_ITEMS),
    error_policy: ErrorPolicy.default('reject_failed_rows'),
  }),
  output: BulkResults(AttributeSchema),
  permissions: ['attributes:write'],
  bulk: true,
});

export const attributeBulkUpdate = registry.define({
  name: 'attribute.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update attributes in bulk',
  summary: 'Updates up to 100 attributes, each with its own `id` and fields.',
  input: z.object({
    items: z
      .array(
        AttributeUpdateFields.extend({
          id: Reference,
          expected_version: z.number().int().optional(),
        }),
      )
      .min(1)
      .max(MAX_BULK_ITEMS),
    error_policy: ErrorPolicy.default('reject_failed_rows'),
  }),
  output: BulkResults(AttributeSchema),
  permissions: ['attributes:write'],
  bulk: true,
});

export const attributeBulkDelete = registry.define({
  name: 'attribute.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete attributes in bulk',
  summary:
    'Deletes up to 100 attributes. With `confirm: false` nothing is deleted. Attributes that cannot be deleted are listed in `blocked`.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_BULK_ITEMS),
    confirm: z.boolean(),
  }),
  output: z.object({
    deleted_ids: z.array(z.string()),
    blocked: z.array(z.object({ id: z.string(), code: z.string() })),
  }),
  permissions: ['attributes:delete'],
  destructive: true,
  bulk: true,
});

const AttributeTranslationFields = z.object({
  name: Nullable(z.string().max(255)),
  help_text: Nullable(z.string().max(500)),
  placeholder: Nullable(z.string().max(255)),
  unit_label: Nullable(z.string().max(32)),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

export const attributeTranslate = registry.define({
  name: 'attribute.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate an attribute',
  summary:
    'Sets the name, help text, placeholder and custom unit label of an attribute in a locale.',
  input: AttributeTranslationFields.extend({ id: Reference, locale: Locale }),
  output: TranslationSchema,
  permissions: ['attributes:write'],
  idempotent: true,
});

export const attributeBulkTranslate = registry.define({
  name: 'attribute.bulk_translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate attributes in bulk',
  summary: 'Up to 100 attribute translations in one call.',
  input: z.object({
    items: z
      .array(AttributeTranslationFields.extend({ id: Reference, locale: Locale }))
      .min(1)
      .max(MAX_BULK_ITEMS),
  }),
  output: BulkResults(TranslationSchema),
  permissions: ['attributes:write'],
  bulk: true,
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Attribute value operations (§9.2.2)

export const attributeValueList = registry.define({
  name: 'attribute_value.list',
  surface: 'admin',
  kind: 'list',
  title: 'List attribute values',
  summary:
    'The shared values (choices) of one attribute, in picker order by default. Filter by slug, name, is_archived, usage_count or external_reference; sort by sort_order, name, usage_count or created_at.',
  input: listInput({ attribute: Reference }),
  output: listOutput(AttributeValueSchema),
  permissions: ['attributes:read'],
});

export const attributeValueCreate = registry.define({
  name: 'attribute_value.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an attribute value',
  summary:
    'Adds a choice to a dropdown, multiselect or swatch attribute. `position` (0-based) inserts it among the existing values, default at the end.',
  input: AttributeValueCreateInput.extend({
    attribute: Reference,
    position: z.number().int().min(0).optional(),
  }),
  output: AttributeValueSchema,
  permissions: ['attributes:write'],
});

export const attributeValueBulkCreate = registry.define({
  name: 'attribute_value.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create attribute values in bulk',
  summary:
    'Adds up to 1 000 choices. With `skip_existing` (default) a name or slug that already exists, or repeats earlier in the list, is skipped and reported.',
  input: z.object({
    attribute: Reference,
    items: z.array(AttributeValueCreateInput).min(1).max(MAX_BULK_VALUES),
    skip_existing: z.boolean().default(true),
  }),
  output: z.object({
    created: z.array(AttributeValueSchema),
    skipped: z.array(
      z.object({ index: z.number().int(), name: z.string(), existing_id: z.string() }),
    ),
    errors: z.array(z.object({ index: z.number().int(), errors: z.array(ItemError) })),
  }),
  permissions: ['attributes:write'],
  bulk: true,
});

export const attributeValueUpdate = registry.define({
  name: 'attribute_value.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an attribute value',
  summary:
    'Renames a value or changes its swatch. A rename keeps the slug unless `regenerate_slug` is true; the old slug is then kept in `previous_slugs`. `attribute` is needed when `id` is a `slug:` reference.',
  input: z.object({
    id: Reference,
    attribute: Reference.optional(),
    name: z.string().min(1).max(255).optional(),
    slug: z.string().min(1).max(100).optional(),
    regenerate_slug: z.boolean().optional(),
    swatch_hex: Nullable(z.string().max(9)),
    swatch_asset: Nullable(z.string().max(100)),
    external_reference: Nullable(z.string().min(1).max(255)),
    metadata: Json.optional(),
    private_metadata: Json.optional(),
  }),
  output: AttributeValueSchema,
  permissions: ['attributes:write'],
});

export const attributeValueReorder = registry.define({
  name: 'attribute_value.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder attribute values',
  summary:
    'Sets the manual order, either with `moves` (`{id, position}` applied in order) or with `ordered_ids`, which go first in the given order; the other values follow in their current order.',
  input: z.object({
    attribute: Reference,
    moves: z
      .array(z.object({ id: Reference, position: z.number().int().min(0) }))
      .min(1)
      .max(MAX_BULK_ITEMS)
      .optional(),
    ordered_ids: z.array(Reference).min(1).max(10000).optional(),
  }),
  output: z.object({ attribute_id: z.string(), count: z.number().int() }),
  permissions: ['attributes:write'],
});

export const attributeValueArchive = registry.define({
  name: 'attribute_value.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive attribute values',
  summary:
    'Hides values from pickers for new assignments. Owners that already hold them keep them.',
  input: z.object({ attribute: Reference, ids: z.array(Reference).min(1).max(MAX_BULK_ITEMS) }),
  output: z.object({ items: z.array(AttributeValueSchema) }),
  permissions: ['attributes:write'],
  idempotent: true,
});

export const attributeValueUnarchive = registry.define({
  name: 'attribute_value.unarchive',
  surface: 'admin',
  kind: 'action',
  title: 'Unarchive attribute values',
  summary: 'Makes archived values available in pickers again.',
  input: z.object({ attribute: Reference, ids: z.array(Reference).min(1).max(MAX_BULK_ITEMS) }),
  output: z.object({ items: z.array(AttributeValueSchema) }),
  permissions: ['attributes:write'],
  idempotent: true,
});

export const attributeValueDelete = registry.define({
  name: 'attribute_value.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an attribute value',
  summary:
    'Deletes a value. A value that owners hold needs `confirm: true` (`DEPENDENCY` with the counts otherwise). A value that variants use as a selection value cannot be deleted (`VALUE_IN_USE_AS_SELECTION`) unless `replacement_value_id` is given: the delete then runs as a merge into the replacement. Built-in boolean values cannot be deleted (`SYSTEM_VALUE`).',
  input: z.object({
    id: Reference,
    attribute: Reference.optional(),
    replacement_value_id: Reference.optional(),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: z.object({
    deleted: z.boolean(),
    usage_count: z.number().int(),
    impact: ImpactReportSchema.optional(),
    /** The value the owners were moved to, when `replacement_value_id` was given. */
    replaced_by: z.string().optional(),
  }),
  permissions: ['attributes:delete'],
  destructive: true,
});

export const MAX_MERGE_SOURCES = 100;

export const attributeValueMerge = registry.define({
  name: 'attribute_value.merge',
  surface: 'admin',
  kind: 'action',
  title: 'Merge attribute values',
  summary:
    'Moves every owner of the `sources` onto `target` and deletes the sources; their slugs keep resolving to the target. Without `confirm: true` (or with `dry_run: true`) nothing changes and the impact report is returned. Refused when a product would end up with two variants that have the same selection values (`MERGE_WOULD_DUPLICATE_VARIANTS`).',
  input: z.object({
    attribute: Reference,
    target: Reference,
    sources: z.array(Reference).min(1).max(MAX_MERGE_SOURCES),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: z.object({
    merged: z.boolean(),
    target: z.string(),
    merged_count: z.number().int(),
    affected: z.object({
      products: z.number().int(),
      variants: z.number().int(),
      pages: z.number().int(),
    }),
    impact: ImpactReportSchema,
  }),
  permissions: ['attributes:write'],
  destructive: true,
});

export const DUPLICATE_STRATEGY_VALUES = ['normalized_name', 'fuzzy', 'swatch_hex'] as const;

export const attributeValueFindDuplicates = registry.define({
  name: 'attribute_value.find_duplicates',
  surface: 'admin',
  kind: 'read_action',
  title: 'Find duplicate attribute values',
  summary:
    'Groups the values of an attribute that look alike: equal names after removing case, accents and punctuation, names within two edits (names of 5 or more characters) or equal swatch colors. Each group suggests the most used value as the merge target.',
  input: z.object({
    attribute: Reference,
    strategy: z.array(z.enum(DUPLICATE_STRATEGY_VALUES)).min(1).max(3).optional(),
  }),
  output: z.object({
    groups: z.array(
      z.object({
        reason: z.enum(DUPLICATE_STRATEGY_VALUES),
        suggested_target: z.string(),
        values: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            slug: z.string().nullable(),
            swatch_hex: z.string().nullable(),
            usage_count: z.number().int(),
          }),
        ),
      }),
    ),
  }),
  permissions: ['attributes:read'],
});

export const attributeValueBulkDelete = registry.define({
  name: 'attribute_value.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete attribute values in bulk',
  summary:
    'Deletes up to 100 values of one attribute; those that cannot be deleted are listed in `blocked`.',
  input: z.object({
    attribute: Reference,
    ids: z.array(Reference).min(1).max(MAX_BULK_ITEMS),
    confirm: z.boolean(),
  }),
  output: z.object({
    deleted_ids: z.array(z.string()),
    blocked: z.array(z.object({ id: z.string(), code: z.string() })),
  }),
  permissions: ['attributes:delete'],
  destructive: true,
  bulk: true,
});

export const attributeValueTranslate = registry.define({
  name: 'attribute_value.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate an attribute value',
  summary: 'Sets the name of a choice in a locale.',
  input: z.object({
    id: Reference,
    attribute: Reference.optional(),
    locale: Locale,
    name: z.string().min(1).max(255),
    status: z.enum(['draft', 'published']).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: AttributeValueSchema.shape.translations.element,
  permissions: ['attributes:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const AttributeRef = z.object({ id: z.string(), slug: z.string() });
const Affected = z.object({
  products: z.number().int(),
  variants: z.number().int(),
  pages: z.number().int(),
});

const SAMPLE_VALUE = {
  id: 'atv_7Gq',
  attribute_id: 'atr_col',
  name: 'Navy',
  slug: 'navy',
  previous_slugs: [],
  sort_order: 1,
  is_archived: false,
  swatch: { hex: '#1F2A44', asset: null },
  external_reference: null,
  usage_count: 0,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};
const SAMPLE_ATTRIBUTE = {
  id: 'atr_col',
  attribute_type: 'product_type' as const,
  input_type: 'swatch' as const,
  entity_type: null,
  reference_type_ids: [],
  name: 'Color',
  slug: 'color',
  previous_slugs: [],
  description: null,
  help_text: null,
  placeholder: null,
  group: null,
  unit_system: 'none' as const,
  unit: null,
  unit_label: null,
  input_config: {},
  default_value: null,
  value_required: false,
  visible_in_storefront: true,
  filterable_in_storefront: true,
  badge_in_storefront: false,
  filterable_in_dashboard: true,
  available_in_grid: true,
  storefront_search_weight: 'medium' as const,
  is_unique: false,
  value_sort: 'manual' as const,
  facet_display: 'auto' as const,
  range_buckets: null,
  external_reference: null,
  value_count: 1,
  usage_count: 0,
  assigned_type_count: 0,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

/** The attribute snapshot of `attribute.created`/`.updated`; `private_metadata` never leaves. */
export const AttributeEventSchema = AttributeSchema.omit({ private_metadata: true }).extend({
  values: z.array(AttributeValueSchema.omit({ private_metadata: true })).optional(),
});

export const attributeCreated = eventRegistry.define({
  type: 'attribute.created',
  emitterModule: 'F06',
  subjectType: 'attribute',
  description: 'An attribute was created, with its values when they were created together.',
  data: AttributeEventSchema,
  sample: { ...SAMPLE_ATTRIBUTE, values: [SAMPLE_VALUE] },
  requiredPermission: 'attributes:read',
});

export const attributeUpdated = eventRegistry.define({
  type: 'attribute.updated',
  emitterModule: 'F06',
  subjectType: 'attribute',
  description:
    'A field of an attribute changed (slug, flags, configuration, unit, input type or the order of its values).',
  data: AttributeEventSchema,
  sample: SAMPLE_ATTRIBUTE,
  requiredPermission: 'attributes:read',
});

export const attributeDeleted = eventRegistry.define({
  type: 'attribute.deleted',
  emitterModule: 'F06',
  subjectType: 'attribute',
  description: 'An attribute was deleted with its values.',
  data: z.object({
    id: z.string(),
    slug: z.string(),
    input_type: z.enum(INPUT_TYPE_VALUES),
    attribute_type: z.enum(ATTRIBUTE_TYPE_VALUES),
    affected: z.object({
      product_types: z.number().int(),
      products: z.number().int(),
      variants: z.number().int(),
      pages: z.number().int(),
    }),
  }),
  sample: {
    id: 'atr_col',
    slug: 'color',
    input_type: 'swatch',
    attribute_type: 'product_type',
    affected: { product_types: 0, products: 0, variants: 0, pages: 0 },
  },
  requiredPermission: 'attributes:read',
});

export const attributeValueCreated = eventRegistry.define({
  type: 'attribute.value.created',
  emitterModule: 'F06',
  subjectType: 'attribute_value',
  description: 'A value was added to an attribute, by an administrator, inline or by an import.',
  data: z.object({
    attribute: AttributeRef,
    value: AttributeValueSchema.omit({ private_metadata: true }),
    source: z.enum(['admin', 'inline', 'import', 'reference']),
  }),
  sample: {
    attribute: { id: 'atr_col', slug: 'color' },
    value: SAMPLE_VALUE,
    source: 'admin',
  },
  requiredPermission: 'attributes:read',
});

export const attributeValueUpdated = eventRegistry.define({
  type: 'attribute.value.updated',
  emitterModule: 'F06',
  subjectType: 'attribute_value',
  description: 'A value was renamed, re-slugged, given another swatch, archived or unarchived.',
  data: z.object({
    attribute: AttributeRef,
    value: AttributeValueSchema.omit({ private_metadata: true }),
  }),
  sample: { attribute: { id: 'atr_col', slug: 'color' }, value: SAMPLE_VALUE },
  requiredPermission: 'attributes:read',
});

export const attributeValueDeleted = eventRegistry.define({
  type: 'attribute.value.deleted',
  emitterModule: 'F06',
  subjectType: 'attribute_value',
  description: 'A value was deleted, with the assignments that held it.',
  data: z.object({
    attribute: AttributeRef,
    value: z.object({ id: z.string(), slug: z.string().nullable(), name: z.string() }),
    reason: z.enum(['admin', 'reference_target_deleted', 'gc']),
    affected: Affected,
  }),
  sample: {
    attribute: { id: 'atr_col', slug: 'color' },
    value: { id: 'atv_7Gq', slug: 'navy', name: 'Navy' },
    reason: 'admin',
    affected: { products: 0, variants: 0, pages: 0 },
  },
  requiredPermission: 'attributes:read',
});

export const attributeValuesMerged = eventRegistry.define({
  type: 'attribute.values_merged',
  emitterModule: 'F06',
  subjectType: 'attribute',
  description:
    'Values of an attribute were merged into another, or a value was deleted with a replacement. Rules that name a source value should name the target.',
  data: z.object({
    attribute: AttributeRef,
    target: z.object({ id: z.string(), slug: z.string().nullable(), name: z.string() }),
    sources: z.array(z.object({ id: z.string(), slug: z.string().nullable(), name: z.string() })),
    affected: Affected,
  }),
  sample: {
    attribute: { id: 'atr_col', slug: 'color' },
    target: { id: 'atv_navy', slug: 'navy', name: 'Navy' },
    sources: [{ id: 'atv_db', slug: 'dark-blue', name: 'Dark Blue' }],
    affected: { products: 41, variants: 188, pages: 0 },
  },
  requiredPermission: 'attributes:read',
});
