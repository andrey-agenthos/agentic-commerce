import { db, sql, type SQL } from '@commerce/db';
import type { CheckoutCatalog, CheckoutVariant, UnpurchasableReason } from '../checkout/ports.js';
import { earlyAccessOf, type EarlyAccess } from '../loyalty/early-access.js';

// F07's internal read model for F15 checkout (F15 §2.1: `product_variant`,
// `variant_channel_listing`, `product_channel_listing`, quantity limits). F15 reads the catalog only
// through this port; it runs in the caller's scope and transaction.

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

type Row = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  variant_name: string | null;
  product_name: string;
  kind: CheckoutVariant['productKind'];
  variant_shipping: boolean | null;
  type_shipping: boolean;
  weight_grams: string | null;
  tax_class_id: string | null;
  min_quantity: number;
  max_quantity: number | null;
  quantity_increment: number;
  is_open_amount: boolean;
  variant_deleted: boolean;
  product_status: string;
  product_deleted: boolean;
  thumbnail_asset_id: string | null;
  pcl_id: string | null;
  is_visible: boolean | null;
  unpublish_at: Date | string | null;
  available_for_purchase_at: Date | string | null;
  vcl_id: string | null;
  price_amount: string | null;
  compare_at_amount: string | null;
  open_amount_min: string | null;
  open_amount_max: string | null;
  is_available_for_purchase: boolean | null;
  listing_updated_at: Date | string | null;
};

const toDate = (value: Date | string | null): Date | null =>
  value === null ? null : value instanceof Date ? value : new Date(value);

/** BR-F15-04: why the variant cannot be bought now, or null when it can. */
function reasonOf(row: Row, now: Date, early: EarlyAccess | undefined): UnpurchasableReason | null {
  if (row.variant_deleted || row.product_deleted) return 'deleted';
  if (row.product_status !== 'active') return 'product_inactive';
  if (row.pcl_id === null || row.vcl_id === null) return 'not_listed';
  const unpublish = toDate(row.unpublish_at);
  if (row.is_visible !== true || (unpublish !== null && unpublish <= now)) return 'not_published';
  const available = toDate(row.available_for_purchase_at);
  if (available === null || (available > now && early?.allowed !== true)) {
    return early && early.opensAt <= now ? 'early_access' : 'not_yet_available';
  }
  if (row.price_amount === null) return 'no_price';
  if (row.is_available_for_purchase !== true) return 'not_available_for_purchase';
  // Gift cards are bought like any variant (F13.13; F15 checks the line with F13
  // `validate_gift_card_line`); an open amount needs its bounds in the channel (BR-F07-55), the
  // shopper's amount is the line's price. Bundles are exploded by F15 with F11's composition.
  if (row.is_open_amount && (row.open_amount_min === null || row.open_amount_max === null)) {
    return 'custom_amount_bounds_missing';
  }
  return null;
}

export class DbCheckoutCatalog implements CheckoutCatalog {
  async variants(
    channelId: string,
    variantIds: readonly string[],
    now: Date,
    customerId: string | null,
  ): Promise<Map<string, CheckoutVariant>> {
    if (variantIds.length === 0) return new Map();
    const result = await db.execute<Row>(sql`
      select v.id as variant_id, v.product_id, v.sku::text as sku, v.name as variant_name,
             p.name as product_name, t.kind, v.is_shipping_required as variant_shipping,
             t.is_shipping_required as type_shipping,
             coalesce(v.weight_grams, p.weight_grams, t.default_weight_grams)::text as weight_grams,
             coalesce(p.tax_class_id, t.tax_class_id) as tax_class_id,
             v.min_quantity_per_order as min_quantity, v.max_quantity_per_order as max_quantity,
             v.quantity_increment, v.is_open_amount,
             v.deleted_at is not null as variant_deleted, p.status as product_status,
             p.deleted_at is not null as product_deleted,
             (select m.asset_id from product_media m where m.product_id = p.id
               order by (m.role = 'thumbnail') desc, m.sort_order limit 1) as thumbnail_asset_id,
             c.id as pcl_id, c.is_visible_cached as is_visible, c.unpublish_at,
             c.available_for_purchase_at,
             l.id as vcl_id, l.price_amount::text as price_amount,
             l.compare_at_amount::text as compare_at_amount, l.is_available_for_purchase,
             l.open_amount_min::text as open_amount_min, l.open_amount_max::text as open_amount_max,
             l.updated_at as listing_updated_at
      from product_variant v
      join product p on p.id = v.product_id
      join product_type t on t.id = p.product_type_id
      left join product_channel_listing c on c.product_id = p.id and c.channel_id = ${channelId}::uuid
      left join variant_channel_listing l on l.variant_id = v.id and l.channel_id = ${channelId}::uuid
      where v.id in (${uuids(variantIds)})`);
    const upcoming = new Map<string, Date>();
    for (const row of result.rows) {
      const available = toDate(row.available_for_purchase_at);
      if (available !== null && available > now) upcoming.set(row.product_id, available);
    }
    const access = await earlyAccessOf(customerId, channelId, upcoming, now);
    const out = new Map<string, CheckoutVariant>();
    for (const row of result.rows) {
      const early = access.get(row.product_id);
      const reason = reasonOf(row, now, early);
      out.set(row.variant_id, {
        variantId: row.variant_id,
        productId: row.product_id,
        sku: row.sku,
        variantName: row.variant_name,
        productName: row.product_name,
        productKind: row.kind,
        isShippingRequired: row.variant_shipping ?? row.type_shipping,
        weightGrams: row.weight_grams,
        taxClassId: row.tax_class_id,
        minQuantity: row.min_quantity,
        maxQuantity: row.max_quantity,
        quantityIncrement: row.quantity_increment,
        thumbnailAssetId: row.thumbnail_asset_id,
        price: row.price_amount,
        compareAt: row.compare_at_amount,
        isOpenAmount: row.is_open_amount,
        openAmountMin: row.is_open_amount ? row.open_amount_min : null,
        openAmountMax: row.is_open_amount ? row.open_amount_max : null,
        listingUpdatedAt: toDate(row.listing_updated_at)?.toISOString() ?? null,
        purchasable: reason === null,
        reason,
        earlyAccess: early
          ? { tierName: early.tier.name, opensAt: early.opensAt.toISOString() }
          : null,
      });
    }
    return out;
  }
}
