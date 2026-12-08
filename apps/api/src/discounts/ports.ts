import { db, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';
import type { EventContext } from '../attributes/support.js';
import type { DiscountedPriceResult, DiscountedPriceRow } from '../products/price-ledger.js';
import { productPricing } from '../products/pricing.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { EngineStockAvailability } from '../inventory/storefront-availability.js';
import { DbGiftCatalog, type GiftCatalog } from './engine/config.js';
import { DbCatalogueFacts, type CatalogueFactsSource } from './facts.js';

// Ports of the discounts module (F13). Modules that do not exist yet plug in through them.

export type ChannelRef = { id: string; currency: string };

export interface DiscountReferences {
  /** The channels (raw uuids) that exist, with their currency (F05). */
  channels(ids: readonly string[]): Promise<ChannelRef[]>;
  /**
   * The raw uuids of `ids` that do not exist, for a public-id prefix whose module is built
   * (`prd`, `var`, `cat`, `col`, `brd`, `tag`, `pty`, `chn`). Prefixes of modules that are not built
   * yet (`cgr` F14.4, `seg` F19, `ltr` F20, `shm` F17) are never reported missing.
   */
  missing(prefix: string, ids: readonly string[]): Promise<string[]>;
  /** Whether a promotion has been used in an order (F18 `order_discount` rows) — none exist until F18. */
  hasOrderDiscounts(promotionId: string): Promise<boolean>;
}

const TABLES: Record<string, { table: string; live?: string }> = {
  prd: { table: 'product', live: 'deleted_at is null' },
  var: { table: 'product_variant', live: 'deleted_at is null' },
  cat: { table: 'category' },
  col: { table: 'collection' },
  brd: { table: 'brand' },
  tag: { table: 'tag' },
  pty: { table: 'product_type' },
  chn: { table: 'channel' },
};

export class DbDiscountReferences implements DiscountReferences {
  async channels(ids: readonly string[]): Promise<ChannelRef[]> {
    if (ids.length === 0) return [];
    const rows = await db.execute<{ id: string; currency: string }>(
      sql`select id, currency_code as currency from channel where id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
    return rows.rows;
  }

  async missing(prefix: string, ids: readonly string[]): Promise<string[]> {
    const entry = TABLES[prefix];
    if (!entry || ids.length === 0) return [];
    const rows = await db.execute<{ id: string }>(
      sql`select id from ${sql.raw(entry.table)} where id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) ${entry.live ? sql`and ${sql.raw(entry.live)}` : sql``}`,
    );
    const found = new Set(rows.rows.map((row) => row.id));
    return ids.filter((id) => !found.has(id));
  }

  hasOrderDiscounts(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** F07 `variant_channel_listing.set_discounted_prices` (BR-F07-36): the only writer of the price cache. */
export interface DiscountedPriceWriter {
  setDiscountedPrices(
    context: EventContext,
    rows: readonly DiscountedPriceRow[],
  ): Promise<DiscountedPriceResult[]>;
}

/** A product as an offer shows it (F07 data, read-only; F11 ranks them once it exists). */
export type ProductPreview = {
  product_id: string;
  name: string;
  currency: string;
  price: string | null;
  discounted_price: string | null;
};

export interface OfferProducts {
  /** The products of `ids` visible in the channel, by id. */
  previews(
    ids: readonly string[],
    channelId: string,
    locale: string | null,
  ): Promise<Map<string, ProductPreview>>;
}

export class DbOfferProducts implements OfferProducts {
  async previews(
    ids: readonly string[],
    channelId: string,
    locale: string | null,
  ): Promise<Map<string, ProductPreview>> {
    if (ids.length === 0) return new Map();
    const rows = await db.execute<ProductPreview>(sql`
      select p.id as product_id, coalesce(t.name, p.name) as name, c.currency,
             c.price_min_amount::text as price, c.discounted_price_min_amount::text as discounted_price
      from product p
      join product_channel_listing c on c.product_id = p.id and c.channel_id = ${channelId}::uuid
      left join product_translation t on t.product_id = p.id and t.status = 'published'
        and lower(t.locale) = ${(locale ?? '').toLowerCase()}
      where p.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and p.deleted_at is null and p.status = 'active' and c.is_visible_cached`);
    return new Map(rows.rows.map((row) => [row.product_id, row]));
  }
}

export type DiscountDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  references: DiscountReferences;
  /** Catalogue facts of variants (F07/F08 data, read-only). */
  facts: CatalogueFactsSource;
  pricing: DiscountedPriceWriter;
  offerProducts: OfferProducts;
  /** Gift reward candidates: listing and F10 availability (F13.7). */
  gifts: GiftCatalog;
  /** The clock, replaceable in tests. */
  now: () => Date;
};

export type DiscountsModuleOptions = Partial<DiscountDependencies>;

export function resolveDiscountDependencies(
  options: DiscountsModuleOptions = {},
): DiscountDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    references: options.references ?? new DbDiscountReferences(),
    facts: options.facts ?? new DbCatalogueFacts(),
    pricing: options.pricing ?? productPricing(),
    offerProducts: options.offerProducts ?? new DbOfferProducts(),
    gifts:
      options.gifts ??
      new DbGiftCatalog(new EngineStockAvailability(resolveInventoryDependencies())),
    now: options.now ?? (() => new Date()),
  };
}
