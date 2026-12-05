import type { Readiness } from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';

type ChannelRow = typeof schema.channel.$inferSelect;
export type ReadinessCheck = Readiness['checks'][number];

/** F03 entitlement `channels.max` (BR-F05-15). `null` = no limit. */
export interface ChannelLimits {
  maxChannels(): Promise<number | null>;
}
export class UnlimitedChannels implements ChannelLimits {
  maxChannels(): Promise<null> {
    return Promise.resolve(null);
  }
}

/** What the commercial modules hold against a channel (F18 orders, F15 checkouts, F16 payments, F12 price lists). */
export type ChannelUsageCounts = {
  orders: number;
  checkouts: number;
  payment_transactions: number;
  price_lists: number;
};
export interface ChannelUsage {
  counts(channelId: string): Promise<ChannelUsageCounts>;
}
/** Until those modules exist nothing refers to a channel (91 rule 3). */
export class NoChannelUsage implements ChannelUsage {
  counts(): Promise<ChannelUsageCounts> {
    return Promise.resolve({ orders: 0, checkouts: 0, payment_transactions: 0, price_lists: 0 });
  }
}

/**
 * A module's contribution to the activation checks of BR-F05-17 (F10/F12/F15/F16/F18 settings
 * rows, F05.4 registers them). A `blocking` result stops activation.
 */
export interface ChannelReadinessContributor {
  check(channel: ChannelRow): Promise<ReadinessCheck[]>;
}

export type ChannelsDependencies = {
  audit: AuditWriter;
  limits: ChannelLimits;
  usage: ChannelUsage;
  readiness: readonly ChannelReadinessContributor[];
};
