// F21 §9.5, §9.6 SEO settings and SEO meta (slices F21.4 and F21.8, MVP part). Handlers:
// apps/api/src/content. The settings expose the fields these slices use; robots text and sitemap
// config came with F21.9, automatic redirects with F21.6; hreflang groups and the audit come with
// their slices.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { SITEMAP_CHANGEFREQ_VALUES } from './page.js';
import { registry } from './registry.js';
import { SeoAuditConfigSchema } from './seo-audit.js';

export const SEO_TEMPLATE_ENTITY_VALUES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'home',
] as const;
export const SEO_META_TYPE_VALUES = SEO_TEMPLATE_ENTITY_VALUES;
export const SEO_URL_PATTERN_KEYS = [
  'home',
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'search',
  'variant_param',
] as const;
export const SEO_DELETED_ENTITY_KINDS = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
export const SEO_DELETED_ENTITY_BEHAVIORS = [
  'redirect_parent',
  'redirect_home',
  'gone',
  'none',
] as const;
export const SEO_STRUCTURED_DATA_KEYS = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'organization',
  'website',
  'breadcrumbs',
] as const;
export const SEO_VERIFICATION_KEYS = [
  'google',
  'bing',
  'yandex',
  'pinterest',
  'facebook_domain',
] as const;

/** Per locale (`default` or a locale code) → text. */
const Localized = (max: number) =>
  z.record(z.string().regex(/^(default|[a-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/), z.string().max(max));

/** Template key: an entity type, `home` or `page_type:<slug>`. */
const TemplateKey = z
  .string()
  .regex(/^(product|category|collection|brand|page|home|page_type:[a-z0-9][a-z0-9-]{0,98})$/);

export const SITEMAP_CONFIG_TYPE_VALUES = SEO_TEMPLATE_ENTITY_VALUES;
export const MAX_ROBOTS_TXT_BYTES = 32 * 1024;

const SitemapTypeConfig = z.object({
  enabled: z.boolean().optional(),
  priority: z.number().min(0).max(1).optional(),
  changefreq: z.enum(SITEMAP_CHANGEFREQ_VALUES).optional(),
  /** `page` only: the page types in the sitemap (`ptp_…`); null or left out means every type. */
  page_type_ids: z.array(z.string().max(100)).max(100).nullable().optional(),
});

/** §8.6.1 one level of `sitemap_config` (the default or a channel override); all optional. */
export const SitemapConfigLevelSchema = z.object({
  enabled: z.boolean().optional(),
  max_urls_per_file: z.number().int().min(1).max(50_000).optional(),
  /** Leaves out products that cannot be bought now (default false). */
  exclude_out_of_stock: z.boolean().optional(),
  /** Pictures of an entry (default true). */
  include_images: z.boolean().optional(),
  /** The URLs of an entry in the other languages (default true). */
  include_alternates: z.boolean().optional(),
  entity_types: z.partialRecord(z.enum(SITEMAP_CONFIG_TYPE_VALUES), SitemapTypeConfig).optional(),
  custom_urls: z
    .array(
      z.object({
        path: z.string().regex(/^\//).max(2048),
        priority: z.number().min(0).max(1).optional(),
        changefreq: z.enum(SITEMAP_CHANGEFREQ_VALUES).optional(),
      }),
    )
    .max(1000)
    .optional(),
  /** Glob patterns (`*` any characters) over the path without locale prefix. */
  exclude_paths: z.array(z.string().regex(/^\//).max(500)).max(200).optional(),
});
export type SitemapConfigLevel = z.infer<typeof SitemapConfigLevelSchema>;

/** §8.6.1 `sitemap_config`: `default`, and overrides per channel slug merged onto it. */
export const SitemapConfigSchema = z.object({
  default: SitemapConfigLevelSchema.optional(),
  channels: z.record(z.string().max(100), SitemapConfigLevelSchema).optional(),
});
export type SitemapConfig = z.infer<typeof SitemapConfigSchema>;

export const SeoOrganizationSchema = z.object({
  type: z.enum(['Organization', 'OnlineStore', 'Store', 'LocalBusiness']).optional(),
  name: z.string().max(200).optional(),
  legal_name: z.string().max(200).optional(),
  logo_asset_id: z.string().nullable().optional(),
  url: z.url().max(2000).optional(),
  same_as: z.array(z.url().max(2000)).max(20).optional(),
  contact_points: z
    .array(
      z.object({
        contact_type: z.string().max(100),
        telephone: z.string().max(40).optional(),
        email: z.email().max(320).optional(),
        area_served: z.array(z.string().length(2)).max(50).optional(),
        available_language: z.array(z.string().max(35)).max(20).optional(),
      }),
    )
    .max(10)
    .optional(),
  address: z
    .object({
      street_address_1: z.string().max(200).optional(),
      city: z.string().max(100).optional(),
      postal_code: z.string().max(20).optional(),
      country: z.string().length(2).optional(),
    })
    .optional(),
  vat_id: z.string().max(40).optional(),
});

const SeoSettingsFields = {
  url_patterns: z.partialRecord(z.enum(SEO_URL_PATTERN_KEYS), z.string().min(1).max(300)),
  locale_url_strategy: z.enum(['none', 'path_prefix']),
  prefix_default_locale: z.boolean(),
  title_templates: z.record(TemplateKey, Localized(255)),
  description_templates: z.record(TemplateKey, Localized(500)),
  apply_template_to_custom_titles: z.boolean(),
  default_meta_description: Localized(300),
  default_og_image_asset_id: z.string().nullable(),
  twitter_site: z
    .string()
    .regex(/^@[A-Za-z0-9_]{1,15}$/)
    .nullable(),
  facebook_app_id: z
    .string()
    .regex(/^[0-9]{1,32}$/)
    .nullable(),
  verification_tags: z.partialRecord(z.enum(SEO_VERIFICATION_KEYS), z.string().max(200)),
  organization: SeoOrganizationSchema,
  website_search_action: z.object({
    enabled: z.boolean(),
    target_template: z.string().max(500),
  }),
  breadcrumbs: z.object({
    enabled: z.boolean(),
    include_home: z.boolean(),
    home_label: Localized(60),
  }),
  structured_data_enabled: z.partialRecord(z.enum(SEO_STRUCTURED_DATA_KEYS), z.boolean()),
  /** §8.7 per channel slug or `default`; ≤ 32 KB each (BR-F21-55). Empty: the §8.7 template. */
  robots_txt: z.record(
    z.string().regex(/^(default|[a-z0-9][a-z0-9-]{0,99})$/),
    z.string().max(MAX_ROBOTS_TXT_BYTES),
  ),
  sitemap_config: SitemapConfigSchema,
  auto_redirect_on_slug_change: z.boolean(),
  /** §8.9.1: the nightly audit, its thresholds and the checks switched off; replaced as a whole. */
  audit_config: SeoAuditConfigSchema,
  /** What the URL of a deleted entity does (BR-F21-45). */
  deleted_entity_behavior: z.partialRecord(
    z.enum(SEO_DELETED_ENTITY_KINDS),
    z.enum(SEO_DELETED_ENTITY_BEHAVIORS),
  ),
};

export const SeoSettingsSchema = z.object({
  ...SeoSettingsFields,
  updated_at: z.iso.datetime().nullable(),
  version: z.number().int(),
});
export type SeoSettings = z.infer<typeof SeoSettingsSchema>;

export const SAMPLE_SEO_SETTINGS: SeoSettings = {
  url_patterns: { product: '/products/{slug}' },
  locale_url_strategy: 'path_prefix',
  prefix_default_locale: false,
  title_templates: { product: { default: '{name} | {store_name}' } },
  description_templates: {},
  apply_template_to_custom_titles: false,
  default_meta_description: {},
  default_og_image_asset_id: null,
  twitter_site: null,
  facebook_app_id: null,
  verification_tags: {},
  organization: {},
  website_search_action: { enabled: true, target_template: '{storefront_url}/search?q=x' },
  breadcrumbs: { enabled: true, include_home: true, home_label: { en: 'Home' } },
  structured_data_enabled: { product: true },
  robots_txt: {},
  sitemap_config: {},
  auto_redirect_on_slug_change: true,
  audit_config: {},
  deleted_entity_behavior: { product: 'redirect_parent', page: 'gone' },
  updated_at: null,
  version: 1,
};

export const seoSettingsGet = registry.define({
  name: 'seo_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get SEO settings',
  summary:
    'The SEO settings of the environment (§5.9; defaults until first changed): URL patterns, title and description templates, social and verification tags, structured data.',
  input: z.object({}),
  output: SeoSettingsSchema,
  permissions: ['seo:read'],
  http: { method: 'GET', path: '/seo-settings' },
});

export const seoSettingsUpdate = registry.define({
  name: 'seo_settings.update',
  surface: 'admin',
  kind: 'action',
  title: 'Update SEO settings',
  summary:
    'Changes SEO settings; jsonb fields are replaced per top-level key (`robots_txt`, `sitemap_config` and `audit_config` as a whole). Changing a product, category, collection or brand URL pattern needs `confirm_url_change`; the old URLs then redirect to the new ones (BR-F21-53, in the background).',
  input: z.object(SeoSettingsFields).partial().extend({
    confirm_url_change: z.boolean().optional(),
    expected_version: z.number().int().optional(),
  }),
  output: SeoSettingsSchema,
  permissions: ['seo:write'],
  http: { method: 'PATCH', path: '/seo-settings' },
  supportsExpectedVersion: true,
});

export const SeoEntityRefSchema = z.object({
  type: z.enum(SEO_META_TYPE_VALUES),
  id: z.string().min(1).max(300),
});

export const seoSettingsPreviewTitle = registry.define({
  name: 'seo_settings.preview_title',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview an SEO title',
  summary:
    'The SEO title and description of an entity in a channel and locale (§8.5), with the stored templates or the given `template`. A page is previewed whatever its status, and `draft` replaces its texts by ones that are not saved yet.',
  input: z.object({
    entity: SeoEntityRefSchema,
    channel_id: z.string().min(1).max(100),
    locale: z.string().min(2).max(35).optional(),
    template: z.string().max(255).optional(),
    /** Pages only. An empty text or null counts as not filled in. */
    draft: z
      .object({
        title: z.string().max(255).optional(),
        excerpt: z.string().max(500).nullable().optional(),
        seo_title: z.string().max(70).nullable().optional(),
        seo_description: z.string().max(300).nullable().optional(),
      })
      .optional(),
  }),
  output: z.object({
    title: z.string(),
    description: z.string().nullable(),
    length: z.number().int(),
  }),
  permissions: ['seo:read'],
  http: { method: 'POST', path: '/seo-settings/preview-title' },
});

export const SeoMetaSchema = z.object({
  title: z.string(),
  description: z.string().nullable(),
  canonical: z.string(),
  robots: z.string(),
  og: z.object({
    type: z.enum(['website', 'product', 'article']),
    title: z.string(),
    description: z.string().nullable(),
    url: z.string(),
    image: z.object({ asset_id: z.string().nullable(), url: z.string() }).nullable(),
    locale: z.string(),
    site_name: z.string(),
  }),
  twitter: z.object({
    card: z.literal('summary_large_image'),
    site: z.string().nullable(),
    title: z.string(),
    description: z.string().nullable(),
    image: z.string().nullable(),
  }),
  alternates: z.array(z.object({ hreflang: z.string(), url: z.string() })),
  json_ld: z.array(z.record(z.string(), z.unknown())),
  verification: z.partialRecord(z.enum(SEO_VERIFICATION_KEYS), z.string()).nullable(),
});
export type SeoMeta = z.infer<typeof SeoMetaSchema>;

export const storefrontSeoMeta = registry.define({
  name: 'storefront_seo.meta',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get SEO meta',
  summary:
    'Title, description, canonical URL, robots, Open Graph, Twitter, alternates and JSON-LD of the home page or of a product, category, collection, brand or page by `id` or `slug` (§8.8.2); NOT_FOUND when it is not visible in the channel.',
  input: z
    .object({
      channel: z.string().min(1).max(100).optional(),
      locale: z.string().min(2).max(35).optional(),
      type: z.enum(SEO_META_TYPE_VALUES),
      id: z.string().min(1).max(300).optional(),
      slug: z.string().min(1).max(2600).optional(),
    })
    .refine(
      (input) => input.type === 'home' || input.id !== undefined || input.slug !== undefined,
      {
        error: 'id or slug is required',
        path: ['id'],
      },
    ),
  output: SeoMetaSchema,
  permissions: [],
  mcp: { exclude: true },
  http: { method: 'GET', path: '/seo/meta' },
  channelScoped: true,
});

export const seoSettingsUpdated = eventRegistry.define({
  type: 'seo_settings.updated',
  emitterModule: 'F21',
  subjectType: 'seo_settings',
  description: 'SEO settings of the environment changed.',
  data: z.object({ changed_fields: z.array(z.string()) }),
  sample: { changed_fields: ['title_templates'] },
  requiredPermission: 'seo:read',
});
