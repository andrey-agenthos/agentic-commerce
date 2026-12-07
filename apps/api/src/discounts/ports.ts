import { db, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';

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

export type DiscountDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  references: DiscountReferences;
};

export type DiscountsModuleOptions = Partial<DiscountDependencies>;

export function resolveDiscountDependencies(
  options: DiscountsModuleOptions = {},
): DiscountDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    references: options.references ?? new DbDiscountReferences(),
  };
}
