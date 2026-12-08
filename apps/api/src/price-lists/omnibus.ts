// F12 §8.11 (slice F12.9): the Omnibus hook of consumer-facing price lists. A list with
// `is_consumer_facing = true` records the effective price of each variant it prices, per channel
// it applies in, when it goes live, when its entries change, and records "no price" when it stops
// applying, so F07 can show the lowest price of the previous 30 days per audience
// (`AudiencePriceHistory`). B2B lists record nothing.
import { db, schema, sql } from '@commerce/db';
import {
  effectiveState,
  formatDecimal,
  listPrice,
  parseDecimal,
  type VariantEntries,
} from './engine.js';
import type { AudiencePrice, CatalogListing, PriceListDependencies } from './ports.js';
import { toListRow } from './resolver.js';
import type { PriceListRow } from './support.js';

const EMPTY: VariantEntries = { variant: [], product: [] };

export function omnibusHook(deps: PriceListDependencies) {
  /** The channels a list applies in: its channel, or every channel of its currency. */
  async function channelsOf(
    list: PriceListRow,
  ): Promise<{ id: string; currency: string; decimals: number }[]> {
    const rows = await db.execute<{ id: string; currency: string; decimals: number | null }>(sql`
      select c.id, c.currency_code as currency, cur.decimals
      from channel c left join currency cur on cur.code = c.currency_code
      where c.currency_code = ${list.currency}
        ${list.channel_id === null ? sql`` : sql`and c.id = ${list.channel_id}::uuid`}`);
    return rows.rows.map((row) => ({ ...row, decimals: row.decimals ?? 2 }));
  }

  /** Variants the list's entries price: variant entries and the variants of product entries. */
  async function entryVariants(
    listId: string,
    productIds: readonly string[] = [],
  ): Promise<string[]> {
    const rows = await db
      .select({
        variant_id: schema.priceListEntry.variant_id,
        product_id: schema.priceListEntry.product_id,
      })
      .from(schema.priceListEntry)
      .where(sql`${schema.priceListEntry.price_list_id} = ${listId}`);
    const variants = new Set(rows.flatMap((row) => (row.variant_id ? [row.variant_id] : [])));
    const products = [
      ...new Set([
        ...rows.flatMap((row) => (row.product_id ? [row.product_id] : [])),
        ...productIds,
      ]),
    ];
    for (const ids of (await deps.catalog.variantsOfProducts(products)).values()) {
      for (const id of ids) variants.add(id);
    }
    return [...variants];
  }

  /**
   * Records the list's unit price (quantity 1) of `variantIds` (default: every variant its entries
   * price) in each channel it applies in, or null for all of them when `ended`.
   */
  async function record(
    list: PriceListRow,
    options: { ended: boolean; variantIds?: readonly string[]; productIds?: readonly string[] },
  ): Promise<void> {
    if (!list.is_consumer_facing) return;
    const extra = options.productIds?.length
      ? [...(await deps.catalog.variantsOfProducts(options.productIds)).values()].flat()
      : [];
    const variantIds = options.variantIds
      ? [...new Set([...options.variantIds, ...extra])]
      : await entryVariants(list.id, options.productIds);
    if (variantIds.length === 0) return;
    const row = toListRow(list);
    const catalog = await deps.catalog.variants(variantIds);
    const entries = await db
      .select()
      .from(schema.priceListEntry)
      .where(sql`${schema.priceListEntry.price_list_id} = ${list.id}`);
    const rows: AudiencePrice[] = [];
    for (const channel of await channelsOf(list)) {
      const listings = options.ended
        ? new Map<string, CatalogListing>()
        : await deps.catalog.listings(channel.id, variantIds);
      for (const variantId of variantIds) {
        const variant = catalog.get(variantId);
        if (!variant || variant.is_gift_card) continue;
        let amount: string | null = null;
        const listing = listings.get(variantId);
        if (!options.ended && listing?.price) {
          const own: VariantEntries = {
            variant: entries.filter((entry) => entry.variant_id === variantId),
            product: entries.filter((entry) => entry.product_id === variant.product_id),
          };
          const price = listPrice(
            row,
            {
              variant_id: variantId,
              product_id: variant.product_id,
              is_gift_card: false,
              product_type_id: variant.product_type_id,
              brand_id: variant.brand_id,
            },
            own.variant.length + own.product.length > 0 ? own : EMPTY,
            { price: listing.price, compare_at: listing.compare_at, cost: null },
            1,
            channel.decimals,
          );
          if (price) {
            const base = parseDecimal(listing.price);
            const units = row.cap_at_base_price && price.amount > base ? base : price.amount;
            amount = formatDecimal(units, channel.decimals);
          }
        }
        rows.push({
          variant_id: variantId,
          channel_id: channel.id,
          currency: channel.currency,
          amount,
          source: 'price_list',
          source_ref: list.id,
          audience: list.id,
        });
      }
    }
    if (rows.length > 0) await deps.audienceHistory.recordEffective(rows);
  }

  return {
    record,
    /** After a status or validity change: records the boundary when the list went or stopped being live. */
    async boundary(before: PriceListRow, after: PriceListRow, at: Date): Promise<void> {
      const was = effectiveState(before, at) === 'live';
      const is = effectiveState(after, at) === 'live';
      if (was === is) return;
      await record(after, { ended: !is });
    },
    /** After entry writes of a live list. */
    async entriesChanged(
      list: PriceListRow,
      change: { variantIds: readonly string[]; productIds: readonly string[] },
      at: Date,
    ): Promise<void> {
      if (effectiveState(list, at) !== 'live') return;
      await record(list, {
        ended: false,
        variantIds: change.variantIds,
        productIds: change.productIds,
      });
    },
  };
}
export type OmnibusHook = ReturnType<typeof omnibusHook>;
