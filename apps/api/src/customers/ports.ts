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
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';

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
  /** A channel by `chn_…` or slug, with what its links are built from; null when unknown. */
  channelLinks(ref: string): Promise<ChannelLinks | null>;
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
}

/**
 * F18 read contract for a guest-profile claim (F14 §8.9): how many orders the claimed profile
 * already has. F18 is not built; until F14.6 wires its stub, nothing is linked.
 */
export interface CustomerOrderHistory {
  ordersOf(customerId: string): Promise<number>;
}

export class NoOrderHistory implements CustomerOrderHistory {
  ordersOf(): Promise<number> {
    return Promise.resolve(0);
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
  now: () => Date;
};

export type CustomersModuleOptions = Partial<CustomerDependencies>;

export function resolveCustomerDependencies(
  options: CustomersModuleOptions = {},
): CustomerDependencies {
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
    now: options.now ?? (() => new Date()),
  };
}
