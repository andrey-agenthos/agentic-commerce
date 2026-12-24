import type { Product, Variant } from '@commerce/contracts';
import type { JSONContent } from '@tiptap/react';
import { entriesFromObject, entriesToObject, type MetadataEntry } from '../../../shared/form';
import { draftsOf, type AttributeDrafts } from './attribute-values';
import {
  listingPatch,
  variantPayload,
  variantToValues,
  type PriceRow,
  type Units,
  type VariantValues,
} from './variant-form';

export type ListingValue = {
  channel: string;
  is_published: boolean;
  published_at: string;
  unpublish_at: string;
  visible_in_listings: boolean;
  available_for_purchase_at: string;
};

export type ProductValues = {
  name: string;
  slug: string;
  /** Create: the server makes the slug. Edit: ask the server to regenerate it from the name. */
  slug_auto: boolean;
  short_description: string;
  description: JSONContent | null;
  seo: {
    title: string;
    description: string;
    /** Separated by commas. */
    keywords: string;
    noindex: boolean;
    canonical_url: string;
  };
  primary_category: string;
  brand: string;
  tax_class: string;
  attributes: AttributeDrafts;
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
  channel_listings: ListingValue[];
  /**
   * The default variant of a product type without variants, or the first variant of a product
   * being created; null when an existing product manages its variants in the grid.
   */
  variant: VariantValues | null;
};

const text = (value: string | null | undefined) => value ?? '';
const nullable = (value: string) => (value.trim() === '' ? null : value.trim());

/** The variant a single-variant product edits: the default one, else the first. */
export function defaultVariant(product: Product): Variant | undefined {
  return (
    product.variants.find((item) => item.id === product.default_variant_id) ?? product.variants[0]
  );
}

export function toProductValues(
  product: Product,
  units: Units,
  mode: 'edit' | 'create',
): ProductValues {
  const variant =
    product.product_type.has_variants && mode === 'edit' ? undefined : defaultVariant(product);
  return {
    name: product.name,
    slug: product.slug,
    slug_auto: product.id === '',
    short_description: text(product.short_description),
    description: product.description ?? null,
    seo: {
      title: text(product.seo.title),
      description: text(product.seo.description),
      keywords: product.seo.keywords.join(', '),
      noindex: product.seo.noindex,
      canonical_url: text(product.seo.canonical_url),
    },
    primary_category: text(product.primary_category),
    brand: text(product.brand),
    tax_class: text(product.tax_class),
    attributes: draftsOf(product.attributes),
    metadata: entriesFromObject(product.metadata),
    private_metadata: entriesFromObject(product.private_metadata),
    channel_listings: product.channel_listings.map((listing) => ({
      channel: listing.channel,
      is_published: listing.is_published,
      published_at: text(listing.published_at),
      unpublish_at: text(listing.unpublish_at),
      visible_in_listings: listing.visible_in_listings,
      available_for_purchase_at: text(listing.available_for_purchase_at),
    })),
    variant: variant ? variantToValues(variant, units) : null,
  };
}

const PRODUCT_KEYS = [
  'name',
  'slug',
  'slug_auto',
  'short_description',
  'description',
  'seo',
  'primary_category',
  'brand',
  'tax_class',
  'metadata',
  'private_metadata',
] as const;

export const isProductField = (field: string) =>
  (PRODUCT_KEYS as readonly string[]).includes(field);

/** The product fields of `product.update` / `product.create` for the changed form fields (null: all). */
export function productPayload(
  values: ProductValues,
  changed: ReadonlySet<string> | null,
): Record<string, unknown> {
  const has = (key: string) => changed === null || changed.has(key);
  const payload: Record<string, unknown> = {};
  if (has('name')) payload['name'] = values.name;
  if (has('slug') && !values.slug_auto && values.slug.trim() !== '')
    payload['slug'] = values.slug.trim();
  if (has('slug_auto') && values.slug_auto && changed !== null) payload['regenerate_slug'] = true;
  if (has('short_description')) payload['short_description'] = nullable(values.short_description);
  if (has('description')) payload['description'] = values.description;
  if (has('seo')) {
    payload['seo'] = {
      title: nullable(values.seo.title),
      description: nullable(values.seo.description),
      keywords: values.seo.keywords
        .split(',')
        .map((word) => word.trim())
        .filter((word) => word !== ''),
      noindex: values.seo.noindex,
      canonical_url: nullable(values.seo.canonical_url),
    };
  }
  if (has('primary_category')) payload['primary_category'] = nullable(values.primary_category);
  if (has('brand')) payload['brand'] = nullable(values.brand);
  if (has('tax_class')) payload['tax_class'] = nullable(values.tax_class);
  if (has('metadata')) payload['metadata'] = entriesToObject(values.metadata);
  if (has('private_metadata'))
    payload['private_metadata'] = entriesToObject(values.private_metadata);
  return payload;
}

const listingInput = (row: ListingValue) => ({
  channel: row.channel,
  is_published: row.is_published,
  published_at: nullable(row.published_at),
  unpublish_at: nullable(row.unpublish_at),
  visible_in_listings: row.visible_in_listings,
  available_for_purchase_at: nullable(row.available_for_purchase_at),
});

/** The body of `product.update_channel_listings`: rows that changed or are new, and removed channels. */
export function productListingPatch(next: readonly ListingValue[], base: readonly ListingValue[]) {
  const before = new Map(base.map((row) => [row.channel, row]));
  return {
    add_or_update: next
      .filter((row) => JSON.stringify(before.get(row.channel)) !== JSON.stringify(row))
      .map(listingInput),
    remove_channels: base
      .filter((row) => !next.some((item) => item.channel === row.channel))
      .map((row) => row.channel),
  };
}

/** The single variant of `product.create`, with its prices. */
export function createVariantPayload(variant: VariantValues, canWriteCost: boolean) {
  const rows = listingPatch(variant.prices, [], canWriteCost).filter(
    (row) => row.price !== null || row.compare_at !== null,
  );
  return {
    ...variantPayload(variant, null),
    ...(rows.length > 0 ? { channel_listings: rows } : {}),
  };
}

/** Unsaved product of create mode: the shape of `Product` with nothing in it yet. */
export function draftProduct(
  type: { id: string; name: string; kind: Product['product_type']['kind']; has_variants: boolean },
  name: string,
): Product {
  const blank: Variant = {
    id: '',
    product_id: '',
    sku: null,
    name: null,
    display_name: name,
    sort_order: 0,
    is_default: true,
    selection_signature: null,
    gtin: null,
    gtin_format: null,
    isbn: null,
    isbn13: null,
    mpn: null,
    weight_grams: null,
    effective_weight_grams: '0',
    dimensions_mm: { length: null, width: null, height: null },
    track_inventory: true,
    quantity_limits: {
      min_per_order: 1,
      max_per_order: null,
      increment: 1,
      max_per_customer: null,
    },
    preorder: { enabled: false, end_at: null, global_threshold: null, ships_on: null },
    is_shipping_required: null,
    is_open_amount: false,
    external_reference: null,
    deleted_at: null,
    attributes: [],
    channel_listings: [],
    media: [],
    thumbnail: null,
    metadata: {},
    private_metadata: {},
    version: 0,
    created_at: '',
    updated_at: '',
  };
  return {
    id: '',
    product_type: {
      id: type.id,
      name: type.name,
      kind: type.kind,
      has_variants: type.has_variants,
    },
    name,
    slug: '',
    description: null,
    description_plaintext: null,
    short_description: null,
    status: 'draft',
    status_changed_at: '',
    primary_category: null,
    brand: null,
    tax_class: null,
    default_variant_id: null,
    weight_grams: null,
    weight_display: null,
    seo: {
      title: null,
      description: null,
      keywords: [],
      og_image: null,
      canonical_url: null,
      noindex: false,
      structured_data_overrides: {},
    },
    search_keywords: [],
    search_boost: 0,
    rating: { average: null, count: 0 },
    is_gift_card_physical: false,
    available_variant_count: 0,
    missing_required_count: 0,
    external_reference: null,
    archived_at: null,
    first_published_at: null,
    deleted_at: null,
    purge_after: null,
    attributes: [],
    channel_listings: [],
    media: [],
    thumbnail: null,
    variants: [blank],
    variants_count: 0,
    metadata: {},
    private_metadata: {},
    version: 0,
    created_at: '',
    updated_at: '',
  };
}

export type { PriceRow };
