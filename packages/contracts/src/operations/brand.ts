// F08 §9.4 brands (slice F08.6) and tags (slice F08.7) and their events (§10.1).
// Handlers: apps/api/src/brands and apps/api/src/tags.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

/** BR-F08-56. */
export const MAX_BRANDS_PER_ENVIRONMENT = 10_000;
export const MAX_TAGS_PER_ENVIRONMENT = 10_000;
export const MAX_TAGS_PER_PRODUCT = 50;
export const MAX_BRAND_MERGE_SOURCES = 20;
export const MAX_BRAND_ASSIGN_PRODUCTS = 100;
export const MAX_TAG_BULK_PRODUCTS = 100;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `brd_…`, `slug:<slug>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

export const BrandTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  slug: z.string().nullable(),
  description: Json.nullable(),
  seo_title: z.string().nullable(),
  seo_description: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  is_outdated: z.boolean(),
});

export const BrandSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: Json.nullable(),
  logo_asset_id: z.string().nullable(),
  logo_dark_asset_id: z.string().nullable(),
  banner_asset_id: z.string().nullable(),
  website_url: z.string().nullable(),
  country_of_origin: z.string().nullable(),
  is_visible: z.boolean(),
  is_featured: z.boolean(),
  sort_order: z.number().int(),
  manufacturer_legal_name: z.string().nullable(),
  manufacturer_address: Json.nullable(),
  manufacturer_email: z.string().nullable(),
  manufacturer_contact_url: z.string().nullable(),
  eu_responsible_person: Json.nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image_asset_id: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    structured_data_overrides: Json.nullable(),
  }),
  product_count: z.number().int(),
  external_reference: z.string().nullable(),
  translations: z.array(BrandTranslationSchema),
  /** `GPSR_EU_RESPONSIBLE_PERSON_MISSING`: a manufacturer outside the EU and no responsible person (BR-F08-53). */
  warnings: z.array(z.object({ code: z.string(), field: z.string().optional() })),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Brand = z.infer<typeof BrandSchema>;

const BrandTranslationInput = z.object({
  locale: Locale,
  name: Nullable(z.string().min(1).max(250)),
  slug: Nullable(z.string().min(1).max(255)),
  description: Nullable(Json),
  seo_title: Nullable(z.string().max(70)),
  seo_description: Nullable(z.string().max(300)),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

const brandFields = {
  description: Nullable(Json),
  logo_asset_id: Nullable(z.string().min(1).max(100)),
  logo_dark_asset_id: Nullable(z.string().min(1).max(100)),
  banner_asset_id: Nullable(z.string().min(1).max(100)),
  website_url: Nullable(z.string().max(2048)),
  country_of_origin: Nullable(z.string().length(2)),
  is_visible: z.boolean().optional(),
  is_featured: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(1_000_000).optional(),
  manufacturer_legal_name: Nullable(z.string().max(256)),
  manufacturer_address: Nullable(Json),
  manufacturer_email: Nullable(z.string().max(320)),
  manufacturer_contact_url: Nullable(z.string().max(2048)),
  eu_responsible_person: Nullable(Json),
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
  translations: z.array(BrandTranslationInput).max(100).optional(),
};

export const brandCreate = registry.define({
  name: 'brand.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a brand',
  summary:
    'Adds a brand. The slug defaults to the name; names are unique per environment ignoring case. The result carries `warnings` (GPSR_EU_RESPONSIBLE_PERSON_MISSING when the manufacturer is outside the EU and no EU responsible person is given); saving is never blocked by it.',
  input: z.object({
    name: z.string().min(1).max(250),
    slug: z.string().min(1).max(255).optional(),
    ...brandFields,
  }),
  output: BrandSchema,
  permissions: ['brands:write'],
});

export const brandUpdate = registry.define({
  name: 'brand.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a brand',
  summary: 'Changes fields and translations of a brand.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    slug: z.string().min(1).max(255).optional(),
    create_redirects: z.boolean().optional(),
    ...brandFields,
  }),
  output: BrandSchema,
  permissions: ['brands:write'],
});

export const brandGet = registry.define({
  name: 'brand.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a brand',
  summary: 'One brand by id, `slug:<slug>` or `ext:<external_reference>`.',
  input: z.object({ id: Reference }),
  output: BrandSchema,
  permissions: ['brands:read'],
});

export const brandList = registry.define({
  name: 'brand.list',
  surface: 'admin',
  kind: 'list',
  title: 'List brands',
  summary:
    'Brands in the manual order (sort_order, name) by default. Filter by is_visible, is_featured, country_of_origin, name, slug and product_count; `search` matches name and slug; sort by name, sort_order, product_count or created_at.',
  input: listInput(),
  output: listOutput(BrandSchema),
  permissions: ['brands:read'],
});

export const brandDelete = registry.define({
  name: 'brand.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a brand',
  summary:
    'Deletes a brand. A brand with products is refused (DEPENDENCY with the product count) unless `force`, which clears the brand of those products. Smart collection rules that name the brand lose it.',
  input: z.object({ id: Reference, force: z.boolean().optional() }),
  output: z.object({ deleted: z.literal(true), products_cleared: z.number().int() }),
  permissions: ['brands:delete'],
  destructive: true,
});

export const brandMerge = registry.define({
  name: 'brand.merge',
  surface: 'admin',
  kind: 'action',
  title: 'Merge brands',
  summary:
    'Moves the products of up to 20 source brands to the target brand, rewrites smart collection rules and deletes the sources. The target must not be one of the sources.',
  input: z.object({
    source_ids: z.array(Reference).min(1).max(MAX_BRAND_MERGE_SOURCES),
    target_id: Reference,
  }),
  output: z.object({ target: BrandSchema, products_repointed: z.number().int() }),
  permissions: ['brands:write', 'brands:delete'],
  destructive: true,
});

export const brandReorder = registry.define({
  name: 'brand.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder brands',
  summary: 'The listed brands take sort_order 0..n in the given order.',
  input: z.object({ ordered_ids: z.array(Reference).min(1).max(1000) }),
  output: z.object({ updated: z.number().int() }),
  permissions: ['brands:write'],
  idempotent: true,
});

export const brandAssignProducts = registry.define({
  name: 'brand.assign_products',
  surface: 'admin',
  kind: 'action',
  title: 'Set the brand of products',
  summary:
    'Gives up to 100 products this brand. Pass `id` null (or use brand_id null) to clear the brand of the products.',
  input: z.object({
    id: z.string().min(1).max(300).nullable(),
    product_ids: z.array(Reference).min(1).max(MAX_BRAND_ASSIGN_PRODUCTS),
  }),
  output: z.object({ updated: z.array(z.string()), skipped: z.array(z.string()) }),
  permissions: ['brands:write', 'products:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Tags

export const TagSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  is_public: z.boolean(),
  color: z.string().nullable(),
  description: z.string().nullable(),
  product_count: z.number().int(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Tag = z.infer<typeof TagSchema>;

export const tagCreate = registry.define({
  name: 'tag.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a tag',
  summary:
    'Adds a tag. Names are unique per environment ignoring case; the slug is derived from the name. Internal tags (is_public false, the default) never reach the storefront.',
  input: z.object({
    name: z.string().min(1).max(100),
    slug: z.string().min(1).max(255).optional(),
    is_public: z.boolean().optional(),
    color: Nullable(z.string().max(7)),
    description: Nullable(z.string().max(500)),
  }),
  output: TagSchema,
  permissions: ['tags:write'],
});

export const tagUpdate = registry.define({
  name: 'tag.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a tag',
  summary: 'Changes a tag. Making a tag public re-indexes its products.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(100).optional(),
    slug: z.string().min(1).max(255).optional(),
    is_public: z.boolean().optional(),
    color: Nullable(z.string().max(7)),
    description: Nullable(z.string().max(500)),
  }),
  output: TagSchema,
  permissions: ['tags:write'],
});

export const tagGet = registry.define({
  name: 'tag.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a tag',
  summary: 'One tag by id or `slug:<slug>`.',
  input: z.object({ id: Reference }),
  output: TagSchema,
  permissions: ['tags:read'],
});

export const tagList = registry.define({
  name: 'tag.list',
  surface: 'admin',
  kind: 'list',
  title: 'List tags',
  summary:
    'Tags by name by default. Filter by is_public, name, slug and product_count; `search` matches name and slug; sort by name, product_count or created_at.',
  input: listInput(),
  output: listOutput(TagSchema),
  permissions: ['tags:read'],
});

export const tagDelete = registry.define({
  name: 'tag.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a tag',
  summary: 'Deletes a tag and takes it off its products; smart collection rules lose it.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true), products_untagged: z.number().int() }),
  permissions: ['tags:delete'],
  destructive: true,
});

export const tagBulkDelete = registry.define({
  name: 'tag.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete several tags',
  summary: 'Deletes up to 100 tags; failures are listed per tag.',
  input: z.object({ ids: z.array(Reference).min(1).max(100) }),
  output: z.object({
    deleted: z.array(z.string()),
    errors: z.array(z.object({ index: z.number().int(), code: z.string() })),
  }),
  permissions: ['tags:delete'],
  bulk: true,
  destructive: true,
});

export const tagMerge = registry.define({
  name: 'tag.merge',
  surface: 'admin',
  kind: 'action',
  title: 'Merge tags',
  summary:
    'Puts the products of the source tags on the target tag (once each), rewrites smart collection rules and deletes the sources.',
  input: z.object({
    source_ids: z.array(Reference).min(1).max(MAX_BRAND_MERGE_SOURCES),
    target_id: Reference,
  }),
  output: z.object({ target: TagSchema, products_retagged: z.number().int() }),
  permissions: ['tags:write', 'tags:delete'],
  destructive: true,
});

const TagAssignInput = {
  product_ids: z.array(Reference).min(1).max(MAX_TAG_BULK_PRODUCTS),
  tag_ids: z.array(Reference).max(50).optional(),
  tag_names: z.array(z.string().min(1).max(100)).max(50).optional(),
};

export const tagBulkAssign = registry.define({
  name: 'tag.bulk_assign',
  surface: 'admin',
  kind: 'action',
  title: 'Tag products',
  summary:
    'Puts tags (by id and/or by name) on up to 100 products. A name that does not exist is created as an internal tag when `create_missing` is true. A product that would exceed 50 tags is reported in `errors` (TOO_MANY_TAGS) and left alone.',
  input: z.object({ ...TagAssignInput, create_missing: z.boolean().optional() }),
  output: z.object({
    updated: z.array(z.string()),
    created_tags: z.array(z.string()),
    errors: z.array(z.object({ product_id: z.string(), code: z.string() })),
  }),
  permissions: ['tags:write', 'products:write'],
  idempotent: true,
});

export const tagBulkUnassign = registry.define({
  name: 'tag.bulk_unassign',
  surface: 'admin',
  kind: 'action',
  title: 'Untag products',
  summary: 'Takes tags off up to 100 products.',
  input: z.object(TagAssignInput),
  output: z.object({ updated: z.array(z.string()) }),
  permissions: ['tags:write', 'products:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const BrandEventSchema = BrandSchema.omit({ private_metadata: true, warnings: true });

const SAMPLE_BRAND = {
  id: 'brd_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Nike',
  slug: 'nike',
  description: null,
  logo_asset_id: null,
  logo_dark_asset_id: null,
  banner_asset_id: null,
  website_url: 'https://www.nike.com',
  country_of_origin: 'US',
  is_visible: true,
  is_featured: false,
  sort_order: 0,
  manufacturer_legal_name: null,
  manufacturer_address: null,
  manufacturer_email: null,
  manufacturer_contact_url: null,
  eu_responsible_person: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  product_count: 0,
  external_reference: null,
  translations: [],
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

export const brandCreated = eventRegistry.define({
  type: 'brand.created',
  emitterModule: 'F08',
  subjectType: 'brand',
  description: 'A brand was created.',
  data: BrandEventSchema,
  sample: SAMPLE_BRAND,
  requiredPermission: 'brands:read',
});
export const brandUpdated = eventRegistry.define({
  type: 'brand.updated',
  emitterModule: 'F08',
  subjectType: 'brand',
  description: 'A brand changed (field, order or translation).',
  data: BrandEventSchema,
  sample: SAMPLE_BRAND,
  requiredPermission: 'brands:read',
});
export const brandDeleted = eventRegistry.define({
  type: 'brand.deleted',
  emitterModule: 'F08',
  subjectType: 'brand',
  description: 'A brand was deleted (also as the source of a merge).',
  data: BrandEventSchema.extend({
    /** The brand it was merged into (`brand.merge`), else null. */
    merged_into_id: z.string().nullable(),
  }),
  sample: { ...SAMPLE_BRAND, merged_into_id: null },
  requiredPermission: 'brands:read',
});
export const brandMerged = eventRegistry.define({
  type: 'brand.merged',
  emitterModule: 'F08',
  subjectType: 'brand',
  description: 'Brands were merged into a target; the sources are deleted.',
  data: z.object({
    target_id: z.string(),
    source_ids: z.array(z.string()),
    products_repointed: z.number().int(),
  }),
  sample: {
    target_id: 'brd_2KqX7mQ2nWc9RtYb1KzLpE',
    source_ids: ['brd_3KqX7mQ2nWc9RtYb1KzLpE'],
    products_repointed: 5,
  },
  requiredPermission: 'brands:read',
});

const SAMPLE_TAG = {
  id: 'tag_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Eco',
  slug: 'eco',
  is_public: false,
  color: null,
  description: null,
  product_count: 0,
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};
export const tagCreated = eventRegistry.define({
  type: 'tag.created',
  emitterModule: 'F08',
  subjectType: 'tag',
  description: 'A tag was created.',
  data: TagSchema,
  sample: SAMPLE_TAG,
  requiredPermission: 'tags:read',
});
export const tagUpdated = eventRegistry.define({
  type: 'tag.updated',
  emitterModule: 'F08',
  subjectType: 'tag',
  description: 'A tag changed; `changes.is_public` means its products need a re-index.',
  data: TagSchema,
  sample: SAMPLE_TAG,
  requiredPermission: 'tags:read',
});
export const tagDeleted = eventRegistry.define({
  type: 'tag.deleted',
  emitterModule: 'F08',
  subjectType: 'tag',
  description: 'A tag was deleted (also as the source of a merge).',
  data: TagSchema,
  sample: SAMPLE_TAG,
  requiredPermission: 'tags:read',
});
export const tagMerged = eventRegistry.define({
  type: 'tag.merged',
  emitterModule: 'F08',
  subjectType: 'tag',
  description: 'Tags were merged into a target; the sources are deleted.',
  data: z.object({
    target_id: z.string(),
    source_ids: z.array(z.string()),
    products_retagged: z.number().int(),
  }),
  sample: {
    target_id: 'tag_2KqX7mQ2nWc9RtYb1KzLpE',
    source_ids: ['tag_3KqX7mQ2nWc9RtYb1KzLpE'],
    products_retagged: 5,
  },
  requiredPermission: 'tags:read',
});
