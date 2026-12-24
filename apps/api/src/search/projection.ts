import { createHash } from 'node:crypto';
import { encodePublicId, type StorefrontStock } from '@commerce/contracts';
import type { IndexField, IndexSchema, IndexSettings } from './engine/contract.js';
import { analyzerFor } from './engine/analyzers.js';
import { boostTagRules, boostTagsOf } from './merchandising.js';
import type {
  CatalogProduct,
  IndexedAttribute,
  SearchAttributeValues,
  SearchAvailability,
  SearchCatalog,
  SearchTaxonomy,
} from './projection-ports.js';

// F22 §5.1.1 / §8.1 (slice F22.3): the storefront product document of one channel and locale, and
// the index schema it is stored under. Document id = product public id.

export const DOCUMENT_SCHEMA_VERSION = 2;
const MAX_DESCRIPTION = 10_000;
const MAX_VARIANTS = 500;
const MAX_DOC_BYTES = 512 * 1024;

export type ProjectionPorts = {
  catalog: SearchCatalog;
  taxonomy: SearchTaxonomy;
  attributes: SearchAttributeValues;
  availability: SearchAvailability;
};

export type Availability = 'in_stock' | 'low_stock' | 'out_of_stock' | 'preorder' | 'backorder';
const AVAILABILITY_ORDER: Availability[] = [
  'in_stock',
  'low_stock',
  'preorder',
  'backorder',
  'out_of_stock',
];

/** §8.1 `variant_availability` from the F10 shopper view (no stock row: in stock, untracked). */
export function availabilityOf(stock: StorefrontStock | undefined): Availability {
  if (!stock) return 'in_stock';
  if (stock.preorder) return 'preorder';
  if (stock.stock_status === 'out_of_stock') return stock.backorder ? 'backorder' : 'out_of_stock';
  if (stock.backorder && !stock.is_available) return 'backorder';
  if (stock.is_low_stock || stock.stock_status === 'low_stock') return 'low_stock';
  return 'in_stock';
}

const bestAvailability = (values: readonly Availability[]): Availability =>
  AVAILABILITY_ORDER.find((candidate) => values.includes(candidate)) ?? 'out_of_stock';

/** §5.1.1: quantities only as a bucket. */
export function quantityBucket(quantity: number | null): string | null {
  if (quantity === null) return null;
  if (quantity <= 0) return '0';
  if (quantity === 1) return '1';
  if (quantity <= 5) return '2-5';
  if (quantity <= 20) return '6-20';
  return '>20';
}

/** A decimal amount in minor units of the currency (scaled long). */
export function minor(amount: string | null, decimals: number): number | null {
  if (amount === null) return null;
  return Math.round(Number(amount) * 10 ** decimals);
}

/** §5.1.1 search fields; weights are the defaults, the settings' weights apply at query time. */
export function indexSchema(): IndexSchema {
  const fields: IndexField[] = [
    { path: 'name', type: 'text', weight: 10, sort: true, autocomplete: true },
    { path: 'variants.sku', type: 'identifier', weight: 10 },
    { path: 'variants.gtin', type: 'identifier', weight: 10 },
    { path: 'variants.mpn', type: 'identifier' },
    { path: 'variants.name', type: 'text', weight: 7 },
    { path: 'brand.name', type: 'text', weight: 6, autocomplete: true },
    { path: 'categories.name', type: 'text', weight: 5, autocomplete: true },
    { path: 'tags.name', type: 'text', weight: 3 },
    { path: 'collections.name', type: 'text', weight: 2 },
    { path: 'seo_keywords', type: 'text', weight: 2 },
    { path: 'description', type: 'text', weight: 1 },
    { path: 'id', type: 'keyword', filter: true },
    { path: 'slug', type: 'keyword', filter: true },
    { path: 'product_type_id', type: 'keyword', filter: true },
    { path: 'product_kind', type: 'keyword', filter: true },
    { path: 'brand.id', type: 'keyword', filter: true, facet: true },
    { path: 'categories.path_ids', type: 'keyword', filter: true, facet: true },
    { path: 'categories.id', type: 'keyword', filter: true, facet: true },
    { path: 'primary_category_id', type: 'keyword', filter: true },
    { path: 'collections.id', type: 'keyword', filter: true, facet: true },
    { path: 'tags.id', type: 'keyword', filter: true, facet: true },
    { path: 'price_min', type: 'number', filter: true, facet: true, sort: true },
    { path: 'price_max', type: 'number', filter: true, sort: true },
    { path: 'discounted_price_min', type: 'number', filter: true, facet: true, sort: true },
    { path: 'discounted_price_max', type: 'number', filter: true, sort: true },
    { path: 'on_sale', type: 'boolean', filter: true, facet: true },
    { path: 'discount_percent', type: 'number', sort: true },
    { path: 'availability', type: 'keyword', filter: true, facet: true },
    { path: 'in_stock', type: 'boolean', filter: true, facet: true, sort: true },
    { path: 'available_for_purchase_at', type: 'date', filter: true },
    { path: 'rating_avg', type: 'number', filter: true, facet: true, sort: true },
    { path: 'rating_count', type: 'number', filter: true, sort: true },
    { path: 'popularity', type: 'number', sort: true },
    { path: 'units_30d', type: 'number', sort: true },
    { path: 'views_30d', type: 'number', sort: true },
    { path: 'created_at', type: 'date', filter: true, sort: true },
    { path: 'published_at', type: 'date', filter: true, sort: true },
    { path: 'search_boost', type: 'number', sort: true },
    // F22.7 §8.6: category rules' boosts and buries for engines without query-time boosts.
    { path: 'boost_tags', type: 'keyword', filter: true },
  ];
  return { fields };
}

export const schemaHash = (schema: IndexSchema) =>
  createHash('sha256')
    .update(JSON.stringify({ v: DOCUMENT_SCHEMA_VERSION, schema }))
    .digest('hex')
    .slice(0, 32);

export type IndexSearchSettings = {
  analyzer_overrides: Record<string, string>;
  typo_tolerance: {
    enabled: boolean;
    min_word_length_one_typo: number;
    min_word_length_two_typos: number;
  };
};

/** The engine settings of one locale's index (analyzer, typo); synonyms are sent at query time. */
export function indexSettings(locale: string, settings: IndexSearchSettings): IndexSettings {
  return {
    analyzer: analyzerFor(locale, settings.analyzer_overrides),
    typo: {
      enabled: settings.typo_tolerance.enabled,
      min_word_length_one_typo: settings.typo_tolerance.min_word_length_one_typo,
      min_word_length_two_typos: settings.typo_tolerance.min_word_length_two_typos,
    },
  };
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

const encodeAttributes = (
  attributes: Record<string, IndexedAttribute> | undefined,
  prefix: string,
) =>
  Object.fromEntries(
    Object.entries(attributes ?? {}).map(([slug, value]) => [
      slug,
      { ...value, ids: value.ids.map((id) => encodePublicId(prefix, id)) },
    ]),
  );

/**
 * §5.1.1 `discount_percent`: the largest percentage off of a variant, its shown price against the
 * higher of its price and compare-at price (as F07's `discount` sort); 0 when nothing is reduced.
 */
export function largestDiscount(
  variants: readonly {
    price: number | null;
    discounted_price: number | null;
    compare_at: number | null;
  }[],
): number {
  let best = 0;
  for (const variant of variants) {
    if (variant.price === null || variant.price <= 0) continue;
    const base = Math.max(variant.price, variant.compare_at ?? 0);
    const shown = Math.min(variant.price, variant.discounted_price ?? variant.price);
    const percent = Math.round(((base - shown) * 100 * 10_000) / base) / 10_000;
    if (percent > best) best = percent;
  }
  return best;
}

function mergeAttributes(
  own: Record<string, IndexedAttribute> | undefined,
  variants: readonly (Record<string, IndexedAttribute> | undefined)[],
): Record<string, IndexedAttribute> {
  const out: Record<string, IndexedAttribute> = {};
  for (const source of [own, ...variants]) {
    for (const [slug, value] of Object.entries(source ?? {})) {
      const entry = out[slug] ?? { ids: [], values: [] };
      value.ids.forEach((id, index) => {
        if (entry.ids.includes(id)) return;
        entry.ids.push(id);
        const text = value.values[index];
        if (text !== undefined) entry.values.push(text);
      });
      if (value.numeric) entry.numeric = [...new Set([...(entry.numeric ?? []), ...value.numeric])];
      if (value.bool !== undefined) entry.bool = (entry.bool ?? false) || value.bool;
      out[slug] = entry;
    }
  }
  return out;
}

/**
 * §8.1 `build_document` for a batch: the documents of the eligible ones of `productIds`, and the
 * ids that must be deleted (no longer eligible or no priced variant).
 */
export async function buildDocuments(
  ports: ProjectionPorts,
  channelId: string,
  locale: string,
  productIds: readonly string[],
  now: Date,
): Promise<{ upserts: { id: string; doc: Record<string, unknown> }[]; deletes: string[] }> {
  const products = (await ports.catalog.load(channelId, locale, productIds, now)).filter(
    (product) => product.variants.length > 0,
  );
  const found = new Set(products.map((product) => product.id));
  const deletes = productIds.filter((id) => !found.has(id)).map((id) => encodePublicId('prd', id));
  if (products.length === 0) return { upserts: [], deletes };
  const variantIds = products.flatMap((product) => product.variants.map((variant) => variant.id));
  const brandIds = [
    ...new Set(products.flatMap((product) => (product.brand_id ? [product.brand_id] : []))),
  ];
  const [categories, brands, tags, collections, attributes, stock] = await Promise.all([
    ports.taxonomy.categories(products, locale),
    ports.taxonomy.brands(brandIds, locale),
    ports.taxonomy.tags(products.map((product) => product.id)),
    ports.taxonomy.collections(
      products.map((product) => product.id),
      channelId,
      locale,
      now,
    ),
    ports.attributes.values(
      products.map((product) => product.id),
      variantIds,
      locale,
    ),
    ports.availability.describe(variantIds, channelId),
  ]);
  // F22.7: the boosts and buries of category rules this channel's documents carry as tags.
  const tagRules = await boostTagRules(channelId, locale, products[0]?.decimals ?? 2, now);
  const upserts = products.map((product) => ({
    id: encodePublicId('prd', product.id),
    doc: withBoostTags(
      documentOf(product, {
        categories: categories.get(product.id) ?? [],
        brand: product.brand_id ? (brands.get(product.brand_id) ?? null) : null,
        tags: tags.get(product.id) ?? [],
        collections: collections.get(product.id) ?? [],
        productAttributes: attributes.products.get(product.id),
        variantAttributes: attributes.variants,
        stock,
      }),
      tagRules,
    ),
  }));
  return { upserts, deletes };
}

function withBoostTags(
  doc: Record<string, unknown>,
  rules: Parameters<typeof boostTagsOf>[1],
): Record<string, unknown> {
  doc['boost_tags'] = boostTagsOf(doc, rules);
  return doc;
}

type Related = {
  categories: { id: string; name: string; slug: string; path_ids: string[]; depth: number }[];
  brand: { id: string; name: string; slug: string } | null;
  tags: { id: string; name: string }[];
  collections: { id: string; name: string; slug: string; position: number | null }[];
  productAttributes: Record<string, IndexedAttribute> | undefined;
  variantAttributes: Map<string, Record<string, IndexedAttribute>>;
  stock: Map<string, StorefrontStock>;
};

export function documentOf(product: CatalogProduct, related: Related): Record<string, unknown> {
  const decimals = product.decimals;
  const variants = product.variants.map((variant) => {
    const stock = related.stock.get(variant.id);
    const availability = availabilityOf(stock);
    const price = minor(variant.price, decimals);
    const discounted = minor(variant.discounted_price, decimals) ?? price;
    return {
      id: encodePublicId('var', variant.id),
      sku: variant.sku,
      gtin: variant.gtin,
      mpn: variant.mpn,
      name: variant.name,
      attributes: encodeAttributes(related.variantAttributes.get(variant.id), 'atv'),
      price,
      discounted_price: discounted,
      compare_at: minor(variant.compare_at, decimals),
      availability,
      in_stock: availability !== 'out_of_stock',
      quantity_available_bucket: quantityBucket(stock?.quantity_available ?? null),
      is_default: variant.is_default,
    };
  });
  const availability = bestAvailability(variants.map((variant) => variant.availability));
  const prices = variants
    .map((variant) => variant.price)
    .filter((value): value is number => value !== null);
  const priceMin =
    minor(product.price_min, decimals) ?? (prices.length ? Math.min(...prices) : null);
  const priceMax =
    minor(product.price_max, decimals) ?? (prices.length ? Math.max(...prices) : null);
  const discountedMin = minor(product.discounted_price_min, decimals) ?? priceMin;
  const discountedMax = minor(product.discounted_price_max, decimals) ?? priceMax;
  const compareAts = variants
    .map((variant) => variant.compare_at)
    .filter((value): value is number => value !== null);
  const compareAtMin = compareAts.length ? Math.min(...compareAts) : null;
  const onSale =
    (discountedMin !== null && priceMin !== null && discountedMin < priceMin) ||
    variants.some(
      (variant) =>
        variant.compare_at !== null && variant.price !== null && variant.compare_at > variant.price,
    );
  const discountPercent = largestDiscount(variants);
  // §5.1.1 size budget: in stock first, default first, then price.
  const ordered = [...variants].sort(
    (a, b) =>
      Number(b.in_stock) - Number(a.in_stock) ||
      Number(b.is_default) - Number(a.is_default) ||
      (a.price ?? 0) - (b.price ?? 0),
  );
  const doc: Record<string, unknown> = {
    id: encodePublicId('prd', product.id),
    slug: product.slug,
    name: product.name,
    description: product.description?.slice(0, MAX_DESCRIPTION) ?? null,
    seo_keywords: [product.seo_keywords, product.search_keywords].filter(Boolean).join(' ') || null,
    product_type_id: encodePublicId('pty', product.product_type_id),
    product_kind: product.product_kind,
    brand: related.brand ? { ...related.brand, id: encodePublicId('brd', related.brand.id) } : null,
    categories: related.categories.map((category) => ({
      ...category,
      id: encodePublicId('cat', category.id),
      path_ids: category.path_ids.map((id) => encodePublicId('cat', id)),
    })),
    primary_category_id: product.primary_category_id
      ? encodePublicId('cat', product.primary_category_id)
      : null,
    collections: related.collections.map((collection) => ({
      ...collection,
      id: encodePublicId('col', collection.id),
    })),
    tags: related.tags.map((tag) => ({ ...tag, id: encodePublicId('tag', tag.id) })),
    attributes: encodeAttributes(
      mergeAttributes(
        related.productAttributes,
        product.variants.map((variant) => related.variantAttributes.get(variant.id)),
      ),
      'atv',
    ),
    variants: ordered.length > MAX_VARIANTS ? ordered.slice(0, MAX_VARIANTS) : ordered,
    variants_truncated: ordered.length > MAX_VARIANTS,
    price_min: priceMin,
    price_max: priceMax,
    discounted_price_min: discountedMin,
    discounted_price_max: discountedMax,
    compare_at_min: compareAtMin,
    on_sale: onSale,
    discount_percent: discountPercent,
    currency: product.currency,
    availability,
    in_stock: availability !== 'out_of_stock',
    available_for_purchase_at: iso(product.available_for_purchase_at),
    rating_avg: product.rating_avg === null ? null : Number(product.rating_avg),
    rating_count: product.rating_count,
    // §8.10 popularity signals arrive with F22.9; until then every product is 0.
    popularity: 0,
    units_30d: 0,
    views_30d: 0,
    search_boost: product.search_boost,
    created_at: product.created_at.toISOString(),
    published_at: iso(product.published_at),
  };
  // Still too large (huge descriptions or attribute sets): fewer variants.
  while (
    Buffer.byteLength(JSON.stringify(doc)) > MAX_DOC_BYTES &&
    Array.isArray(doc['variants']) &&
    (doc['variants'] as unknown[]).length > 1
  ) {
    const list = doc['variants'] as unknown[];
    doc['variants'] = list.slice(0, Math.ceil(list.length / 2));
    doc['variants_truncated'] = true;
  }
  return doc;
}
