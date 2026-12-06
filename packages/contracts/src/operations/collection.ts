// F08 §9.3 collections (slices F08.8 manual, F08.9 smart, F08.10 incremental) and their events
// (§10.1). Handlers: apps/api/src/collections.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

/** BR-F08-38. */
export const MAX_COLLECTIONS_PER_ENVIRONMENT = 5000;
export const MAX_SMART_COLLECTIONS_PER_ENVIRONMENT = 500;
export const MAX_COLLECTION_RULES = 50;
export const MAX_COLLECTION_PINS = 500;
export const MAX_MANUAL_COLLECTION_PRODUCTS = 50_000;
/** Products per add/remove/exclude call, and ids listed in `collection.products_changed`. */
export const MAX_COLLECTION_PRODUCT_CALL = 100;
export const COLLECTION_EVENT_LISTED_PRODUCTS = 1000;
export const MAX_COLLECTION_BULK = 100;

export const COLLECTION_KIND_VALUES = ['manual', 'smart'] as const;
export const COLLECTION_SORT_VALUES = [
  'manual',
  'best_selling',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'name_desc',
  'rating_desc',
] as const;
export const COLLECTION_RULE_FIELDS = [
  'product_type',
  'product_kind',
  'category',
  'primary_category',
  'brand',
  'tag',
  'collection',
  'attribute',
  'name',
  'sku',
  'created_at',
  'rating',
  'review_count',
  'metadata',
  'variant_count',
  'price',
  'on_sale',
  'discount_percent',
  'in_stock',
  'published_in_channel',
] as const;
export type CollectionRuleField = (typeof COLLECTION_RULE_FIELDS)[number];
export const COLLECTION_RULE_OPERATORS = [
  'in',
  'not_in',
  'all_of',
  'eq',
  'contains',
  'starts_with',
  'gte',
  'lte',
  'between',
  'is_set',
  'is_not_set',
  'within_last_days',
  'within_next_days',
  'older_than_days',
] as const;
export type CollectionRuleOperator = (typeof COLLECTION_RULE_OPERATORS)[number];

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `col_…`, `slug:<slug>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

/** A query-string boolean: GET parameters arrive as the strings `true` and `false`. */
const QueryBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

export const CollectionRuleInputSchema = z.object({
  field: z.enum(COLLECTION_RULE_FIELDS),
  operator: z.enum(COLLECTION_RULE_OPERATORS),
  /** `atr_…` or `slug:<slug>`; required for field `attribute`. */
  attribute: z.string().min(1).max(300).optional(),
  /** A channel id or `slug:<slug>`; required for channel-dependent fields of a global collection. */
  channel: z.string().min(1).max(300).optional(),
  value: Json.nullable().optional(),
  is_negated: z.boolean().optional(),
});
export type CollectionRuleInput = z.infer<typeof CollectionRuleInputSchema>;

export const CollectionRuleSchema = z.object({
  rule_id: z.string(),
  position: z.number().int(),
  field: z.enum(COLLECTION_RULE_FIELDS),
  operator: z.enum(COLLECTION_RULE_OPERATORS),
  attribute: z.string().nullable(),
  channel_id: z.string().nullable(),
  value: Json.nullable(),
  is_negated: z.boolean(),
});
export type CollectionRule = z.infer<typeof CollectionRuleSchema>;

export const COLLECTION_LISTING_STATES = ['hidden', 'scheduled', 'live', 'ended'] as const;

export const CollectionChannelListingSchema = z.object({
  channel: z.object({ id: z.string(), slug: z.string() }),
  is_published: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  unpublish_at: z.iso.datetime().nullable(),
  /** Derived (§7.1): hidden, scheduled, live or ended. */
  state: z.enum(COLLECTION_LISTING_STATES),
});

export const CollectionTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  slug: z.string().nullable(),
  description: Json.nullable(),
  seo_title: z.string().nullable(),
  seo_description: z.string().nullable(),
  background_alt: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  is_outdated: z.boolean(),
});

export const CollectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: Json.nullable(),
  kind: z.enum(COLLECTION_KIND_VALUES),
  rule_match: z.enum(['all', 'any']).nullable(),
  evaluation_scope: z.enum(['global', 'per_channel']).nullable(),
  rules: z.array(CollectionRuleSchema),
  sort_strategy: z.enum(COLLECTION_SORT_VALUES),
  best_selling_window_days: z.number().int(),
  materialization: z.object({
    status: z.enum(['idle', 'pending', 'running', 'failed']),
    materialized_at: z.iso.datetime().nullable(),
    rules_version: z.number().int(),
    materialized_rules_version: z.number().int(),
    error: z.object({ code: z.string(), message: z.string(), at: z.string() }).nullable(),
  }),
  product_count: z.number().int(),
  pins_count: z.number().int(),
  exclusions_count: z.number().int(),
  channel_listings: z.array(CollectionChannelListingSchema),
  background_image: z.object({ asset_id: z.string(), alt: z.string().nullable() }).nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image_asset_id: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    structured_data_overrides: Json.nullable(),
  }),
  external_reference: z.string().nullable(),
  translations: z.array(CollectionTranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;

const TranslationInput = z.object({
  locale: Locale,
  name: Nullable(z.string().min(1).max(250)),
  slug: Nullable(z.string().min(1).max(255)),
  description: Nullable(Json),
  seo_title: Nullable(z.string().max(70)),
  seo_description: Nullable(z.string().max(300)),
  background_alt: Nullable(z.string().max(255)),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

const ListingInput = z.object({
  channel_id: z.string().min(1).max(300),
  is_published: z.boolean(),
  published_at: Nullable(z.iso.datetime()),
  unpublish_at: Nullable(z.iso.datetime()),
});

const collectionFields = {
  description: Nullable(Json),
  rule_match: z.enum(['all', 'any']).optional(),
  evaluation_scope: z.enum(['global', 'per_channel']).optional(),
  /** On update: given means the rules are replaced. */
  rules: z.array(CollectionRuleInputSchema).max(MAX_COLLECTION_RULES).optional(),
  sort_strategy: z.enum(COLLECTION_SORT_VALUES).optional(),
  best_selling_window_days: z.number().int().min(7).max(365).optional(),
  background_asset_id: Nullable(z.string().min(1).max(100)),
  background_alt: Nullable(z.string().max(255)),
  seo_title: Nullable(z.string().max(70)),
  seo_description: Nullable(z.string().max(300)),
  seo_keywords: z.array(z.string().max(50)).max(20).nullable().optional(),
  og_image_asset_id: Nullable(z.string().min(1).max(100)),
  canonical_url: Nullable(z.string().max(2048)),
  noindex: z.boolean().optional(),
  structured_data_overrides: Nullable(Json),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
  translations: z.array(TranslationInput).max(100).optional(),
};

export const collectionCreate = registry.define({
  name: 'collection.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a collection',
  summary:
    'Adds a manual collection (members are chosen: `product_ids`, in order) or a smart one (`rule_match`, `evaluation_scope` and 1–50 `rules`; members are computed and the status is pending until the first run is done). Channel-dependent rule fields (price, on_sale, discount_percent, in_stock, published_in_channel) need `channel` in a global collection and forbid it in a per_channel one. `channel_listings` need `collections:publish` when one is published.',
  input: z.object({
    name: z.string().min(1).max(250),
    slug: z.string().min(1).max(255).optional(),
    kind: z.enum(COLLECTION_KIND_VALUES),
    product_ids: z.array(Reference).max(MAX_COLLECTION_PRODUCT_CALL).optional(),
    channel_listings: z.array(ListingInput).max(100).optional(),
    ...collectionFields,
  }),
  output: CollectionSchema,
  permissions: ['collections:write'],
});

export const collectionUpdate = registry.define({
  name: 'collection.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a collection',
  summary:
    'Changes fields and translations. Giving `rules` replaces all rules; any change of rules, match or scope starts a new materialization and keeps serving the old members until it is done.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    slug: z.string().min(1).max(255).optional(),
    expected_version: z.number().int().min(1).optional(),
    ...collectionFields,
  }),
  output: CollectionSchema,
  permissions: ['collections:write'],
});

export const collectionGet = registry.define({
  name: 'collection.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a collection',
  summary:
    'One collection by id, `slug:<slug>` or `ext:<external_reference>` with its rules, channel listings and materialization state.',
  input: z.object({ id: Reference }),
  output: CollectionSchema,
  permissions: ['collections:read'],
});

export const collectionList = registry.define({
  name: 'collection.list',
  surface: 'admin',
  kind: 'list',
  title: 'List collections',
  summary:
    'Collections by name. Filter by kind, materialization_status, name, slug, product_count, `published_channel` (collections published in that channel id or slug), `product_id` (collections containing the product), `has_rule_field` (a rule field) and `references_id` (a brand, tag, category or manual collection named in a rule); `search` matches name and slug.',
  input: listInput({
    published_channel: z.string().min(1).max(100).optional(),
    product_id: z.string().min(1).max(100).optional(),
    has_rule_field: z.enum(COLLECTION_RULE_FIELDS).optional(),
    references_id: z.string().min(1).max(100).optional(),
  }),
  output: listOutput(CollectionSchema),
  permissions: ['collections:read'],
});

export const collectionDelete = registry.define({
  name: 'collection.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a collection',
  summary:
    'Deletes a collection. A manual collection that a smart collection rule names is refused (DEPENDENCY with the references) unless `force`, which drops the reference from the rules.',
  input: z.object({ id: Reference, force: z.boolean().optional() }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['collections:delete'],
  destructive: true,
});

export const collectionBulkDelete = registry.define({
  name: 'collection.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete several collections',
  summary: 'Deletes up to 100 collections one by one; failures are listed per collection.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_COLLECTION_BULK),
    force: z.boolean().optional(),
  }),
  output: z.object({
    deleted: z.array(z.string()),
    errors: z.array(z.object({ index: z.number().int(), code: z.string() })),
  }),
  permissions: ['collections:delete'],
  bulk: true,
  destructive: true,
});

export const collectionConvertKind = registry.define({
  name: 'collection.convert_kind',
  surface: 'admin',
  kind: 'action',
  title: 'Convert a collection between manual and smart',
  summary:
    'smart → manual freezes the current members (in the current order) as manual rows and drops the rules and exclusions. manual → smart needs `rules`, `rule_match` and `evaluation_scope`; the manual members become pins when `keep_as_pins` (at most 500) and are dropped otherwise. A manual collection that a smart rule names cannot become smart (DEPENDENCY).',
  input: z.object({
    id: Reference,
    to: z.enum(COLLECTION_KIND_VALUES),
    keep_as_pins: z.boolean().optional(),
    rules: z.array(CollectionRuleInputSchema).max(MAX_COLLECTION_RULES).optional(),
    rule_match: z.enum(['all', 'any']).optional(),
    evaluation_scope: z.enum(['global', 'per_channel']).optional(),
  }),
  output: CollectionSchema,
  permissions: ['collections:write'],
  destructive: true,
});

export const collectionDuplicate = registry.define({
  name: 'collection.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a collection',
  summary:
    'Copies a collection under a new name and slug. `copy` chooses what is copied (rules, products, pins, exclusions, translations, seo, metadata); channel listings are never copied as published.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    slug: z.string().min(1).max(255).optional(),
    copy: z
      .object({
        rules: z.boolean().optional(),
        products: z.boolean().optional(),
        pins: z.boolean().optional(),
        exclusions: z.boolean().optional(),
        channel_listings: z.boolean().optional(),
        translations: z.boolean().optional(),
        seo: z.boolean().optional(),
        metadata: z.boolean().optional(),
      })
      .optional(),
  }),
  output: CollectionSchema,
  permissions: ['collections:write'],
});

// ---------------------------------------------------------------------------------------------
// Products of a collection

export const CollectionProductSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(['draft', 'active', 'archived']),
  source: z.enum(['manual', 'rule']),
  is_pinned: z.boolean(),
  is_excluded: z.boolean(),
  position: z.number().int().nullable(),
  visible_in_channel: z.boolean().nullable(),
});
export type CollectionProduct = z.infer<typeof CollectionProductSchema>;

export const collectionProducts = registry.define({
  name: 'collection.products',
  surface: 'admin',
  kind: 'list',
  title: 'List the products of a collection',
  summary:
    'Effective members (§8.9): pinned first by position, then the rest by `sort` (default = the collection strategy). `include_excluded` also lists the excluded ones. A per_channel collection needs `channel`. `search` matches name and slug.',
  input: listInput({
    id: Reference,
    channel: z.string().min(1).max(100).optional(),
    include_excluded: QueryBoolean.optional(),
    sort_strategy: z.enum(COLLECTION_SORT_VALUES).optional(),
  }),
  output: listOutput(CollectionProductSchema),
  permissions: ['collections:read', 'products:read'],
  http: { method: 'GET', path: '/collection/{id}/products', success: 200 },
});

const ProductIds = z.array(Reference).min(1).max(MAX_COLLECTION_PRODUCT_CALL);

export const collectionAddProducts = registry.define({
  name: 'collection.add_products',
  surface: 'admin',
  kind: 'action',
  title: 'Add products to a manual collection',
  summary:
    'Adds up to 100 products at `position` (1-based, default the end), keeping the positions dense. A smart collection refuses (COLLECTION_KIND_MISMATCH): use pin_products.',
  input: z.object({
    id: Reference,
    product_ids: ProductIds,
    position: z.number().int().min(1).optional(),
  }),
  output: z.object({ added: z.array(z.string()), skipped: z.array(z.string()) }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionRemoveProducts = registry.define({
  name: 'collection.remove_products',
  surface: 'admin',
  kind: 'action',
  title: 'Remove products from a manual collection',
  summary: 'Removes up to 100 products; the positions close up.',
  input: z.object({ id: Reference, product_ids: ProductIds }),
  output: z.object({ removed: z.array(z.string()) }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionReorderProducts = registry.define({
  name: 'collection.reorder_products',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the products of a manual collection',
  summary:
    'Either `moves` (up to 100 `{product_id, position}`, applied in order) or `ordered_ids`, the whole member list in the new order. The sort strategy of the collection must be manual.',
  input: z.object({
    id: Reference,
    moves: z
      .array(z.object({ product_id: Reference, position: z.number().int().min(1) }))
      .min(1)
      .max(100)
      .optional(),
    ordered_ids: z.array(Reference).min(1).max(MAX_MANUAL_COLLECTION_PRODUCTS).optional(),
  }),
  output: z.object({ updated: z.number().int() }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionPinProducts = registry.define({
  name: 'collection.pin_products',
  surface: 'admin',
  kind: 'action',
  title: 'Pin products in a smart collection',
  summary:
    'Pins products to the top of a smart collection at the given positions. A product that does not currently match is refused unless `allow_non_matching`, which makes it a pinned manual member. At most 500 pins.',
  input: z.object({
    id: Reference,
    items: z
      .array(z.object({ product_id: Reference, position: z.number().int().min(1).max(500) }))
      .min(1)
      .max(100),
    allow_non_matching: z.boolean().optional(),
  }),
  output: z.object({
    pins: z.array(z.object({ product_id: z.string(), position: z.number().int() })),
  }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionUnpinProducts = registry.define({
  name: 'collection.unpin_products',
  surface: 'admin',
  kind: 'action',
  title: 'Unpin products of a smart collection',
  summary: 'Removes the pins of the products; a pinned non-matching member leaves the collection.',
  input: z.object({ id: Reference, product_ids: ProductIds }),
  output: z.object({
    pins: z.array(z.object({ product_id: z.string(), position: z.number().int() })),
  }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionExcludeProducts = registry.define({
  name: 'collection.exclude_products',
  surface: 'admin',
  kind: 'action',
  title: 'Exclude products from a smart collection',
  summary:
    'Suppresses the membership of up to 100 products in a smart collection even when they match. A manual collection refuses (COLLECTION_KIND_MISMATCH).',
  input: z.object({ id: Reference, product_ids: ProductIds }),
  output: z.object({ updated: z.array(z.string()) }),
  permissions: ['collections:write'],
  idempotent: true,
});

export const collectionIncludeProducts = registry.define({
  name: 'collection.include_products',
  surface: 'admin',
  kind: 'action',
  title: 'Lift the exclusion of products',
  summary: 'Removes the exclusion of up to 100 products of a smart collection.',
  input: z.object({ id: Reference, product_ids: ProductIds }),
  output: z.object({ updated: z.array(z.string()) }),
  permissions: ['collections:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Rules: preview, rematerialize

export const collectionPreviewRules = registry.define({
  name: 'collection.preview_rules',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview the rules of a smart collection',
  summary:
    'Validates rules like a save does and counts the matching products: a total and the number visible per channel, with a sample of up to 50 products. Nothing is stored. With `collection_id` the pins and exclusions of that collection apply.',
  input: z.object({
    rules: z.array(CollectionRuleInputSchema).min(1).max(MAX_COLLECTION_RULES),
    rule_match: z.enum(['all', 'any']),
    evaluation_scope: z.enum(['global', 'per_channel']),
    channel_ids: z.array(z.string().min(1).max(300)).max(50).optional(),
    sample_size: z.number().int().min(0).max(50).optional(),
    collection_id: Reference.optional(),
  }),
  output: z.object({
    counts: z.array(
      z.object({
        channel_id: z.string().nullable(),
        total: z.number().int(),
        visible: z.number().int().nullable(),
      }),
    ),
    sample: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
    approximate: z.boolean(),
  }),
  permissions: ['collections:read'],
  http: { method: 'POST', path: '/collection/preview_rules', success: 200 },
});

export const collectionRematerialize = registry.define({
  name: 'collection.rematerialize',
  surface: 'admin',
  kind: 'action',
  title: 'Recompute a smart collection',
  summary: 'Queues a full run of a smart collection; the old members stay served until it is done.',
  input: z.object({ id: Reference }),
  output: z.object({ status: z.literal('pending') }),
  permissions: ['collections:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Visibility

const ListingUpdate = z.object({
  channel_id: z.string().min(1).max(300),
  is_published: z.boolean(),
  published_at: Nullable(z.iso.datetime()),
  unpublish_at: Nullable(z.iso.datetime()),
});

export const collectionUpdateChannelListings = registry.define({
  name: 'collection.update_channel_listings',
  surface: 'admin',
  kind: 'action',
  title: 'Publish a collection in channels',
  summary:
    'Adds or updates the channel listings (`is_published`, optional `published_at` for scheduling and `unpublish_at`) and removes listings. A staff role limited to some channels may only touch those.',
  input: z.object({
    id: Reference,
    add_or_update: z.array(ListingUpdate).max(100).optional(),
    remove_channel_ids: z.array(z.string().min(1).max(300)).max(100).optional(),
  }),
  output: CollectionSchema,
  permissions: ['collections:publish'],
  idempotent: true,
});

export const collectionBulkPublish = registry.define({
  name: 'collection.bulk_publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish or hide several collections',
  summary: 'Sets the publication of up to 100 collections in the given channels.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_COLLECTION_BULK),
    channel_ids: z.array(z.string().min(1).max(300)).min(1).max(50),
    is_published: z.boolean(),
    published_at: Nullable(z.iso.datetime()),
  }),
  output: z.object({
    updated: z.array(z.string()),
    errors: z.array(z.object({ index: z.number().int(), code: z.string() })),
  }),
  permissions: ['collections:publish'],
  bulk: true,
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const CollectionEventSchema = CollectionSchema.omit({ private_metadata: true });

const SAMPLE_COLLECTION = {
  id: 'col_7HhX7mQ2nWc9RtYb1KzLpE',
  name: 'Sale',
  slug: 'sale',
  description: null,
  kind: 'manual' as const,
  rule_match: null,
  evaluation_scope: null,
  rules: [],
  sort_strategy: 'manual' as const,
  best_selling_window_days: 30,
  materialization: {
    status: 'idle' as const,
    materialized_at: null,
    rules_version: 0,
    materialized_rules_version: 0,
    error: null,
  },
  product_count: 0,
  pins_count: 0,
  exclusions_count: 0,
  channel_listings: [],
  background_image: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  external_reference: null,
  translations: [],
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

export const collectionCreated = eventRegistry.define({
  type: 'collection.created',
  emitterModule: 'F08',
  subjectType: 'collection',
  description: 'A collection was created.',
  data: CollectionEventSchema,
  sample: SAMPLE_COLLECTION,
  requiredPermission: 'collections:read',
});
export const collectionUpdated = eventRegistry.define({
  type: 'collection.updated',
  emitterModule: 'F08',
  subjectType: 'collection',
  description:
    'A collection changed: a field, its rules (`changes.rules_changed`), its order or a translation.',
  data: CollectionEventSchema,
  sample: SAMPLE_COLLECTION,
  requiredPermission: 'collections:read',
});
export const collectionDeleted = eventRegistry.define({
  type: 'collection.deleted',
  emitterModule: 'F08',
  subjectType: 'collection',
  description: 'A collection was deleted.',
  data: CollectionEventSchema,
  sample: SAMPLE_COLLECTION,
  requiredPermission: 'collections:read',
});

const VisibilityData = z.object({
  collection: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
  channel_id: z.string(),
  published_at: z.iso.datetime().nullable(),
  unpublish_at: z.iso.datetime().nullable(),
  reason: z.enum(['manual', 'scheduled', 'listing_removed']),
});
const SAMPLE_VISIBILITY = {
  collection: { id: 'col_7HhX7mQ2nWc9RtYb1KzLpE', name: 'Sale', slug: 'sale' },
  channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
  published_at: '2026-12-24T00:00:00.000Z',
  unpublish_at: null,
  reason: 'scheduled' as const,
};
export const collectionPublished = eventRegistry.define({
  type: 'collection.published',
  emitterModule: 'F08',
  subjectType: 'collection',
  description: 'A collection became visible in a channel (manually or when its schedule began).',
  data: VisibilityData,
  sample: SAMPLE_VISIBILITY,
  requiredPermission: 'collections:read',
});
export const collectionUnpublished = eventRegistry.define({
  type: 'collection.unpublished',
  emitterModule: 'F08',
  subjectType: 'collection',
  description:
    'A collection stopped being visible in a channel (hidden, schedule ended or listing removed).',
  data: VisibilityData,
  sample: SAMPLE_VISIBILITY,
  requiredPermission: 'collections:read',
});

export const collectionProductsChanged = eventRegistry.define({
  type: 'collection.products_changed',
  emitterModule: 'F08',
  subjectType: 'collection',
  description:
    'The members of a collection changed: manual add/remove, pins and exclusions, or a materialization diff. Up to 1 000 ids are listed per side.',
  data: z.object({
    collection_id: z.string(),
    kind: z.enum(COLLECTION_KIND_VALUES),
    source: z.enum(['manual', 'materialization', 'incremental']),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    added_count: z.number().int(),
    removed_count: z.number().int(),
    channel_ids: z.array(z.string()),
    truncated: z.boolean(),
  }),
  sample: {
    collection_id: 'col_7HhX7mQ2nWc9RtYb1KzLpE',
    kind: 'smart' as const,
    source: 'incremental' as const,
    added: ['prd_A1X7mQ2nWc9RtYb1KzLpE'],
    removed: [],
    added_count: 1,
    removed_count: 0,
    channel_ids: [],
    truncated: false,
  },
  requiredPermission: 'collections:read',
});

export const collectionMaterializationFailed = eventRegistry.define({
  type: 'collection.materialization_failed',
  emitterModule: 'F08',
  subjectType: 'collection',
  description: 'A full run of a smart collection failed; it is retried after 1, 5 and 30 minutes.',
  data: z.object({
    collection_id: z.string(),
    error: z.object({ code: z.string(), message: z.string() }),
    attempts: z.number().int(),
  }),
  sample: {
    collection_id: 'col_7HhX7mQ2nWc9RtYb1KzLpE',
    error: { code: 'TIMEOUT', message: 'The run took longer than 10 minutes.' },
    attempts: 1,
  },
  requiredPermission: 'collections:read',
  webhookSubscribable: false,
});
