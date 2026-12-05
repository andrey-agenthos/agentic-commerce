import {
  encodePublicId,
  type ProductChannelListing,
  type VariantChannelListing,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type ProductListingRow = schema.ProductChannelListingRow;
type VariantListingRow = schema.VariantChannelListingRow;

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value === null ? null : iso(value));

/** What the reader of an output may see. */
export type Viewer = { includeCost: boolean };
export const NO_VIEWER: Viewer = { includeCost: false };

/** An amount with the decimals of its currency ("79" → "79.00"). */
export function money(value: string | null, decimals: number): string | null {
  return value === null ? null : Number(value).toFixed(decimals);
}

/** §8.1: whether the product shows in the channel at `now`. */
export function computeVisible(
  product: Pick<ProductRow, 'status' | 'deleted_at'>,
  listing: Pick<ProductListingRow, 'is_published' | 'published_at' | 'unpublish_at'>,
  now: Date,
): boolean {
  return (
    product.status === 'active' &&
    product.deleted_at === null &&
    listing.is_published &&
    listing.published_at !== null &&
    listing.published_at <= now &&
    (listing.unpublish_at === null || listing.unpublish_at > now)
  );
}

export function availabilityOf(
  listing: ProductListingRow,
  now: Date,
): ProductChannelListing['availability'] {
  if (listing.is_visible_cached) {
    const at = listing.available_for_purchase_at;
    return at === null || at > now ? 'coming_soon' : 'available';
  }
  if (listing.is_published && listing.published_at !== null && listing.published_at > now) {
    return 'scheduled';
  }
  if (listing.is_published && listing.unpublish_at !== null && listing.unpublish_at <= now) {
    return 'expired';
  }
  return 'hidden';
}

export function presentProductListing(
  row: ProductListingRow,
  now: Date,
  decimals: number,
): ProductChannelListing {
  return {
    id: encodePublicId('pcl', row.id),
    channel: encodePublicId('chn', row.channel_id),
    is_published: row.is_published,
    published_at: isoOrNull(row.published_at),
    unpublish_at: isoOrNull(row.unpublish_at),
    visible_in_listings: row.visible_in_listings,
    available_for_purchase_at: isoOrNull(row.available_for_purchase_at),
    is_visible: row.is_visible_cached,
    availability: availabilityOf(row, now),
    currency: row.currency,
    price_min: money(row.price_min_amount, decimals),
    price_max: money(row.price_max_amount, decimals),
    discounted_price_min: money(row.discounted_price_min_amount, decimals),
    discounted_price_max: money(row.discounted_price_max_amount, decimals),
    is_on_sale: row.is_on_sale_cached,
    price_caches_updated_at: isoOrNull(row.price_caches_updated_at),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/** §8.1 `is_purchasable`, with the reasons in lower case. */
export function purchasability(
  variant: Pick<VariantRow, 'deleted_at' | 'is_open_amount'>,
  productListing: ProductListingRow | undefined,
  listing: VariantListingRow | undefined,
  now: Date,
): { purchasable: boolean; reason: VariantChannelListing['unpurchasable_reason'] } {
  const no = (reason: NonNullable<VariantChannelListing['unpurchasable_reason']>) => ({
    purchasable: false,
    reason,
  });
  if (!productListing?.is_visible_cached) return no('product_not_visible');
  const at = productListing.available_for_purchase_at;
  if (at === null || at > now) return no('not_yet_available');
  if (variant.deleted_at !== null) return no('variant_deleted');
  if (!listing) return no('variant_not_in_channel');
  if (listing.price_amount === null) return no('no_price');
  if (!listing.is_available_for_purchase) return no('disabled');
  if (
    variant.is_open_amount &&
    (listing.open_amount_min === null || listing.open_amount_max === null)
  ) {
    return no('custom_amount_bounds_missing');
  }
  return { purchasable: true, reason: null };
}

export function presentVariantListing(
  row: VariantListingRow,
  context: {
    variant: Pick<VariantRow, 'deleted_at' | 'is_open_amount'>;
    productListing: ProductListingRow | undefined;
    now: Date;
    decimals: number;
    viewer: Viewer;
  },
): VariantChannelListing {
  const { decimals } = context;
  const { purchasable, reason } = purchasability(
    context.variant,
    context.productListing,
    row,
    context.now,
  );
  const effective = row.discounted_price_amount ?? row.price_amount;
  return {
    id: encodePublicId('vcl', row.id),
    channel: encodePublicId('chn', row.channel_id),
    currency: row.currency,
    price: money(row.price_amount, decimals),
    compare_at: money(row.compare_at_amount, decimals),
    ...(context.viewer.includeCost ? { cost: money(row.cost_amount, decimals) } : {}),
    discounted_price: money(row.discounted_price_amount, decimals),
    effective_price: money(effective, decimals),
    prior_price:
      row.reduction_started_at === null
        ? null
        : money(row.prior_price_override_amount ?? row.prior_price_amount, decimals),
    reduction_started_at: isoOrNull(row.reduction_started_at),
    is_available_for_purchase: row.is_available_for_purchase,
    preorder_quantity_threshold: row.preorder_quantity_threshold,
    open_amount_min: money(row.open_amount_min, decimals),
    open_amount_max: money(row.open_amount_max, decimals),
    purchasable,
    unpurchasable_reason: reason,
    price_updated_at: isoOrNull(row.price_updated_at),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
