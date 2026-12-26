import { LateBoundMarketingOptIn, type MarketingOptIn } from '../automations/marketing-opt-in.js';
import { DatabaseReviewCatalog } from '../products/review-links.js';
import { customerSections } from './privacy/customer-data.js';
import type { PersonalDataSection } from './privacy/personal-data.js';
import {
  NoReviewModerationApps,
  NoReviewPurchases,
  type ReviewCatalog,
  type ReviewModerationApps,
  type ReviewPurchases,
} from './review-ports.js';
import { randomBytes } from 'node:crypto';
import {
  MemoryAbuseStore,
  UnavailableBreachChecker,
  createShopperAuth,
  type AbuseStore,
  type BreachChecker,
  type ShopperAuth,
} from '@commerce/auth';
import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { Redis } from 'ioredis';
import type { EventContext } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { PriceListGroupReferences } from '../price-lists/group-references.js';

// Ports of the customers module (F14). F05 owns channels, countries and locales: the customer
// handlers ask through this port and never join those tables themselves.

/** What the emailed links of F14 need of a channel (F05 §5.2.1 URL templates). */
export type ChannelLinks = {
  id: string;
  slug: string;
  baseUrl: string | null;
  /** The store defaults merged with the channel's own templates. */
  templates: Readonly<Record<string, string>>;
};

export interface CustomerReferences {
  /** The locale is an active locale of the environment (default or translation). */
  isEnvironmentLocale(locale: string): Promise<boolean>;
  /** The channel (raw uuid) exists in the environment. */
  channelExists(channelId: string): Promise<boolean>;
  /** The ISO 3166-1 alpha-2 code is a known country. */
  countryExists(code: string): Promise<boolean>;
  /** The country's calling code (`+387`), the default region of a phone number; null when unknown. */
  phonePrefix(code: string): Promise<string | null>;
  /** A channel by `chn_…` or slug, with what its links are built from; null when unknown. */
  channelLinks(ref: string): Promise<ChannelLinks | null>;
  /** F14 §8.3: the currency of the default channel (else the first one), for lifetime value. */
  reportingCurrency(): Promise<string | null>;
  /** F05 §5.13: 1 `from` = rate `to`, the latest rate in effect at `at`; null when none. */
  exchangeRate(from: string, to: string, at: Date): Promise<string | null>;
}

export class DbCustomerReferences implements CustomerReferences {
  async isEnvironmentLocale(locale: string): Promise<boolean> {
    const rows = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(
        sql`${schema.environmentLocale.locale} = ${locale} and ${schema.environmentLocale.is_active}`,
      )
      .limit(1);
    return rows.length > 0;
  }

  async channelExists(channelId: string): Promise<boolean> {
    const rows = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(sql`${schema.channel.id} = ${channelId}`)
      .limit(1);
    return rows.length > 0;
  }

  async countryExists(code: string): Promise<boolean> {
    const rows = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code}`)
      .limit(1);
    return rows.length > 0;
  }

  async phonePrefix(code: string): Promise<string | null> {
    const [row] = await db
      .select({ prefix: schema.country.phone_prefix })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code}`)
      .limit(1);
    return row?.prefix ?? null;
  }

  async channelLinks(ref: string): Promise<ChannelLinks | null> {
    const id = decodePublicId('chn', ref);
    const [row] = await db
      .select({
        id: schema.channel.id,
        slug: schema.channel.slug,
        baseUrl: schema.channel.storefront_base_url,
        templates: schema.channel.url_templates,
      })
      .from(schema.channel)
      .where(
        id === undefined ? sql`${schema.channel.slug} = ${ref}` : sql`${schema.channel.id} = ${id}`,
      )
      .limit(1);
    if (!row) return null;
    const [store] = await db
      .select({
        storefrontUrl: schema.storeSettings.storefront_url,
        templates: schema.storeSettings.default_url_templates,
      })
      .from(schema.storeSettings)
      .limit(1);
    const defaults = Object.fromEntries(
      Object.entries(store?.templates ?? {}).filter(([, value]) => typeof value === 'string'),
    ) as Record<string, string>;
    return {
      id: row.id,
      slug: row.slug,
      baseUrl: row.baseUrl ?? store?.storefrontUrl ?? null,
      templates: { ...defaults, ...row.templates },
    };
  }

  async reportingCurrency(): Promise<string | null> {
    const [row] = await db
      .select({ currency: schema.channel.currency_code })
      .from(schema.channel)
      .orderBy(
        sql`${schema.channel.is_default} desc, ${schema.channel.sort_order}, ${schema.channel.created_at}`,
      )
      .limit(1);
    return row?.currency ?? null;
  }

  async exchangeRate(from: string, to: string, at: Date): Promise<string | null> {
    const [direct] = await db
      .select({ rate: schema.exchangeRate.rate })
      .from(schema.exchangeRate)
      .where(
        sql`${schema.exchangeRate.base_currency} = ${from} and ${schema.exchangeRate.quote_currency} = ${to} and ${schema.exchangeRate.effective_from} <= ${at}`,
      )
      .orderBy(sql`${schema.exchangeRate.effective_from} desc`)
      .limit(1);
    return direct?.rate ?? null;
  }
}

/** One order as the F14 stats need it (F14 §8.3): F18 `sales_order` fields, amounts as decimals. */
export type CustomerOrderSummary = {
  id: string;
  currency: string;
  /** `total_gross_amount`. */
  total: string;
  /** `total_refunded_amount` (executed refunds). */
  refunded: string;
  placedAt: Date;
};

/**
 * F18 read contract of F14 (F14 §8.3, §8.9): the counted orders of a customer (status not draft,
 * cancelled or expired; origin not reissue) and its completed returns. F18 is not built; until it
 * is, `NoOrderHistory` answers that nobody has orders.
 */
export interface CustomerOrderHistory {
  /** How many orders a claimed guest profile already has (`customer.account_claimed`). */
  ordersOf(customerId: string): Promise<number>;
  summariesOf(customerId: string): Promise<CustomerOrderSummary[]>;
  completedReturnsOf(customerId: string): Promise<number>;
}

export class NoOrderHistory implements CustomerOrderHistory {
  ordersOf(): Promise<number> {
    return Promise.resolve(0);
  }

  summariesOf(): Promise<CustomerOrderSummary[]> {
    return Promise.resolve([]);
  }

  completedReturnsOf(): Promise<number> {
    return Promise.resolve(0);
  }
}

/**
 * F12/F13 reference lookups of a customer group (BR-F14-38): how many price lists use it, and
 * removing those uses on a forced delete. F13 promotions and F16 payment methods hold group ids in
 * arrays without a foreign key; their lookups join when those modules expose one.
 */
export interface CustomerGroupReferences {
  countOf(groupId: string): Promise<number>;
  detach(context: EventContext, groupId: string): Promise<number>;
}

/**
 * F20.11 `referral_code` of `customer.register` (BR-F20-61). F20 implements it; `LoyaltyModule`
 * provides it under `SIGNUP_REFERRALS`. Neither call ever fails the registration.
 */
export interface SignupReferrals {
  /** Whether the code can be used now (an active program and code). */
  usable(code: string): Promise<boolean>;
  /** Creates the referral of a customer whose account is usable; false when it was refused. */
  apply(
    context: OperationContext,
    input: { customerId: string; code: string; channelId: string },
  ): Promise<boolean>;
}

export const SIGNUP_REFERRALS = Symbol.for('commerce.customers.signup_referrals');

/** Bound by the module to F20's service; without a loyalty module no code is ever used. */
export class LateBoundSignupReferrals implements SignupReferrals {
  #target: SignupReferrals | undefined;
  bind(target: SignupReferrals): void {
    this.#target ??= target;
  }
  usable(code: string): Promise<boolean> {
    return this.#target?.usable(code) ?? Promise.resolve(false);
  }
  apply(...args: Parameters<SignupReferrals['apply']>): Promise<boolean> {
    return this.#target?.apply(...args) ?? Promise.resolve(false);
  }
}

export type CustomerDependencies = {
  audit: AuditWriter;
  references: CustomerReferences;
  /** The shopper Better Auth instance (06 AU-01): one per process, on the F14 auth tables. */
  shopperAuth: ShopperAuth;
  /** Counters behind the storefront auth rate limits (F14 §14). Redis in production. */
  abuse: AbuseStore;
  /** The breached-password corpus (BR-F14-17); unknown answers fail open. */
  breach: BreachChecker;
  orders: CustomerOrderHistory;
  groupReferences: CustomerGroupReferences;
  /** F14.12: products of reviews and F07's rating cache. */
  reviewCatalog: ReviewCatalog;
  /** F14.12: verified purchases (F18, §8.12). */
  reviewPurchases: ReviewPurchases;
  /** F14.13: apps answering `review.moderate` (F04.11). */
  reviewModeration: ReviewModerationApps;
  /** F19 `consent.capture` for the marketing box of registration (03 C-28). */
  marketingOptIn: MarketingOptIn;
  /** F20.11: a friend's referral code given at registration. */
  signupReferrals: SignupReferrals;
  /** F14.10: the personal data of every module, in the order an erasure runs; F14's own last. */
  personalData: readonly PersonalDataSection[];
  now: () => Date;
};

export type CustomersModuleOptions = Partial<CustomerDependencies> & {
  /** BullMQ connection of the scheduled jobs this module processes (`customers.rfm`, `customers.groups`). */
  jobsConnection?: Redis;
};

export function resolveCustomerDependencies(
  options: Partial<CustomerDependencies> = {},
): CustomerDependencies {
  const reviewCatalog = options.reviewCatalog ?? new DatabaseReviewCatalog();
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbCustomerReferences(),
    // The instance signs nothing a shopper keeps (sessions are opaque bearer tokens), so a
    // per-process secret is enough when none is configured.
    shopperAuth:
      options.shopperAuth ??
      createShopperAuth({
        secret: randomBytes(32).toString('hex'),
        baseUrl: 'http://localhost',
      }),
    abuse: options.abuse ?? new MemoryAbuseStore(),
    breach: options.breach ?? new UnavailableBreachChecker(),
    orders: options.orders ?? new NoOrderHistory(),
    groupReferences: options.groupReferences ?? new PriceListGroupReferences(),
    reviewCatalog,
    reviewPurchases: options.reviewPurchases ?? new NoReviewPurchases(),
    reviewModeration: options.reviewModeration ?? new NoReviewModerationApps(),
    marketingOptIn: options.marketingOptIn ?? new LateBoundMarketingOptIn(),
    signupReferrals: options.signupReferrals ?? new LateBoundSignupReferrals(),
    personalData: [...(options.personalData ?? []), ...customerSections(reviewCatalog)],
    now: options.now ?? (() => new Date()),
  };
}
