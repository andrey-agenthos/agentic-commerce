import {
  encodePublicId,
  PRODUCT_RESTORE_DAYS,
  type AssignedAttribute,
  type Product,
  type ProductMedia,
  type Variant,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { lookupAssetFacts } from '../media/index.js';
import {
  NO_VIEWER,
  presentProductListing,
  presentVariantListing,
  type Viewer,
} from './listing-present.js';
import type { AttributeAssignments } from './ports.js';
import { fromGrams, isbn13Of } from './rules.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type TypeRow = schema.ProductTypeRow;

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value === null ? null : iso(value));

export const productId = (uuid: string): string => encodePublicId('prd', uuid);
export const variantId = (uuid: string): string => encodePublicId('var', uuid);
const optionalId = (prefix: string, uuid: string | null) =>
  uuid === null ? null : encodePublicId(prefix, uuid);

/** A numeric column as the API shows it: no trailing zeros ("200.000" → "200"). */
const decimal = (value: string | null): string | null =>
  value === null ? null : Number(value).toString();

export type ProductContext = {
  product: Pick<ProductRow, 'id' | 'name' | 'default_variant_id' | 'weight_grams'>;
  type: Pick<TypeRow, 'default_weight_grams'>;
};

/** The listings of a product and of its variants, loaded once for an output (F07.3). */
export type ListingData = {
  productListings: schema.ProductChannelListingRow[];
  variantListings: schema.VariantChannelListingRow[];
  /** Decimals of each currency in use. */
  decimals: ReadonlyMap<string, number>;
  now: Date;
  viewer: Viewer;
  /** Media of the product in order, the media of its variants and what the assets are (F07.5). */
  productMedia: schema.ProductMediaRow[];
  mediaTranslations: schema.ProductMediaTranslationRow[];
  variantMedia: schema.VariantMediaRow[];
  /** By asset uuid. */
  assets: ReadonlyMap<string, { kind: string; trashed: boolean }>;
};

export const NO_LISTINGS: ListingData = {
  productListings: [],
  variantListings: [],
  decimals: new Map(),
  now: new Date(0),
  viewer: NO_VIEWER,
  productMedia: [],
  mediaTranslations: [],
  variantMedia: [],
  assets: new Map(),
};

export async function loadListings(
  productRowId: string,
  variantIds: readonly string[],
  now: Date,
  viewer: Viewer,
): Promise<ListingData> {
  const productListings = await db
    .select()
    .from(schema.productChannelListing)
    .where(sql`${schema.productChannelListing.product_id} = ${productRowId}`)
    .orderBy(schema.productChannelListing.created_at, schema.productChannelListing.id);
  const variantListings =
    variantIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.variantChannelListing)
          .where(inArray(schema.variantChannelListing.variant_id, [...variantIds]))
          .orderBy(schema.variantChannelListing.created_at, schema.variantChannelListing.id);
  const codes = [...new Set(productListings.map((listing) => listing.currency))];
  const rows =
    codes.length === 0
      ? []
      : await db
          .select({ code: schema.currency.code, decimals: schema.currency.decimals })
          .from(schema.currency)
          .where(inArray(schema.currency.code, codes));
  const productMedia = await db
    .select()
    .from(schema.productMedia)
    .where(eq(schema.productMedia.product_id, productRowId))
    .orderBy(schema.productMedia.sort_order, schema.productMedia.id);
  const mediaIds = productMedia.map((row) => row.id);
  const mediaTranslations =
    mediaIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.productMediaTranslation)
          .where(inArray(schema.productMediaTranslation.product_media_id, mediaIds))
          .orderBy(schema.productMediaTranslation.locale);
  const variantMedia =
    variantIds.length === 0 || mediaIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.variantMedia)
          .where(inArray(schema.variantMedia.variant_id, [...variantIds]))
          .orderBy(schema.variantMedia.sort_order);
  const publicAssets = [...new Set(productMedia.map((row) => encodePublicId('ast', row.asset_id)))];
  const facts = await lookupAssetFacts(publicAssets);
  const assets = new Map<string, { kind: string; trashed: boolean }>();
  for (const row of productMedia) {
    const fact = facts.get(encodePublicId('ast', row.asset_id));
    if (fact) assets.set(row.asset_id, { kind: fact.kind, trashed: fact.trashed });
  }
  return {
    productListings,
    variantListings,
    decimals: new Map(rows.map((row) => [row.code, row.decimals])),
    now,
    viewer,
    productMedia,
    mediaTranslations,
    variantMedia,
    assets,
  };
}

export function presentProductMedia(row: schema.ProductMediaRow, data: ListingData): ProductMedia {
  const fact = data.assets.get(row.asset_id);
  return {
    id: encodePublicId('pmd', row.id),
    asset: encodePublicId('ast', row.asset_id),
    role: row.role,
    sort_order: row.sort_order,
    alt: row.alt,
    caption: row.caption,
    is_hidden_from_gallery: row.is_hidden_from_gallery,
    asset_kind: fact?.kind ?? null,
    is_asset_missing: fact === undefined || fact.trashed,
    translations: data.mediaTranslations
      .filter((translation) => translation.product_media_id === row.id)
      .map((translation) => ({
        locale: translation.locale,
        alt: translation.alt,
        caption: translation.caption,
        status: translation.status,
        translated_by: translation.translated_by,
      })),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

const usableImage = (row: schema.ProductMediaRow, data: ListingData): boolean => {
  const fact = data.assets.get(row.asset_id);
  return fact !== undefined && !fact.trashed && fact.kind === 'image';
};

/** BR-F07-43: the thumbnail role, else the first gallery image. An asset id, or null. */
export function productThumbnail(data: ListingData): string | null {
  const chosen =
    data.productMedia.find((row) => row.role === 'thumbnail' && usableImage(row, data)) ??
    data.productMedia.find((row) => row.role === 'gallery' && usableImage(row, data));
  return chosen ? encodePublicId('ast', chosen.asset_id) : null;
}

/** BR-F07-43/44: the media of a variant, and its first image, else the product thumbnail. */
function variantMediaOf(variantRowId: string, data: ListingData) {
  const links = data.variantMedia.filter((link) => link.variant_id === variantRowId);
  const rows = links.flatMap((link) => {
    const row = data.productMedia.find((candidate) => candidate.id === link.product_media_id);
    return row ? [row] : [];
  });
  const first = rows.find((row) => usableImage(row, data));
  return {
    media: rows.map((row) => encodePublicId('pmd', row.id)),
    thumbnail: first ? encodePublicId('ast', first.asset_id) : productThumbnail(data),
  };
}

/** What products and variants hold, by their raw uuid (`AttributeAssignments.assigned`). */
export type AssignedByOwner = ReadonlyMap<string, AssignedAttribute[]>;

const decimalsOf = (data: ListingData, currency: string) => data.decimals.get(currency) ?? 2;

export function presentVariant(
  row: VariantRow,
  context: ProductContext,
  attributes: AssignedByOwner,
  listings: ListingData = NO_LISTINGS,
): Variant {
  const effective =
    row.weight_grams ?? context.product.weight_grams ?? context.type.default_weight_grams ?? '0';
  return {
    id: variantId(row.id),
    product_id: productId(row.product_id),
    sku: row.sku,
    name: row.name,
    display_name: row.name ?? context.product.name,
    sort_order: row.sort_order,
    is_default: context.product.default_variant_id === row.id,
    selection_signature: row.selection_signature,
    gtin: row.gtin,
    gtin_format: row.gtin_format,
    isbn: row.isbn,
    isbn13: row.isbn === null ? null : isbn13Of(row.isbn),
    mpn: row.mpn,
    weight_grams: decimal(row.weight_grams),
    effective_weight_grams: decimal(effective) ?? '0',
    dimensions_mm: {
      length: decimal(row.length_mm),
      width: decimal(row.width_mm),
      height: decimal(row.height_mm),
    },
    track_inventory: row.track_inventory,
    quantity_limits: {
      min_per_order: row.min_quantity_per_order,
      max_per_order: row.max_quantity_per_order,
      increment: row.quantity_increment,
      max_per_customer: row.max_quantity_per_customer,
    },
    preorder: {
      enabled: row.is_preorder,
      end_at: isoOrNull(row.preorder_end_at),
      global_threshold: row.preorder_global_threshold,
      ships_on: row.preorder_ships_on,
    },
    is_shipping_required: row.is_shipping_required,
    is_open_amount: row.is_open_amount,
    external_reference: row.external_reference,
    deleted_at: isoOrNull(row.deleted_at),
    attributes: attributes.get(row.id) ?? [],
    ...variantMediaOf(row.id, listings),
    channel_listings: listings.variantListings
      .filter((listing) => listing.variant_id === row.id)
      .map((listing) =>
        presentVariantListing(listing, {
          variant: row,
          productListing: listings.productListings.find(
            (candidate) => candidate.channel_id === listing.channel_id,
          ),
          now: listings.now,
          decimals: decimalsOf(listings, listing.currency),
          viewer: listings.viewer,
        }),
      ),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export type ProductPresentation = {
  row: ProductRow;
  type: TypeRow;
  /** The first 100 non-deleted variants in order. */
  variants: readonly VariantRow[];
  variantsCount: number;
  weightUnit: (typeof schema.WEIGHT_UNITS)[number];
  /** Of the product and of `variants`. */
  attributes: AssignedByOwner;
  listings?: ListingData;
};

export function presentProduct(input: ProductPresentation): Product {
  const { row, type } = input;
  const context: ProductContext = { product: row, type };
  const listings = input.listings ?? NO_LISTINGS;
  const purgeAfter =
    row.deleted_at === null
      ? null
      : new Date(row.deleted_at.getTime() + PRODUCT_RESTORE_DAYS * 86_400_000);
  return {
    id: productId(row.id),
    product_type: {
      id: encodePublicId('pty', type.id),
      name: type.name,
      kind: type.kind,
      has_variants: type.has_variants,
    },
    name: row.name,
    slug: row.slug,
    description: row.description,
    description_plaintext: row.description_plaintext,
    short_description: row.short_description,
    status: row.status,
    status_changed_at: iso(row.status_changed_at),
    primary_category: optionalId('cat', row.primary_category_id),
    brand: optionalId('brd', row.brand_id),
    tax_class: optionalId('txc', row.tax_class_id),
    default_variant_id: optionalId('var', row.default_variant_id),
    weight_grams: decimal(row.weight_grams),
    weight_display:
      row.weight_grams === null
        ? null
        : { value: fromGrams(row.weight_grams, input.weightUnit), unit: input.weightUnit },
    seo: {
      title: row.seo_title,
      description: row.seo_description,
      keywords: row.seo_keywords,
      og_image: optionalId('ast', row.og_image_asset_id),
      canonical_url: row.canonical_url,
      noindex: row.noindex,
      structured_data_overrides: row.structured_data_overrides,
    },
    search_keywords: row.search_keywords,
    search_boost: row.search_boost,
    rating: { average: decimal(row.rating_average), count: row.rating_count },
    is_gift_card_physical: row.is_gift_card_physical,
    available_variant_count: row.available_variant_count,
    missing_required_count: row.missing_required_count,
    external_reference: row.external_reference,
    archived_at: isoOrNull(row.archived_at),
    first_published_at: isoOrNull(row.first_published_at),
    deleted_at: isoOrNull(row.deleted_at),
    purge_after: isoOrNull(purgeAfter),
    attributes: input.attributes.get(row.id) ?? [],
    channel_listings: listings.productListings.map((listing) =>
      presentProductListing(listing, listings.now, decimalsOf(listings, listing.currency)),
    ),
    media: listings.productMedia.map((media) => presentProductMedia(media, listings)),
    thumbnail: productThumbnail(listings),
    variants: input.variants.map((variant) =>
      presentVariant(variant, context, input.attributes, listings),
    ),
    variants_count: input.variantsCount,
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** The first 100 non-deleted variants of a product and how many there are. */
export async function loadVariants(
  productRowId: string,
): Promise<{ rows: VariantRow[]; count: number }> {
  const live = sql`${schema.productVariant.product_id} = ${productRowId} and ${schema.productVariant.deleted_at} is null`;
  const rows = await db
    .select()
    .from(schema.productVariant)
    .where(live)
    .orderBy(schema.productVariant.sort_order, schema.productVariant.id)
    .limit(100);
  const [count] = await db
    .select({ n: sql<string>`count(*)::text` })
    .from(schema.productVariant)
    .where(live);
  return { rows, count: Number(count?.n ?? 0) };
}

/** The attributes of a product and of the given variants, one read per level. */
export async function loadAssigned(
  assignments: Pick<AttributeAssignments, 'assigned'>,
  typeId: string,
  owners: { products?: readonly string[]; variants?: readonly string[] },
): Promise<AssignedByOwner> {
  const products = await assignments.assigned('product', typeId, owners.products ?? []);
  const variants = await assignments.assigned('variant', typeId, owners.variants ?? []);
  return new Map([...products, ...variants]);
}
