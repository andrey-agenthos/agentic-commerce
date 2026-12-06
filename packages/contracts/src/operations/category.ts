// F08 §9.2 categories (slices F08.1 tree core, F08.2 tree operations) and their events (§10.1).
// Handlers: apps/api/src/categories.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const CATEGORY_SORT_VALUES = [
  'best_selling',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'name_desc',
  'rating_desc',
] as const;
export const FACET_MODE_VALUES = ['inherit', 'extend', 'replace'] as const;

/** BR-F08-14 and §8.5. */
export const MAX_CATEGORY_DEPTH = 10;
export const MAX_CHILDREN_PER_CATEGORY = 1000;
export const MAX_CATEGORIES_PER_ENVIRONMENT = 10_000;
/** `category.bulk_move` / `bulk_delete` items per call. */
export const MAX_CATEGORY_BULK = 100;
/** Siblings in one `category.reorder` call. */
export const MAX_CATEGORY_REORDER = 1000;
/** A delete beyond either limit goes to the F23 bulk operation queue (§8.5). */
export const CATEGORY_DELETE_SYNC_PRODUCTS = 5000;
export const CATEGORY_DELETE_SYNC_CATEGORIES = 200;
/** Descendant ids listed in `category.moved` (§8.3). */
export const CATEGORY_MOVED_LISTED_DESCENDANTS = 1000;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `cat_…`, `slug:<slug>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

export const FacetConfigSchema = z.object({
  mode: z.enum(FACET_MODE_VALUES),
  facets: z.array(z.record(z.string(), z.unknown())).max(30),
  hidden: z.array(z.string()).max(100),
});
export type FacetConfigValue = z.infer<typeof FacetConfigSchema>;

export const CategoryTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  slug: z.string().nullable(),
  slug_path: z.string().nullable(),
  description: Json.nullable(),
  seo_title: z.string().nullable(),
  seo_description: z.string().nullable(),
  background_alt: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  is_outdated: z.boolean(),
});
export type CategoryTranslation = z.infer<typeof CategoryTranslationSchema>;

const AncestorSchema = z.object({ id: z.string(), name: z.string(), slug: z.string() });

export const CategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  slug_path: z.string(),
  parent: z.object({ id: z.string(), name: z.string() }).nullable(),
  depth: z.number().int(),
  sort_order: z.number().int(),
  ancestors: z.array(AncestorSchema),
  description: Json.nullable(),
  background_image: z.object({ asset_id: z.string(), alt: z.string().nullable() }).nullable(),
  icon: z.object({ asset_id: z.string() }).nullable(),
  is_visible: z.boolean(),
  /** The node and every ancestor are visible (BR-F08-06). */
  effective_visibility: z.boolean(),
  default_sort: z.enum(CATEGORY_SORT_VALUES).nullable(),
  /** The value of the nearest ancestor with one; `best_selling` at the root (BR-F08-15). */
  effective_default_sort: z.enum(CATEGORY_SORT_VALUES),
  facet_config: FacetConfigSchema,
  layout_key: z.string().nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image_asset_id: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    structured_data_overrides: Json.nullable(),
  }),
  children_count: z.number().int(),
  product_count_direct: z.number().int(),
  product_count_total: z.number().int(),
  pins_count: z.number().int(),
  external_reference: z.string().nullable(),
  translations: z.array(CategoryTranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Category = z.infer<typeof CategorySchema>;

export const CategoryTranslationInputSchema = z.object({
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

const categoryFields = {
  description: Nullable(Json),
  background_asset_id: Nullable(z.string().min(1).max(100)),
  background_alt: Nullable(z.string().max(255)),
  icon_asset_id: Nullable(z.string().min(1).max(100)),
  is_visible: z.boolean().optional(),
  default_sort: z.enum(CATEGORY_SORT_VALUES).nullable().optional(),
  facet_config: FacetConfigSchema.optional(),
  layout_key: Nullable(z.string().max(64)),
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
  translations: z.array(CategoryTranslationInputSchema).max(100).optional(),
};

export const categoryList = registry.define({
  name: 'category.list',
  surface: 'admin',
  kind: 'list',
  title: 'List categories',
  summary:
    'Categories, siblings in tree order by default (sort_order). Filter by parent_id (`is_null` for roots), depth, is_visible, name, slug; `search` matches name and slug; sort by sort_order, name, created_at, updated_at or product_count_total.',
  input: listInput(),
  output: listOutput(CategorySchema),
  permissions: ['categories:read'],
});

export const categoryGet = registry.define({
  name: 'category.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a category',
  summary: 'One category by id, `slug:<slug>` or `ext:<external_reference>`, with its ancestors.',
  input: z.object({ id: Reference }),
  output: CategorySchema,
  permissions: ['categories:read'],
});

export const CategoryNodeSchema: z.ZodType<CategoryNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    slug_path: z.string(),
    depth: z.number().int(),
    is_visible: z.boolean(),
    children_count: z.number().int(),
    product_count_total: z.number().int().optional(),
    children: z.array(CategoryNodeSchema),
  }),
);
export type CategoryNode = {
  id: string;
  name: string;
  slug: string;
  slug_path: string;
  depth: number;
  is_visible: boolean;
  children_count: number;
  product_count_total?: number | undefined;
  children: CategoryNode[];
};

export const categoryTree = registry.define({
  name: 'category.tree',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the category tree',
  summary:
    'The tree nested, siblings in order. Pass `root_id` for one subtree and `max_depth` to cut it. A tree of more than 10 000 nodes is refused: use category.list.',
  input: z.object({
    root_id: Reference.optional(),
    max_depth: z.number().int().min(1).max(MAX_CATEGORY_DEPTH).optional(),
    include_counts: z.boolean().optional(),
  }),
  output: z.object({ items: z.array(CategoryNodeSchema), total: z.number().int() }),
  permissions: ['categories:read'],
});

export const categoryCreate = registry.define({
  name: 'category.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a category',
  summary:
    'Adds a category last among its siblings, or at `position` (0-based). The slug defaults to the name; the path, depth and slug path are maintained by the server. At most 10 levels, 1 000 children per parent.',
  input: z.object({
    name: z.string().min(1).max(250),
    slug: z.string().min(1).max(255).optional(),
    parent_id: Nullable(Reference),
    position: z.number().int().min(0).max(MAX_CHILDREN_PER_CATEGORY).optional(),
    ...categoryFields,
  }),
  output: CategorySchema,
  permissions: ['categories:write'],
});

export const categoryUpdate = registry.define({
  name: 'category.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a category',
  summary:
    'Changes fields, including the slug (the slug path of the subtree follows) and translations. Use category.move to change the parent. A visible category whose slug changes gets redirects unless `create_redirects` is false.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    slug: z.string().min(1).max(255).optional(),
    create_redirects: z.boolean().optional(),
    ...categoryFields,
  }),
  output: CategorySchema,
  permissions: ['categories:write'],
});

export const categoryMove = registry.define({
  name: 'category.move',
  surface: 'admin',
  kind: 'action',
  title: 'Move a category',
  summary:
    'Moves a category with its subtree under another parent (null = root), optionally at a position among the new siblings. Refused under itself or a descendant (CATEGORY_CYCLE) or beyond 10 levels (CATEGORY_MAX_DEPTH).',
  input: z.object({
    id: Reference,
    parent_id: z.string().min(1).max(300).nullable(),
    position: z.number().int().min(0).max(MAX_CHILDREN_PER_CATEGORY).optional(),
    create_redirects: z.boolean().optional(),
    expected_version: z.number().int().min(1).optional(),
  }),
  output: z.object({ category: CategorySchema, subtree_size: z.number().int() }),
  permissions: ['categories:write'],
  idempotent: true,
});

export const categoryReorder = registry.define({
  name: 'category.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder sibling categories',
  summary:
    'Either `parent_id` (null = roots) with `ordered_ids`, the full list of siblings in the new order, or `id` with `position` to place one category among its siblings.',
  input: z.object({
    parent_id: Nullable(Reference),
    ordered_ids: z.array(Reference).min(1).max(MAX_CATEGORY_REORDER).optional(),
    id: Reference.optional(),
    position: z.number().int().min(0).max(MAX_CHILDREN_PER_CATEGORY).optional(),
  }),
  output: z.object({ updated: z.array(CategorySchema) }),
  permissions: ['categories:write'],
  http: { method: 'POST', path: '/category/reorder', success: 200 },
  idempotent: true,
});

const CategoryItemError = z.object({
  code: z.string(),
  field: z.string().optional(),
  message: z.string().optional(),
  details: Json.optional(),
});

export const categoryBulkMove = registry.define({
  name: 'category.bulk_move',
  surface: 'admin',
  kind: 'action',
  title: 'Move several categories',
  summary:
    'Moves up to 100 categories under one parent (null = root). A category whose ancestor is also listed is ignored: it moves with that ancestor. Partial success: failures are listed per category.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_CATEGORY_BULK),
    parent_id: z.string().min(1).max(300).nullable(),
    create_redirects: z.boolean().optional(),
  }),
  output: z.object({
    moved: z.array(z.object({ id: z.string(), subtree_size: z.number().int() })),
    ignored: z.array(z.string()),
    errors: z.array(z.object({ index: z.number().int(), errors: z.array(CategoryItemError) })),
  }),
  permissions: ['categories:write'],
  bulk: true,
  idempotent: true,
});

export const CATEGORY_CHILDREN_STRATEGIES = ['move_to_parent', 'delete_subtree'] as const;
export const CATEGORY_PRODUCTS_STRATEGIES = ['reassign_to_parent', 'reassign_to', 'clear'] as const;

const deleteStrategies = {
  children_strategy: z.enum(CATEGORY_CHILDREN_STRATEGIES).optional(),
  products_strategy: z.enum(CATEGORY_PRODUCTS_STRATEGIES).optional(),
  reassign_to_id: Nullable(Reference),
  force: z.boolean().optional(),
  create_redirects: z.boolean().optional(),
};

export const CategoryDeleteImpactSchema = z.object({
  categories_deleted: z.number().int(),
  children_moved: z.number().int(),
  products_primary_reassigned: z.number().int(),
  additional_memberships_removed: z.number().int(),
  pins_removed: z.number().int(),
  references: z.array(
    z.object({
      module: z.string(),
      entity_type: z.string(),
      id: z.string(),
      name: z.string().nullable(),
      status: z.string().nullable(),
      blocking: z.boolean(),
    }),
  ),
});
export type CategoryDeleteImpact = z.infer<typeof CategoryDeleteImpactSchema>;

export const categoryDelete = registry.define({
  name: 'category.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a category',
  summary:
    'Deletes a category. `children_strategy` (default move_to_parent) moves the children up or deletes the subtree; `products_strategy` (default reassign_to_parent) decides the primary category of the products that had it: the parent, `reassign_to_id`, or none. Additional memberships and pins are removed. `dry_run` returns the impact only. Blocked by active promotions or relation rules unless `force` (needs discounts:write).',
  input: z.object({
    id: Reference,
    ...deleteStrategies,
    dry_run: z.boolean().optional(),
  }),
  output: z.union([
    CategoryDeleteImpactSchema.extend({ dry_run: z.boolean(), deleted_ids: z.array(z.string()) }),
    z.object({ bulk_operation_id: z.string() }),
  ]),
  permissions: ['categories:delete'],
  destructive: true,
});

export const categoryBulkDelete = registry.define({
  name: 'category.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete several categories',
  summary:
    'Deletes up to 100 categories with the same strategies, one by one; failures are listed per category.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_CATEGORY_BULK),
    ...deleteStrategies,
  }),
  output: z.object({
    results: z.array(
      z.object({
        index: z.number().int(),
        impact: CategoryDeleteImpactSchema.optional(),
        errors: z.array(CategoryItemError),
      }),
    ),
  }),
  permissions: ['categories:delete'],
  bulk: true,
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

/** The category snapshot of the events: no effective fields, no private metadata. */
export const CategoryEventSchema = CategorySchema.omit({
  private_metadata: true,
  effective_visibility: true,
  effective_default_sort: true,
});

const SAMPLE_CATEGORY = {
  id: 'cat_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Sneakers',
  slug: 'sneakers',
  slug_path: 'men/shoes/sneakers',
  parent: { id: 'cat_1AbX7mQ2nWc9RtYb1KzLpE', name: 'Shoes' },
  depth: 2,
  sort_order: 3072,
  ancestors: [
    { id: 'cat_0ZzX7mQ2nWc9RtYb1KzLpE', name: 'Men', slug: 'men' },
    { id: 'cat_1AbX7mQ2nWc9RtYb1KzLpE', name: 'Shoes', slug: 'shoes' },
  ],
  description: null,
  background_image: null,
  icon: null,
  is_visible: true,
  default_sort: null,
  facet_config: { mode: 'inherit' as const, facets: [], hidden: [] },
  layout_key: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  children_count: 0,
  product_count_direct: 0,
  product_count_total: 0,
  pins_count: 0,
  external_reference: null,
  translations: [],
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

export const categoryCreated = eventRegistry.define({
  type: 'category.created',
  emitterModule: 'F08',
  subjectType: 'category',
  description: 'A category was created (also by a tree import).',
  data: CategoryEventSchema,
  sample: SAMPLE_CATEGORY,
  requiredPermission: 'categories:read',
});

export const categoryUpdated = eventRegistry.define({
  type: 'category.updated',
  emitterModule: 'F08',
  subjectType: 'category',
  description:
    'A category changed: a field, the order among siblings, its parent (with category.moved) or a translation.',
  data: CategoryEventSchema,
  sample: SAMPLE_CATEGORY,
  requiredPermission: 'categories:read',
});

export const categoryMoved = eventRegistry.define({
  type: 'category.moved',
  emitterModule: 'F08',
  subjectType: 'category',
  description:
    'A category and its subtree moved to another parent. Descendants get no event of their own; they are listed in `descendant_ids`.',
  data: z.object({
    category: z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      slug_path: z.string(),
      depth: z.number().int(),
    }),
    old_parent_id: z.string().nullable(),
    new_parent_id: z.string().nullable(),
    old_slug_path: z.string(),
    new_slug_path: z.string(),
    subtree_size: z.number().int(),
    descendant_ids: z.array(z.string()),
    truncated: z.boolean(),
  }),
  sample: {
    category: {
      id: 'cat_2KqX7mQ2nWc9RtYb1KzLpE',
      name: 'Sneakers',
      slug: 'sneakers',
      slug_path: 'men/footwear/sneakers',
      depth: 2,
    },
    old_parent_id: 'cat_1AbX7mQ2nWc9RtYb1KzLpE',
    new_parent_id: 'cat_1FwX7mQ2nWc9RtYb1KzLpE',
    old_slug_path: 'men/shoes/sneakers',
    new_slug_path: 'men/footwear/sneakers',
    subtree_size: 4,
    descendant_ids: ['cat_3CdX7mQ2nWc9RtYb1KzLpE'],
    truncated: false,
  },
  requiredPermission: 'categories:read',
});

export const categoryDeleted = eventRegistry.define({
  type: 'category.deleted',
  emitterModule: 'F08',
  subjectType: 'category',
  description:
    'A category was deleted, with the strategy that was used for its children and products.',
  data: CategoryEventSchema.extend({
    children_strategy: z.enum(CATEGORY_CHILDREN_STRATEGIES),
    products_strategy: z.enum(CATEGORY_PRODUCTS_STRATEGIES),
    target_category_id: z.string().nullable(),
    products_reassigned: z.number().int(),
  }),
  sample: {
    ...SAMPLE_CATEGORY,
    children_strategy: 'move_to_parent' as const,
    products_strategy: 'reassign_to_parent' as const,
    target_category_id: 'cat_1AbX7mQ2nWc9RtYb1KzLpE',
    products_reassigned: 30,
  },
  requiredPermission: 'categories:read',
});
