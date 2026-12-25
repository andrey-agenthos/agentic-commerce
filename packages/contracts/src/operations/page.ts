// F21 §9.1–9.2, §9.6 page types and pages (slice F21.3, MVP part), the attribute assignment and
// starter templates of page types (F21.2) and their events (§10.1). Handlers: apps/api/src/content.
// Preview tokens, duplicate, change of type and bulk operations come with the rest of F21.3.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { AssignedAttributeSchema } from './attribute-output.js';
import { PublicAssetSchema } from './media-delivery.js';
import { AttributeEntrySchema } from './product.js';
import { registry } from './registry.js';
import { StorefrontAttributeSchema } from './storefront-product.js';

export const STRUCTURED_DATA_TYPE_VALUES = [
  'none',
  'web_page',
  'article',
  'blog_posting',
  'news_article',
  'faq_page',
  'about_page',
  'contact_page',
  'collection_page',
  'local_business',
  'store',
  'person',
  'how_to',
] as const;
export const PAGE_DEFAULT_SORT_VALUES = [
  'published_at_desc',
  'title_asc',
  'sort_asc',
  'updated_at_desc',
] as const;
export const SITEMAP_CHANGEFREQ_VALUES = [
  'always',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'never',
] as const;
/** Stored statuses (§5.3). */
export const PAGE_STATUS_VALUES = ['draft', 'published', 'archived'] as const;
/** Computed states (§7.1, BR-F21-09). */
export const PAGE_STATE_VALUES = [
  'draft',
  'scheduled',
  'published',
  'expired',
  'archived',
  'trashed',
] as const;
export type PageState = (typeof PAGE_STATE_VALUES)[number];
/** BR-F21-06: `url_prefix` format; empty string is the root prefix. */
export const URL_PREFIX_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `ptp_…`/`pag_…`, `slug:<slug>` or (pages) `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);
/** A flag of a GET operation: `true` or its text. */
const QueryBoolean = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');
const ExpectedVersion = z.number().int().min(1).optional();
const UrlPrefix = z
  .string()
  .max(100)
  .refine((v) => v === '' || URL_PREFIX_PATTERN.test(v), { error: 'Invalid URL prefix.' });

/** §5.1.1 roles of `role_attribute_map`. */
export const PAGE_TYPE_ROLE_VALUES = [
  'image',
  'author',
  'date_published',
  'date_modified',
  'tags',
  'category',
  'reading_time',
  'address_street',
  'address_city',
  'address_postal_code',
  'address_country',
  'address_region',
  'geo_latitude',
  'geo_longitude',
  'telephone',
  'opening_hours',
  'photos',
  'job_title',
  'bio',
  'applies_to',
] as const;
/** §5.2 limits per page type. */
export const PAGE_TYPE_ATTRIBUTE_LIMITS = { attributes: 100, filterable: 10, list_columns: 5 };
/** §9.1 starter templates. */
export const PAGE_TYPE_STARTER_VALUES = [
  'blog_post',
  'author',
  'size_guide',
  'store_location',
  'faq',
  'landing_page',
] as const;

/** §5.2 one attribute of a page type. */
export const PageTypeAttributeSchema = z.object({
  attribute_id: z.string(),
  attribute_group_id: z.string().nullable(),
  sort: z.number().int(),
  /** Null: the attribute's own `value_required`. */
  is_required: z.boolean().nullable(),
  is_filterable: z.boolean(),
  is_list_column: z.boolean(),
});
export type PageTypeAttribute = z.infer<typeof PageTypeAttributeSchema>;

const PageTypeAttributeInput = z.object({
  attribute_id: z.string().min(1).max(300),
  attribute_group_id: z.string().max(100).nullable().optional(),
  sort: z.number().int().min(0).max(1_000_000).optional(),
  is_required: z.boolean().nullable().optional(),
  is_filterable: z.boolean().optional(),
  is_list_column: z.boolean().optional(),
});
const RoleAttributeMap = z.partialRecord(z.enum(PAGE_TYPE_ROLE_VALUES), z.string().min(1).max(300));

export const PageTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  is_routable: z.boolean(),
  url_prefix: z.string().nullable(),
  url_prefix_translations: z.record(z.string(), z.string()),
  has_content: z.boolean(),
  allowed_blocks: z.array(z.string()).nullable(),
  is_hierarchical: z.boolean(),
  nested_urls: z.boolean(),
  structured_data_type: z.enum(STRUCTURED_DATA_TYPE_VALUES),
  default_sort: z.enum(PAGE_DEFAULT_SORT_VALUES),
  include_in_sitemap: z.boolean(),
  sitemap_priority: z.string().nullable(),
  sitemap_changefreq: z.enum(SITEMAP_CHANGEFREQ_VALUES).nullable(),
  template_hint: z.string().nullable(),
  /** Role → `atr_…` of an assigned attribute (§5.1.1). */
  role_attribute_map: z.record(z.string(), z.string()),
  /** The assigned attributes in editor order (§5.2). */
  attributes: z.array(PageTypeAttributeSchema),
  sort: z.number().int(),
  page_count: z.number().int(),
  metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type PageType = z.infer<typeof PageTypeSchema>;

const pageTypeFields = {
  description: Nullable(z.string().max(1000)),
  icon: Nullable(z.string().min(1).max(64)),
  url_prefix_translations: z.record(Locale, UrlPrefix).optional(),
  has_content: z.boolean().optional(),
  allowed_blocks: z.array(z.string().min(1).max(64)).max(100).nullable().optional(),
  is_hierarchical: z.boolean().optional(),
  nested_urls: z.boolean().optional(),
  structured_data_type: z.enum(STRUCTURED_DATA_TYPE_VALUES).optional(),
  default_sort: z.enum(PAGE_DEFAULT_SORT_VALUES).optional(),
  include_in_sitemap: z.boolean().optional(),
  sitemap_priority: Nullable(z.number().min(0).max(1)),
  sitemap_changefreq: Nullable(z.enum(SITEMAP_CHANGEFREQ_VALUES)),
  template_hint: Nullable(z.string().min(1).max(64)),
  /** Role → attribute (`atr_…` or `slug:<slug>`) assigned to the type; replaces the whole map. */
  role_attribute_map: RoleAttributeMap.optional(),
  sort: z.number().int().min(0).max(1_000_000).optional(),
  metadata: Json.optional(),
};

export const pageTypeCreate = registry.define({
  name: 'page_type.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a page type',
  summary:
    'Adds a content model. The slug defaults to the name. A routable type needs a `url_prefix` (empty string for root pages such as `/about`), unique among routable types (URL_PREFIX_CONFLICT). `attributes` assigns F06 attributes of attribute_type page_type (ATTRIBUTE_TYPE_MISMATCH otherwise).',
  input: z.object({
    name: z.string().min(1).max(128),
    slug: z.string().min(1).max(128).optional(),
    is_routable: z.boolean().default(true),
    url_prefix: Nullable(UrlPrefix),
    ...pageTypeFields,
    attributes: z
      .array(PageTypeAttributeInput)
      .max(PAGE_TYPE_ATTRIBUTE_LIMITS.attributes)
      .optional(),
  }),
  output: PageTypeSchema,
  permissions: ['page_types:write'],
});

export const pageTypeUpdate = registry.define({
  name: 'page_type.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a page type',
  summary:
    'Changes a content model. Making a type with published pages not routable needs `confirm_url_loss` (CONFIRMATION_REQUIRED).',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(128).optional(),
    slug: z.string().min(1).max(128).optional(),
    is_routable: z.boolean().optional(),
    url_prefix: Nullable(UrlPrefix),
    confirm_url_loss: z.boolean().optional(),
    expected_version: ExpectedVersion,
    ...pageTypeFields,
  }),
  output: PageTypeSchema,
  permissions: ['page_types:write'],
  supportsExpectedVersion: true,
});

export const pageTypeGet = registry.define({
  name: 'page_type.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a page type',
  summary: 'One content model by id or `slug:<slug>`.',
  input: z.object({ id: Reference }),
  output: PageTypeSchema,
  permissions: ['page_types:read'],
});

export const pageTypeList = registry.define({
  name: 'page_type.list',
  surface: 'admin',
  kind: 'list',
  title: 'List page types',
  summary:
    'Content models by `sort`, then name. Filter by is_routable, name and slug; `search` matches name and slug.',
  input: listInput(),
  output: listOutput(PageTypeSchema),
  permissions: ['page_types:read'],
});

export const pageTypeDelete = registry.define({
  name: 'page_type.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a page type',
  summary:
    'Deletes a content model. A type with pages is refused (DEPENDENCY with the page count) unless `delete_pages`, which trashes them first (needs pages:delete).',
  input: z.object({ id: Reference, delete_pages: z.boolean().optional() }),
  output: z.object({ deleted: z.literal(true), pages_trashed: z.number().int() }),
  permissions: ['page_types:delete'],
  destructive: true,
});

export const pageTypeAssignAttributes = registry.define({
  name: 'page_type.assign_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Assign attributes to a page type',
  summary:
    'Adds F06 attributes (attribute_type page_type, ATTRIBUTE_TYPE_MISMATCH otherwise) to a content model, or updates the settings of ones already assigned. New ones go to the end unless `sort` is given. At most 100 attributes, 10 filterable and 5 list columns per type (TOO_MANY_ITEMS with `details.limit`).',
  input: z.object({
    id: Reference,
    items: z.array(PageTypeAttributeInput).min(1).max(PAGE_TYPE_ATTRIBUTE_LIMITS.attributes),
  }),
  output: PageTypeSchema,
  permissions: ['page_types:write'],
});

export const pageTypeUnassignAttributes = registry.define({
  name: 'page_type.unassign_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Remove attributes from a page type',
  summary:
    'Removes attributes from a content model and from its role map. Removing one whose values pages hold needs `confirm_value_loss` (CONFIRMATION_REQUIRED with `details.affected_pages`). Attributes that are not assigned are ignored.',
  input: z.object({
    id: Reference,
    attribute_ids: z
      .array(z.string().min(1).max(300))
      .min(1)
      .max(PAGE_TYPE_ATTRIBUTE_LIMITS.attributes),
    confirm_value_loss: z.boolean().optional(),
  }),
  output: PageTypeSchema,
  permissions: ['page_types:write'],
  destructive: true,
});

export const pageTypeReorderAttributes = registry.define({
  name: 'page_type.reorder_attributes',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the attributes of a page type',
  summary:
    'Sets the editor order of assigned attributes. An attribute that is not assigned is NOT_FOUND.',
  input: z.object({
    id: Reference,
    moves: z
      .array(
        z.object({
          attribute_id: z.string().min(1).max(300),
          sort: z.number().int().min(0).max(1_000_000),
        }),
      )
      .min(1)
      .max(PAGE_TYPE_ATTRIBUTE_LIMITS.attributes),
  }),
  output: PageTypeSchema,
  permissions: ['page_types:write'],
});

export const pageTypeInstallStarter = registry.define({
  name: 'page_type.install_starter',
  surface: 'admin',
  kind: 'action',
  title: 'Install starter page types',
  summary:
    'Creates ready-made content models (blog post, author, size guide, store location, FAQ, landing page) with their page_type attributes, named in the request language. `blog_post` also installs `author`. A template whose page type slug exists, or whose attribute slug belongs to an attribute of another kind, is skipped and reported; existing page_type attributes of the same slug and input type are reused.',
  input: z.object({ templates: z.array(z.enum(PAGE_TYPE_STARTER_VALUES)).min(1).max(6) }),
  output: z.object({
    created: z.array(PageTypeSchema),
    skipped: z.array(
      z.object({
        template: z.enum(PAGE_TYPE_STARTER_VALUES),
        /**
         * `exists`: the page type slug is taken; `url_prefix_taken`: another routable type has the
         * prefix; `attribute_conflict`: `attribute` is taken by another kind of attribute;
         * `requirement_skipped`: a template it references (author) could not be installed.
         */
        reason: z.enum(['exists', 'url_prefix_taken', 'attribute_conflict', 'requirement_skipped']),
        attribute: z.string().optional(),
      }),
    ),
    attributes_created: z.array(z.string()),
  }),
  permissions: ['page_types:write', 'attributes:write'],
});

export const PageTranslationSchema = z.object({
  locale: z.string(),
  title: z.string().nullable(),
  slug: z.string().nullable(),
  content: Json.nullable(),
  excerpt: z.string().nullable(),
  seo_title: z.string().nullable(),
  seo_description: z.string().nullable(),
  /** The texts the page holds in attributes, in this language (F06 §5.13.5, §5.13.6). */
  attributes: z.array(
    z.object({
      attribute_id: z.string(),
      plain_text: z.string().nullable(),
      rich_text: Json.nullable(),
      is_outdated: z.boolean(),
    }),
  ),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  /** The page or one of the texts changed after it was translated. */
  is_outdated: z.boolean(),
  updated_at: z.iso.datetime(),
});
export type PageTranslation = z.infer<typeof PageTranslationSchema>;

const Warning = z.object({
  code: z.string(),
  field: z.string().optional(),
  details: Json.optional(),
});

export const PageSchema = z.object({
  id: z.string(),
  page_type: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  title: z.string(),
  slug: z.string(),
  /** Root-relative path from the page type prefix (§8.3.1 default pattern); null when not routable. */
  path: z.string().nullable(),
  content: Json.nullable(),
  excerpt: z.string().nullable(),
  word_count: z.number().int(),
  status: z.enum(PAGE_STATUS_VALUES),
  state: z.enum(PAGE_STATE_VALUES),
  published_at: z.iso.datetime().nullable(),
  unpublish_at: z.iso.datetime().nullable(),
  first_published_at: z.iso.datetime().nullable(),
  channel_visibility: z.enum(['all', 'selected']),
  channel_ids: z.array(z.string()),
  parent_page_id: z.string().nullable(),
  sort: z.number().int(),
  template: z.string().nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image_asset_id: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    structured_data_overrides: Json,
  }),
  external_reference: z.string().nullable(),
  /** The values the page holds, in the order of its page type (F06 §9.1). */
  attributes: z.array(AssignedAttributeSchema),
  /** Open issues of the SEO audit; null before its first run. `page.get` and `page.list` only. */
  seo_issues: z
    .object({ error: z.number().int(), warning: z.number().int(), info: z.number().int() })
    .nullable()
    .optional(),
  translations: z.array(PageTranslationSchema),
  warnings: z.array(Warning),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  deleted_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Page = z.infer<typeof PageSchema>;

/** Values of attributes of the page type; an attribute that is left out keeps its value (F06 §8.1). */
const AttributeEntries = z
  .array(AttributeEntrySchema)
  .max(PAGE_TYPE_ATTRIBUTE_LIMITS.attributes)
  .optional();

const pageFields = {
  attributes: AttributeEntries,
  content: Nullable(Json),
  excerpt: Nullable(z.string().max(500)),
  parent_page_id: Nullable(Reference),
  channel_visibility: z.enum(['all', 'selected']).optional(),
  channel_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
  sort: z.number().int().min(0).max(1_000_000).optional(),
  template: Nullable(z.string().min(1).max(64)),
  seo_title: Nullable(z.string().max(70)),
  seo_description: Nullable(z.string().max(300)),
  seo_keywords: z.array(z.string().min(1).max(64)).max(20).optional(),
  og_image_asset_id: Nullable(z.string().min(1).max(100)),
  canonical_url: Nullable(z.string().max(2048)),
  noindex: z.boolean().optional(),
  structured_data_overrides: Json.optional(),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
  /** `published` needs pages:publish (BR-F21-08, AC-F21-32). */
  status: z.enum(PAGE_STATUS_VALUES).optional(),
  published_at: Nullable(z.iso.datetime()),
  unpublish_at: Nullable(z.iso.datetime()),
};

export const pageCreate = registry.define({
  name: 'page.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a page',
  summary:
    'Adds a page of a page type. The slug defaults to the title (SLUG_RESERVED for a root page whose slug is a reserved first path segment). The rich-text `content` is normalized; stripped markup comes back in `warnings`. `attributes` sets values of attributes of the page type (ATTRIBUTE_NOT_IN_TYPE otherwise): `attribute` (`atr_…` or `slug:<slug>`) plus the value key of its input type, as in `product.create`. `status: published` needs pages:publish and every required attribute (REQUIRED on `attributes.<slug>`); a draft without them gets a warning.',
  input: z.object({
    page_type_id: Reference,
    title: z.string().min(1).max(255),
    slug: z.string().min(1).max(255).optional(),
    ...pageFields,
  }),
  output: PageSchema,
  permissions: ['pages:write'],
});

export const contentDraftPage = registry.define({
  name: 'content.draft_page',
  surface: 'admin',
  kind: 'create',
  title: 'Draft a page from a markdown outline',
  summary:
    'Creates a **draft** page of a page type (`ptp_…` or `slug:<type slug>`) from a markdown outline: headings, paragraphs, bulleted and numbered lists, quotes, `---`, images by asset id (`![alt](ast_…)`) and bold, italic, code and links (`entity:product/prd_…` links to an entity). The blocks are normalized like `page.create` content; stripped markup comes back in `warnings`. Publish it with `page.publish` after review.',
  input: z.object({
    page_type_id: Reference,
    title: z.string().min(1).max(255),
    slug: z.string().min(1).max(255).optional(),
    outline: z.string().min(1).max(50_000),
    attributes: AttributeEntries,
    excerpt: Nullable(z.string().max(500)),
    parent_page_id: Nullable(Reference),
    seo_title: Nullable(z.string().max(70)),
    seo_description: Nullable(z.string().max(300)),
  }),
  output: PageSchema,
  permissions: ['pages:write'],
  http: { method: 'POST', path: '/content/draft-page', success: 201 },
});

export const pageUpdate = registry.define({
  name: 'page.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a page',
  summary:
    'Changes a page. `attributes` replaces the values of the attributes it names; the others stay. Changing `status`, `published_at` or `unpublish_at` needs pages:publish (PERMISSION_DENIED otherwise).',
  input: z.object({
    id: Reference,
    title: z.string().min(1).max(255).optional(),
    slug: z.string().min(1).max(255).optional(),
    expected_version: ExpectedVersion,
    ...pageFields,
  }),
  output: PageSchema,
  permissions: ['pages:write'],
  supportsExpectedVersion: true,
});

export const pageGet = registry.define({
  name: 'page.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a page',
  summary:
    'One page by id, `slug:<slug>` or `ext:<external_reference>`, with its translations and computed state. Trashed pages are found by id.',
  input: z.object({ id: Reference }),
  output: PageSchema,
  permissions: ['pages:read'],
});

/** Pages that hold one of `values` (value slugs or `atv_…`) of every attribute named. */
const PageAttributeFilters = z
  .array(
    z.object({
      slug: z.string().min(1).max(128),
      values: z.array(z.string().min(1).max(300)).min(1).max(100),
    }),
  )
  .min(1)
  .max(PAGE_TYPE_ATTRIBUTE_LIMITS.filterable)
  .optional();

export const pageList = registry.define({
  name: 'page.list',
  surface: 'admin',
  kind: 'list',
  title: 'List pages',
  summary:
    'Pages, newest update first. Filter by page_type_id, parent_page_id, status, title, slug, published_at and noindex; `state` narrows to computed states and `channel` to pages shown in a channel; `missing_translation` names languages, the page lacks a text in at least one of them; `has_audit_issues` keeps pages with open issues of the SEO audit (or without any); `include_trashed` shows trashed pages too; `attributes` keeps pages that hold a value of every attribute named; `search` matches title and slug.',
  input: listInput({
    /** One or several; comma-separated in a GET query. */
    state: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.split(',') : value),
        z.array(z.enum(PAGE_STATE_VALUES)).min(1).max(PAGE_STATE_VALUES.length),
      )
      .optional(),
    /** One language or several: pages without a text in any of them. */
    missing_translation: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.split(',') : value),
        z.array(Locale).min(1).max(50),
      )
      .optional(),
    has_audit_issues: QueryBoolean.optional(),
    include_trashed: QueryBoolean.optional(),
    /** An array, or its JSON text in a GET query. */
    attributes: z.preprocess((value) => {
      if (typeof value !== 'string') return value;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return value;
      }
    }, PageAttributeFilters),
  }),
  output: listOutput(PageSchema),
  permissions: ['pages:read'],
});

export const pagePublish = registry.define({
  name: 'page.publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish a page',
  summary:
    'Publishes a draft or expired page now or at `published_at` (scheduled), optionally until `unpublish_at`. An archived page is unarchived first (STATE_TRANSITION). A required attribute without a value is REQUIRED on `attributes.<slug>`.',
  input: z.object({
    id: Reference,
    published_at: z.iso.datetime().optional(),
    unpublish_at: Nullable(z.iso.datetime()),
    expected_version: ExpectedVersion,
  }),
  output: PageSchema,
  permissions: ['pages:publish'],
  supportsExpectedVersion: true,
});

export const pageUnpublish = registry.define({
  name: 'page.unpublish',
  surface: 'admin',
  kind: 'action',
  title: 'Unpublish a page',
  summary: 'Turns a published or scheduled page back into a draft.',
  input: z.object({ id: Reference, expected_version: ExpectedVersion }),
  output: PageSchema,
  permissions: ['pages:publish'],
  supportsExpectedVersion: true,
});

export const pageDelete = registry.define({
  name: 'page.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Move a page to the trash',
  summary:
    'Trashes a page (restorable for 30 days). Pages with child pages report them in `details.affected` (CONFIRMATION_REQUIRED) unless `confirm`.',
  input: z.object({ id: Reference, confirm: z.boolean().optional() }),
  output: z.object({ trashed: z.literal(true), affected: z.object({ child_pages: z.number() }) }),
  permissions: ['pages:delete'],
  destructive: true,
});

export const pageReorder = registry.define({
  name: 'page.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder pages',
  summary:
    'Sets the manual order (`sort`) of up to 250 pages and, with `parent_page_id`, the page each is under (null: at the top). Moves apply in the given order and all together; a page that moves under one that also moves comes after it. PAGE_CYCLE and PAGE_DEPTH_EXCEEDED as in `page.update`.',
  input: z.object({
    moves: z
      .array(
        z.object({
          id: Reference,
          sort: z.number().int().min(0).max(1_000_000),
          parent_page_id: Nullable(Reference),
        }),
      )
      .min(1)
      .max(250),
  }),
  output: z.object({ moved: z.number().int() }),
  permissions: ['pages:write'],
});

const BulkPagesOutput = z.object({
  done: z.number().int(),
  errors: z.array(z.object({ id: z.string(), code: z.string(), message: z.string() })),
});

/** Each page on its own: a refused one leaves the others in place. */
const bulkPages = (
  name: string,
  title: string,
  summary: string,
  permission: 'pages:publish' | 'pages:delete',
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ ids: z.array(Reference).min(1).max(100) }),
    output: BulkPagesOutput,
    permissions: [permission],
    ...(permission === 'pages:delete' ? { destructive: true } : {}),
  });

export const pageBulkPublish = bulkPages(
  'page.bulk_publish',
  'Publish pages in bulk',
  'Publishes up to 100 pages now; each is checked as by `page.publish`.',
  'pages:publish',
);
export const pageBulkUnpublish = bulkPages(
  'page.bulk_unpublish',
  'Unpublish pages in bulk',
  'Turns up to 100 published or scheduled pages back into drafts.',
  'pages:publish',
);
export const pageBulkArchive = bulkPages(
  'page.bulk_archive',
  'Archive pages in bulk',
  'Archives up to 100 pages: they leave the shop and are kept. `page.update` with `status: draft` brings one back.',
  'pages:publish',
);
export const pageBulkSetChannels = registry.define({
  name: 'page.bulk_set_channels',
  surface: 'admin',
  kind: 'action',
  title: 'Set the channels of pages in bulk',
  summary:
    'Shows up to 100 pages in all channels or in the selected ones, replacing the channels they had.',
  input: z.object({
    ids: z.array(Reference).min(1).max(100),
    channel_visibility: z.enum(['all', 'selected']),
    /** Required with `selected`. */
    channel_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
  }),
  output: BulkPagesOutput,
  permissions: ['pages:write'],
});
export const pageBulkDelete = bulkPages(
  'page.bulk_delete',
  'Move pages to the trash in bulk',
  'Trashes up to 100 pages (restorable for 30 days). A page with child pages outside `ids` is refused with CONFIRMATION_REQUIRED.',
  'pages:delete',
);

export const pageRestore = registry.define({
  name: 'page.restore',
  surface: 'admin',
  kind: 'action',
  title: 'Restore a page from the trash',
  summary:
    'Brings a trashed page back as a draft. A slug taken in the meantime is UNIQUE; pass a new `slug`.',
  input: z.object({ id: Reference, slug: z.string().min(1).max(255).optional() }),
  output: PageSchema,
  permissions: ['pages:delete'],
});

export const pagePreviewToken = registry.define({
  name: 'page.preview_token',
  surface: 'admin',
  kind: 'action',
  title: 'Create a preview link of a page',
  summary:
    'A signed token that lets the storefront show this page before it is published, valid for `ttl_s` seconds (60 to 86 400, default 3 600). `preview_url` is the page’s address in the channel with the token; null when the page type has no URLs or the channel has no storefront address. `page.rotate_preview_secret` revokes every token of the page.',
  input: z.object({
    id: Reference,
    channel_id: z.string().min(1).max(100).optional(),
    locale: Locale.optional(),
    ttl_s: z.number().int().min(60).max(86_400).optional(),
  }),
  output: z.object({
    token: z.string(),
    preview_url: z.string().nullable(),
    expires_at: z.iso.datetime(),
  }),
  permissions: ['pages:read'],
});

export const pageRotatePreviewSecret = registry.define({
  name: 'page.rotate_preview_secret',
  surface: 'admin',
  kind: 'action',
  title: 'Revoke the preview links of a page',
  summary: 'Every preview link of the page made so far stops working.',
  input: z.object({ id: Reference }),
  output: z.object({ id: z.string(), rotated: z.boolean() }),
  permissions: ['pages:write'],
});

export const pageTranslate = registry.define({
  name: 'page.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a page',
  summary:
    'Sets the translation of a page in one locale (not the default locale). Null clears a field; a translated slug is unique per locale. Attributes take plain_text and rich_text values the page holds.',
  input: z.object({
    id: Reference,
    locale: Locale,
    title: Nullable(z.string().min(1).max(255)),
    slug: Nullable(z.string().min(1).max(255)),
    content: Nullable(Json),
    excerpt: Nullable(z.string().max(500)),
    seo_title: Nullable(z.string().max(70)),
    seo_description: Nullable(z.string().max(300)),
    attributes: AttributeEntries,
    status: z.enum(['draft', 'published']).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: PageTranslationSchema,
  permissions: ['pages:write', 'translations:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.6)

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

export const StorefrontPageSchema = z.object({
  id: z.string(),
  page_type: z.object({
    slug: z.string(),
    name: z.string(),
    /** §5.1.1 role → slug of the attribute that plays it, e.g. `image` → `cover-image`. */
    roles: z.record(z.string(), z.string()),
  }),
  title: z.string(),
  slug: z.string(),
  /** Root-relative path, locale prefix not included. */
  path: z.string().nullable(),
  content: Json.nullable(),
  excerpt: z.string().nullable(),
  locale: z.string(),
  published_at: z.iso.datetime().nullable(),
  updated_at: z.iso.datetime(),
  parent: z.object({ id: z.string(), title: z.string(), slug: z.string() }).nullable(),
  template: z.string().nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image_asset_id: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
  }),
  /** Slugs per locale of the channel, for hreflang alternates. */
  alternates: z.array(
    z.object({ locale: z.string(), slug: z.string(), path: z.string().nullable() }),
  ),
  /** Storefront-visible attribute values in the locale, in the order of the page type. */
  attributes: z.array(StorefrontAttributeSchema),
  metadata: Json,
});
export type StorefrontPage = z.infer<typeof StorefrontPageSchema>;

export const StorefrontPageSummarySchema = StorefrontPageSchema.omit({ content: true });

export const storefrontPageGet = registry.define({
  name: 'storefront_page.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a page',
  summary:
    'One page visible in the channel and locale (BR-F21-07) by `id` or `slug` (a translated slug of the locale resolves too); NOT_FOUND otherwise. `content_format: html` adds the content as HTML (entity links resolved to storefront paths, product and grid blocks as placeholders); `expand_assets` adds the public assets the content uses. With a `preview_token` the page it was made for is returned also as a draft, scheduled or outside the channel; a wrong or expired token is INVALID_PREVIEW_TOKEN.',
  input: z
    .object({
      id: z.string().min(1).max(300).optional(),
      slug: z.string().min(1).max(255).optional(),
      page_type: z.string().min(1).max(128).optional(),
      channel: z.string().min(1).max(100).optional(),
      locale: Locale.optional(),
      /** §8.1.5: `html` adds `content_html`, rendered with links resolved for the channel. */
      content_format: z.enum(['json', 'html']).optional(),
      /** Adds `assets`: the public assets the content uses (F09 PublicAsset). */
      expand_assets: z
        .union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')])
        .optional(),
      /** Of `page.preview_token`: that page is returned although it is not public yet. */
      preview_token: z.string().min(1).max(1024).optional(),
    })
    .refine((v) => (v.id === undefined) !== (v.slug === undefined), {
      error: 'Exactly one of id and slug.',
    }),
  output: StorefrontPageSchema.extend({
    /** With `content_format: html`; null otherwise. */
    content_html: z.string().nullable().optional(),
    /** With `expand_assets`: the content's public assets; null otherwise. */
    assets: z.array(PublicAssetSchema).nullable().optional(),
  }),
  http: { method: 'GET', path: '/page' },
  channelScoped: true,
  ...STOREFRONT,
});

/** The `filter` of `storefront_page.list`. Unknown keys are refused. */
export const StorefrontPageFilterSchema = z
  .object({
    attributes: PageAttributeFilters,
    published_at: z
      .object({ gte: z.iso.datetime().optional(), lte: z.iso.datetime().optional() })
      .optional(),
    parent: z.string().min(1).max(100).optional(),
  })
  .strict();
export type StorefrontPageFilter = z.infer<typeof StorefrontPageFilterSchema>;

export const storefrontPageList = registry.define({
  name: 'storefront_page.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List pages',
  summary:
    'Pages visible in the channel and locale, of one page type (slug), newest publication first or by title or manual sort. `filter` (an object, or JSON text in a GET query) takes `attributes` (`[{slug, values}]`: one of the values of every filterable attribute named), `published_at` (`gte`, `lte`) and `parent` (page id).',
  input: z.object({
    page_type: z.string().min(1).max(128),
    channel: z.string().min(1).max(100).optional(),
    locale: Locale.optional(),
    filter: z.union([Json, z.string().max(8192)]).optional(),
    sort: z.enum(['published_at', 'title', 'sort']).optional(),
    first: z.coerce.number().int().min(1).max(100).default(24),
    after: z.string().min(1).max(2048).optional(),
  }),
  output: listOutput(StorefrontPageSummarySchema),
  http: { method: 'GET', path: '/pages' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontPageTypeGet = registry.define({
  name: 'storefront_page_type.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a page type',
  summary:
    'One page type by slug with its filterable attributes: the values that pages visible in the channel hold, with how many pages hold each. Use them in `filter.attributes` of `storefront_page.list`.',
  input: z.object({
    slug: z.string().min(1).max(128),
    channel: z.string().min(1).max(100).optional(),
    locale: Locale.optional(),
  }),
  output: z.object({
    slug: z.string(),
    name: z.string(),
    url_prefix: z.string().nullable(),
    attributes: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        input_type: z.string(),
        values: z.array(z.object({ slug: z.string(), name: z.string(), count: z.number().int() })),
      }),
    ),
  }),
  http: { method: 'GET', path: '/page-type' },
  channelScoped: true,
  ...STOREFRONT,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const SAMPLE_PAGE_TYPE = {
  id: 'ptp_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Information page',
  slug: 'information-page',
  description: null,
  icon: null,
  is_routable: true,
  url_prefix: '',
  url_prefix_translations: {},
  has_content: true,
  allowed_blocks: null,
  is_hierarchical: false,
  nested_urls: false,
  structured_data_type: 'web_page' as const,
  default_sort: 'published_at_desc' as const,
  include_in_sitemap: true,
  sitemap_priority: null,
  sitemap_changefreq: null,
  template_hint: null,
  role_attribute_map: {},
  attributes: [],
  sort: 0,
  page_count: 0,
  metadata: {},
  version: 1,
  created_at: '2026-12-15T10:00:00.000Z',
  updated_at: '2026-12-15T10:00:00.000Z',
};
const pageTypeEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F21',
    subjectType: 'page_type',
    description,
    data: PageTypeSchema,
    sample: SAMPLE_PAGE_TYPE,
    requiredPermission: 'page_types:read',
  });
export const pageTypeCreated = pageTypeEvent('page_type.created', 'A page type was created.');
export const pageTypeUpdated = pageTypeEvent('page_type.updated', 'A page type changed.');
export const pageTypeDeleted = pageTypeEvent('page_type.deleted', 'A page type was deleted.');

/** Page snapshot of events: the page without translations; content dropped above 256 KB. */
export const PageEventSchema = PageSchema.omit({
  translations: true,
  warnings: true,
  private_metadata: true,
}).extend({
  content_truncated: z.boolean().optional(),
});
const SAMPLE_PAGE = {
  id: 'pag_2KqX7mQ2nWc9RtYb1KzLpE',
  page_type: { id: SAMPLE_PAGE_TYPE.id, slug: SAMPLE_PAGE_TYPE.slug, name: SAMPLE_PAGE_TYPE.name },
  title: 'Delivery and assembly',
  slug: 'delivery',
  path: '/delivery',
  content: null,
  excerpt: null,
  word_count: 0,
  status: 'published' as const,
  state: 'published' as const,
  published_at: '2026-12-15T10:00:00.000Z',
  unpublish_at: null,
  first_published_at: '2026-12-15T10:00:00.000Z',
  channel_visibility: 'all' as const,
  channel_ids: [],
  parent_page_id: null,
  sort: 0,
  template: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: {},
  },
  external_reference: null,
  attributes: [],
  metadata: {},
  version: 1,
  deleted_at: null,
  created_at: '2026-12-15T10:00:00.000Z',
  updated_at: '2026-12-15T10:00:00.000Z',
};
export const pageCreated = eventRegistry.define({
  type: 'page.created',
  emitterModule: 'F21',
  subjectType: 'page',
  description: 'A page was created.',
  data: PageEventSchema,
  sample: SAMPLE_PAGE,
  requiredPermission: 'pages:read',
});
export const pageUpdated = eventRegistry.define({
  type: 'page.updated',
  emitterModule: 'F21',
  subjectType: 'page',
  description: 'A page changed; `changes` names the fields.',
  data: PageEventSchema,
  sample: SAMPLE_PAGE,
  requiredPermission: 'pages:read',
});
export const pagePublished = eventRegistry.define({
  type: 'page.published',
  emitterModule: 'F21',
  subjectType: 'page',
  description:
    'A page was published (or scheduled: `published_at` in the future). Scheduler-timed emission comes with the F21 scheduler job.',
  data: z.object({
    page_id: z.string(),
    channel_ids: z.array(z.string()),
    published_at: z.iso.datetime(),
    path: z.string().nullable(),
  }),
  sample: {
    page_id: SAMPLE_PAGE.id,
    channel_ids: [],
    published_at: '2026-12-15T10:00:00.000Z',
    path: '/delivery',
  },
  requiredPermission: 'pages:read',
});
export const pageUnpublished = eventRegistry.define({
  type: 'page.unpublished',
  emitterModule: 'F21',
  subjectType: 'page',
  description: 'A page stopped being visible.',
  data: z.object({
    page_id: z.string(),
    reason: z.enum(['unpublished', 'archived', 'expired', 'deleted']),
  }),
  sample: { page_id: SAMPLE_PAGE.id, reason: 'unpublished' as const },
  requiredPermission: 'pages:read',
});
export const pageDeleted = eventRegistry.define({
  type: 'page.deleted',
  emitterModule: 'F21',
  subjectType: 'page',
  description: 'A page was moved to the trash.',
  data: z.object({ page_id: z.string(), slug: z.string(), page_type_id: z.string() }),
  sample: { page_id: SAMPLE_PAGE.id, slug: 'delivery', page_type_id: SAMPLE_PAGE_TYPE.id },
  requiredPermission: 'pages:read',
});
export const pageTranslationUpdated = eventRegistry.define({
  type: 'page.translation.updated',
  emitterModule: 'F21',
  subjectType: 'page',
  description: 'The translation of a page in one locale changed.',
  data: z.object({ page_id: z.string(), locale: z.string(), fields: z.array(z.string()) }),
  sample: { page_id: SAMPLE_PAGE.id, locale: 'sr', fields: ['title', 'slug'] },
  requiredPermission: 'pages:read',
});
