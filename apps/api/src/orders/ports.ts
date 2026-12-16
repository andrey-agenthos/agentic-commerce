import { db, schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { KeyChannelAccess, type ChannelAccess } from '../products/ports.js';

// Ports of the orders module (F18). What orders need of F05 (store numbering settings), F04
// (channel restriction of the caller) and the audit trail; later slices add payments (F16),
// allocations (F10) and discounts (F13).

/** F05 §5.1.2: the number formats, time zone and non-production prefix of the store. */
export type StoreNumbering = {
  formats: schema.NumberFormats;
  timeZone: string;
  nonProductionPrefix: string | null;
};

/**
 * F05 store settings as the number allocator reads them (one row per environment). The default
 * reads `store_settings` of the current environment, like the other modules' read ports.
 */
export interface StoreNumberingSource {
  numbering(): Promise<StoreNumbering>;
}

export class StoreSettingsNumbering implements StoreNumberingSource {
  async numbering(): Promise<StoreNumbering> {
    const [row] = await db
      .select({
        formats: schema.storeSettings.number_formats,
        timeZone: schema.storeSettings.timezone,
        prefix: schema.storeSettings.non_production_number_prefix,
      })
      .from(schema.storeSettings)
      .limit(1);
    return {
      formats: row?.formats ?? schema.DEFAULT_NUMBER_FORMATS,
      timeZone: row?.timeZone ?? 'UTC',
      nonProductionPrefix: row?.prefix ?? null,
    };
  }
}

export type OrderDependencies = {
  audit: AuditWriter;
  /** The channels the caller may see (API key `channel_ids`). */
  channels: ChannelAccess;
  numbering: StoreNumberingSource;
  now: () => Date;
};

export type OrdersModuleOptions = Partial<OrderDependencies>;

export function resolveOrderDependencies(options: OrdersModuleOptions = {}): OrderDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    channels: options.channels ?? new KeyChannelAccess(),
    numbering: options.numbering ?? new StoreSettingsNumbering(),
    now: options.now ?? (() => new Date()),
  };
}
