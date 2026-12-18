// F08 §9.5 Storefront collection and brand operations (slices F08.6, F08.8). Handlers:
// apps/api/src/collections/storefront.ts and apps/api/src/brands/storefront.ts. Hidden entities
// answer NOT_FOUND, never PERMISSION_DENIED; rules, pins, exclusions, materialization state,
// private metadata and external references are never exposed. Manufacturer data of a brand is
// (GPSR).
import { z } from 'zod';
import { listOutput } from '../list.js';
import { COLLECTION_SORT_VALUES } from './collection.js';
import { StorefrontProductSummarySchema } from './storefront-product.js';
import { StorefrontBrandSummarySchema, type StorefrontBrandSummary } from './storefront-refs.js';
import { registry } from './registry.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };
const Channel = z.string().min(1).max(100).optional();
const Locale = z.string().min(2).max(35).optional();
const Json = z.record(z.string(), z.unknown());
const QueryBoolean = z.preprocess(
  (v) => (v === 'true' ? true : v === 'false' ? false : v),
  z.boolean(),
);
const Page = {
  first: z.coerce.number().int().min(1).max(100).default(24),
  after: z.string().min(1).max(2048).optional(),
};

export const StorefrontCollectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: Json.nullable(),
  background_image: z.object({ asset_id: z.string(), alt: z.string().nullable() }).nullable(),
  sort_strategy: z.enum(COLLECTION_SORT_VALUES),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
  }),
  metadata: Json,
});
export type StorefrontCollection = z.infer<typeof StorefrontCollectionSchema>;

export const storefrontCollectionGet = registry.define({
  name: 'storefront_collection.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a collection',
  summary:
    'One collection by `id` or `slug` (a localized slug resolves too), only when it is live in the channel; NOT_FOUND otherwise.',
  input: z
    .object({
      id: z.string().min(1).max(300).optional(),
      slug: z.string().min(1).max(255).optional(),
      channel: Channel,
      locale: Locale,
    })
    .refine((v) => (v.id === undefined) !== (v.slug === undefined), {
      error: 'Exactly one of id and slug.',
    }),
  output: StorefrontCollectionSchema,
  http: { method: 'GET', path: '/collection' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontCollectionList = registry.define({
  name: 'storefront_collection.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List the collections of a channel',
  summary: 'Collections live in the channel, by name (default) or newest publication.',
  input: z.object({
    channel: Channel,
    locale: Locale,
    search: z.string().min(1).max(200).optional(),
    sort: z.enum(['name', 'published_at']).optional(),
    ...Page,
  }),
  output: listOutput(StorefrontCollectionSchema),
  http: { method: 'GET', path: '/collections' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontCollectionProducts = registry.define({
  name: 'storefront_collection.products',
  surface: 'storefront',
  kind: 'list',
  title: 'List the products of a collection',
  summary:
    'Products of a live collection visible in the channel. `sort` default puts the pinned products first and then the collection strategy; the others ignore pins.',
  input: z.object({
    collection: z.string().min(1).max(300),
    channel: Channel,
    locale: Locale,
    sort: z.enum(['default', ...COLLECTION_SORT_VALUES.filter((s) => s !== 'manual')]).optional(),
    ...Page,
  }),
  output: listOutput(StorefrontProductSummarySchema),
  http: { path: '/collection/{collection}/products' },
  channelScoped: true,
  ...STOREFRONT,
});

/** The brand of a product card (`StorefrontProductSummary.brand`). */
export { StorefrontBrandSummarySchema, type StorefrontBrandSummary };

export const StorefrontBrandSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: Json.nullable(),
  logo_asset_id: z.string().nullable(),
  logo_dark_asset_id: z.string().nullable(),
  banner_asset_id: z.string().nullable(),
  website_url: z.string().nullable(),
  country_of_origin: z.string().nullable(),
  is_featured: z.boolean(),
  manufacturer: z.object({
    legal_name: z.string().nullable(),
    address: Json.nullable(),
    email: z.string().nullable(),
    contact_url: z.string().nullable(),
  }),
  eu_responsible_person: Json.nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
  }),
  product_count: z.number().int(),
  metadata: Json,
});
export type StorefrontBrand = z.infer<typeof StorefrontBrandSchema>;

export const storefrontBrandGet = registry.define({
  name: 'storefront_brand.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a brand',
  summary:
    'One visible brand by `id` or `slug`, with its manufacturer data (GPSR) and the number of products visible in the channel.',
  input: z
    .object({
      id: z.string().min(1).max(300).optional(),
      slug: z.string().min(1).max(255).optional(),
      channel: Channel,
      locale: Locale,
    })
    .refine((v) => (v.id === undefined) !== (v.slug === undefined), {
      error: 'Exactly one of id and slug.',
    }),
  output: StorefrontBrandSchema,
  http: { method: 'GET', path: '/brand' },
  ...STOREFRONT,
});

export const storefrontBrandList = registry.define({
  name: 'storefront_brand.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List the visible brands',
  summary:
    'Visible brands by name or manual order. `only_with_products` (needs `channel`) hides brands with no product visible in the channel.',
  input: z.object({
    channel: Channel,
    locale: Locale,
    is_featured: QueryBoolean.optional(),
    only_with_products: QueryBoolean.optional(),
    search: z.string().min(1).max(200).optional(),
    sort: z.enum(['name', 'sort_order']).optional(),
    ...Page,
  }),
  output: listOutput(StorefrontBrandSchema),
  http: { method: 'GET', path: '/brands' },
  ...STOREFRONT,
});

export const storefrontBrandProducts = registry.define({
  name: 'storefront_brand.products',
  surface: 'storefront',
  kind: 'list',
  title: 'List the products of a brand',
  summary: 'Products of a visible brand that are visible and listed in the channel.',
  input: z.object({
    brand: z.string().min(1).max(300),
    channel: Channel,
    locale: Locale,
    sort: z
      .enum(['newest', 'price_asc', 'price_desc', 'name_asc', 'name_desc', 'rating_desc'])
      .optional(),
    ...Page,
  }),
  output: listOutput(StorefrontProductSummarySchema),
  http: { path: '/brand/{brand}/products' },
  channelScoped: true,
  ...STOREFRONT,
});
