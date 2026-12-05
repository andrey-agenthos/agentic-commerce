import {
  encodePublicId,
  PRODUCT_RESTORE_DAYS,
  type Product,
  type Variant,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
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

export function presentVariant(row: VariantRow, context: ProductContext): Variant {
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
};

export function presentProduct(input: ProductPresentation): Product {
  const { row, type } = input;
  const context: ProductContext = { product: row, type };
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
    variants: input.variants.map((variant) => presentVariant(variant, context)),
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
