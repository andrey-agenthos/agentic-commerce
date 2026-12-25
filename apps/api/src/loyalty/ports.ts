import type { Redis } from 'ioredis';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseLoyaltyChannels } from '../channels/loyalty-links.js';
import { DatabaseLoyaltyCustomers } from '../customers/loyalty-links.js';
import { DbCatalogueFacts, type CatalogueFactsSource } from '../discounts/facts.js';

// Ports of the loyalty module (F20). F14 owns customers and F05 channels: F20 reads them through
// these, never from their tables.

export type LoyaltyCustomer = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  is_guest_profile: boolean;
  status: string;
};

export interface LoyaltyCustomers {
  /** The customers among `ids` (raw uuids) of the environment. */
  find(environmentId: string, ids: readonly string[]): Promise<Map<string, LoyaltyCustomer>>;
  /**
   * A page of registered (not guest) active customers after `after` (raw id), ordered by id,
   * for the activation backfill (§8.1).
   */
  registeredAfter(environmentId: string, after: string | null, limit: number): Promise<string[]>;
  /**
   * Raw ids of up to `limit` customers whose email, first or last name contains `text` (case
   * insensitive), for the members search (§12.3).
   */
  search(environmentId: string, text: string, limit: number): Promise<string[]>;
  /**
   * F20.4 birthday points: raw customer id → birth date (`YYYY-MM-DD`) of the active, registered
   * customers among `ids` whose birthday (month and day) is one of `monthDays` (`MM-DD`).
   */
  birthdays(
    environmentId: string,
    ids: readonly string[],
    monthDays: readonly string[],
  ): Promise<Map<string, string>>;
  /**
   * F20.4 account anniversaries: a page (after the raw id `after`) of the active, registered
   * customers whose account was created on one of `monthDays` (`MM-DD`, in `timezone`), with that
   * day (`YYYY-MM-DD`).
   */
  anniversaries(
    environmentId: string,
    monthDays: readonly string[],
    timezone: string,
    after: string | null,
    limit: number,
  ): Promise<{ customer_id: string; created_on: string }[]>;
}

export interface LoyaltyChannels {
  /** raw id → currency code of the channels among `ids` that exist in the environment. */
  currencies(environmentId: string, ids: readonly string[]): Promise<Map<string, string>>;
  /** The raw id of a channel by public id or slug. */
  resolve(environmentId: string, ref: string): Promise<string | undefined>;
  /** The storefront URL of a channel (its own base URL, else the store's), for share links. */
  storefrontUrl(channelId: string): Promise<string | null>;
  /** The store's IANA time zone (F05 store settings), for the days of birthday points. */
  timezone(environmentId: string): Promise<string>;
}

export type LoyaltyDependencies = {
  audit: AuditWriter;
  customers: LoyaltyCustomers;
  channels: LoyaltyChannels;
  /** F13 catalogue facts of variants (category tree, brand, collections, tags) for rule selectors. */
  catalogue: CatalogueFactsSource;
  jobsConnection?: Redis;
};

export type LoyaltyModuleOptions = Partial<LoyaltyDependencies> & {
  /** Redis of the scheduled jobs (§8.6); without it the points job does not run. */
  jobsConnection?: Redis;
};

export function resolveLoyaltyDependencies(
  options: LoyaltyModuleOptions = {},
): LoyaltyDependencies {
  return {
    ...(options.jobsConnection && { jobsConnection: options.jobsConnection }),
    audit: options.audit ?? new DatabaseAuditWriter(),
    customers: options.customers ?? new DatabaseLoyaltyCustomers(),
    channels: options.channels ?? new DatabaseLoyaltyChannels(),
    catalogue: options.catalogue ?? new DbCatalogueFacts(),
  };
}
