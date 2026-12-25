// F08 §9.5 Storefront category operations (slice F08.5): the visible category tree, a category by
// id, slug or localized slug path, breadcrumbs and the products of a category. Handlers:
// apps/api/src/categories/storefront.ts. Hidden categories answer NOT_FOUND, never
// PERMISSION_DENIED; private metadata, the external reference, pins as such and counts of hidden
// products are never exposed.
import { z } from 'zod';
import { listOutput } from '../list.js';
import { CATEGORY_LISTING_STRATEGIES } from './category-membership.js';
import { StorefrontProductSummarySchema } from './storefront-product.js';
import { StorefrontBreadcrumbSchema } from './storefront-refs.js';
import { registry } from './registry.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };
const Channel = z.string().min(1).max(100).optional();
const Locale = z.string().min(2).max(35).optional();
const Json = z.record(z.string(), z.unknown());

/** `/c/<slug_path>` is the storefront URL of a category (F08 §8.2). */
export { StorefrontBreadcrumbSchema };

export const StorefrontCategoryNodeSchema: z.ZodType<{
  id: string;
  name: string;
  slug: string;
  url_path: string;
  product_count?: number | undefined;
  noindex?: boolean | undefined;
  canonical_url?: string | undefined;
  children: unknown[];
}> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    url_path: z.string(),
    product_count: z.number().int().optional(),
    /** Set only when true: hidden from search engines. */
    noindex: z.boolean().optional(),
    /** Set only when the category has its own canonical URL. */
    canonical_url: z.string().optional(),
    children: z.array(StorefrontCategoryNodeSchema),
  }),
);

export const StorefrontCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  slug_path: z.string(),
  url_path: z.string(),
  /** Set when the category was resolved through a path other than the canonical one of the locale. */
  canonical_url_path: z.string().nullable(),
  description: Json.nullable(),
  depth: z.number().int(),
  parent: z.object({ id: z.string(), name: z.string(), slug: z.string() }).nullable(),
  breadcrumbs: z.array(StorefrontBreadcrumbSchema),
  children: z.array(StorefrontBreadcrumbSchema),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
  }),
  /** schema.org BreadcrumbList JSON-LD of the category page. */
  structured_data: Json,
  effective_default_sort: z.string(),
  /**
   * The effective facet configuration after inheritance (§5.1.1, BR-F08-16). Attribute facets
   * carry `attribute_slug` (B1A.3); ones whose attribute is not filterable in the storefront are
   * left out.
   */
  facets: z.object({ facets: z.array(Json), hidden: z.array(z.string()) }),
  layout_key: z.string().nullable(),
  metadata: Json,
});
export type StorefrontCategory = z.infer<typeof StorefrontCategorySchema>;

export const storefrontCategoryGet = registry.define({
  name: 'storefront_category.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a category',
  summary:
    'One visible category by `id`, `slug` or `slug_path`. A `slug_path` is resolved first against the localized paths of `locale`, then the default ones; when it is not the canonical path of the locale, `canonical_url_path` says where the storefront should redirect. `facets` is the effective facet configuration; each attribute facet carries `attribute_slug` for `storefront_product.facets`, and attributes no longer visible and filterable in the storefront are left out. NOT_FOUND for a hidden category or one inside a hidden branch.',
  input: z
    .object({
      id: z.string().min(1).max(300).optional(),
      slug: z.string().min(1).max(255).optional(),
      slug_path: z.string().min(1).max(2600).optional(),
      locale: Locale,
      channel: Channel,
    })
    .refine((v) => [v.id, v.slug, v.slug_path].filter((x) => x !== undefined).length === 1, {
      error: 'Exactly one of id, slug and slug_path.',
    }),
  output: StorefrontCategorySchema,
  http: { method: 'GET', path: '/category' },
  ...STOREFRONT,
});

export const storefrontCategoryTree = registry.define({
  name: 'storefront_category.tree',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the visible category tree',
  summary:
    'Visible categories nested, siblings in order, up to `max_depth` levels (default 3, at most 5) and 2 000 nodes. `root` is an id or slug. `with_counts` adds the number of products in each category and below.',
  input: z.object({
    root: z.string().min(1).max(300).optional(),
    max_depth: z.coerce.number().int().min(1).max(5).optional(),
    with_counts: z
      .preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean())
      .optional(),
    locale: Locale,
    channel: Channel,
  }),
  output: z.object({ items: z.array(StorefrontCategoryNodeSchema) }),
  http: { method: 'GET', path: '/category/tree' },
  ...STOREFRONT,
});

export const storefrontCategoryBreadcrumbs = registry.define({
  name: 'storefront_category.breadcrumbs',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the breadcrumbs of a category',
  summary: 'The categories from the root to this one, with their names and URL paths in `locale`.',
  input: z
    .object({
      id: z.string().min(1).max(300).optional(),
      slug_path: z.string().min(1).max(2600).optional(),
      locale: Locale,
    })
    .refine((v) => (v.id === undefined) !== (v.slug_path === undefined), {
      error: 'Exactly one of id and slug_path.',
    }),
  output: z.object({ items: z.array(StorefrontBreadcrumbSchema) }),
  http: { method: 'GET', path: '/category/breadcrumbs' },
  ...STOREFRONT,
});

export const storefrontCategoryProducts = registry.define({
  name: 'storefront_category.products',
  surface: 'storefront',
  kind: 'list',
  title: 'List the products of a category',
  summary:
    'Products visible in the channel and listed there, in the category or (by default) its descendants. `sort` default puts the pinned products first and then the effective default sort of the category; the others ignore pins.',
  input: z.object({
    category: z.string().min(1).max(300),
    channel: Channel,
    locale: Locale,
    include_descendants: z
      .preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean())
      .optional(),
    sort: z.enum(CATEGORY_LISTING_STRATEGIES).optional(),
    first: z.coerce.number().int().min(1).max(100).default(24),
    after: z.string().min(1).max(2048).optional(),
  }),
  output: listOutput(StorefrontProductSummarySchema),
  http: { path: '/category/{category}/products' },
  channelScoped: true,
  ...STOREFRONT,
});
