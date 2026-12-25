import { MemoryAbuseStore, type AbuseStore } from '@commerce/auth';
import { db, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';
import { CustomerGroupPricingContext } from '../customers/groups.js';
import type { EventContext } from '../attributes/support.js';
import type { DiscountedPriceResult, DiscountedPriceRow } from '../products/price-ledger.js';
import { productPricing } from '../products/pricing.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import { EngineStockAvailability } from '../inventory/storefront-availability.js';
import { DbCheckoutSnapshots } from '../checkout/discount-snapshot.js';
import { loyaltyTierOfCustomer } from '../loyalty/discount-links.js';
import { DbGiftCatalog, type GiftCatalog } from './engine/config.js';
import { DbCatalogueFacts, type CatalogueFactsSource } from './facts.js';
import { DerivedGiftCardKeys, type GiftCardKeys } from './gift-card-codes.js';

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

/**
 * The customer facts eligibility reads (§8.6) when the caller does not give them: F14 groups
 * (`customer.resolve_pricing_context`), F19 segments, F20 loyalty tier, F18 prior orders.
 */
export interface DiscountCustomers {
  groupsOf(customerId: string): Promise<string[]>;
  /** F19 segment membership; none until F19 exists. */
  segmentsOf(customerId: string): Promise<string[]>;
  /** F20 loyalty tier of the customer's active membership (raw id). */
  loyaltyTierOf(customerId: string): Promise<string | null>;
  /** F18 placed orders of the customer or email (BR-F13-21 first order); 0 until F18 exists. */
  priorOrders(customerId: string | null, email: string | null): Promise<number>;
}

export class DefaultDiscountCustomers implements DiscountCustomers {
  private readonly groups = new CustomerGroupPricingContext();

  groupsOf(customerId: string): Promise<string[]> {
    return this.groups.groupsOf(customerId);
  }

  segmentsOf(): Promise<string[]> {
    return Promise.resolve([]);
  }

  loyaltyTierOf(customerId: string): Promise<string | null> {
    return loyaltyTierOfCustomer(customerId);
  }

  priorOrders(): Promise<number> {
    return Promise.resolve(0);
  }
}

/**
 * F13 §8.9 import source: the text of an uploaded asset (F09/F23). Not wired yet: the default
 * returns null and an import by `asset_id` fails with `asset_unavailable`; inline `csv` works.
 */
export interface CodeImportFiles {
  read(assetId: string): Promise<string | null>;
}

export class UnavailableCodeImportFiles implements CodeImportFiles {
  read(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

/** A checkout as the simulator reads it (F15 data, read-only; raw ids). */
export type CheckoutSnapshot = {
  id: string;
  status: string;
  channelId: string;
  locale: string | null;
  /** Groups, segments and prior orders are resolved by the engine context (`engineContextOf`). */
  customer: { id: string | null; email: string | null };
  lines: {
    lineId: string;
    variantId: string;
    quantity: number;
    baseUnitAmount: string;
    priceSource: 'listing' | 'override';
    compareAtUnitAmount: string | null;
    isGift: boolean;
  }[];
  promoCodes: string[];
  declinedGiftRuleIds: string[];
  selectedGiftVariants: Record<string, string>;
  shipping: {
    country: string;
    countryArea: string | null;
    methodId: string | null;
    price: string | null;
  } | null;
  metadata: Record<string, unknown>;
};

/** `discount.simulate_checkout` (F13.11): checkouts belong to F15; its adapter reads them. */
export interface CheckoutSnapshots {
  snapshot(checkoutId: string): Promise<CheckoutSnapshot | null>;
}

/**
 * F13.13 delivery of a gift card code by email. The code never travels in an event: F19 sends it
 * in-process as the transactional notification `gift_card.delivery` (adapter
 * `F19GiftCardMailer`, `gift-card-mailer.ts`).
 */
export type GiftCardMail = {
  /** Raw card id; with `attempt` it makes the send idempotent. */
  giftCardId: string;
  /** The send number (`send_count` after it): a retry of the same send queues nothing new. */
  attempt: number;
  email: string;
  customerId: string | null;
  /** Raw sales channel uuid (notification overrides, storefront link) and its locale. */
  channelId: string | null;
  locale: string | null;
  /** The `gift_card` render object of the template (§8.16 fixture `sample_gift_card`). */
  giftCard: {
    code: string;
    last4: string;
    balance: string;
    initial_balance: string;
    currency: string;
    expires_on: string | null;
    recipient_name: string | null;
    sender_name: string | null;
    message: string | null;
    redeem_url: string | null;
  };
};

export type GiftCardMailOutcome =
  | { status: 'queued'; messageId: string }
  /** F19 has the notification off or no template: the card waits for a later run. */
  | { status: 'not_configured' }
  /** The address can never be reached. */
  | { status: 'failed'; error: string }
  /** Try again later. */
  | { status: 'retry'; error: string };

export interface GiftCardMailer {
  send(
    environmentId: string,
    actor: EventContext,
    mail: GiftCardMail,
  ): Promise<GiftCardMailOutcome>;
}

/** Without F19 wired in, deliveries wait (`pending`) until a mailer is configured. */
export class NoGiftCardMailer implements GiftCardMailer {
  send(): Promise<GiftCardMailOutcome> {
    return Promise.resolve({ status: 'not_configured' });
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
  /** Customer facts for eligibility (F14, F19, F20, F18). */
  customers: DiscountCustomers;
  /** Uploaded CSV files of code imports (F09/F23 stub). */
  importFiles: CodeImportFiles;
  /** Code attempt counters (§8.8.1 VOUCHER_RATE_LIMITED); Redis in the API, memory in tests. */
  abuse: AbuseStore;
  /** Gift card code pepper and encryption key per environment (F13.12; F04 KMS stand-in). */
  giftCardKeys: GiftCardKeys;
  /** Shortest answer of the storefront balance check, against timing oracles (§8.11.2). */
  balanceCheckFloorMs: number;
  /** F15 checkouts for the simulator (F13.11). */
  checkouts: CheckoutSnapshots;
  /** Gift card code emails through F19 (F13.13). */
  giftCardMailer: GiftCardMailer;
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
    customers: options.customers ?? new DefaultDiscountCustomers(),
    importFiles: options.importFiles ?? new UnavailableCodeImportFiles(),
    abuse: options.abuse ?? new MemoryAbuseStore(),
    giftCardKeys: options.giftCardKeys ?? new DerivedGiftCardKeys(),
    balanceCheckFloorMs: options.balanceCheckFloorMs ?? 150,
    checkouts: options.checkouts ?? new DbCheckoutSnapshots(),
    giftCardMailer: options.giftCardMailer ?? new NoGiftCardMailer(),
    now: options.now ?? (() => new Date()),
  };
}
