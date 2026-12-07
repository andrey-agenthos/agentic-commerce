import { db, sql } from '@commerce/db';
import type { StockCommitments } from './ports.js';

// F10 §5.6, §5.7, §8.1: what reservations (F10.6) and allocations (F10.7) hold against the stock
// rows, as the availability engine and the row drawer read it. Active = `expires_at > now()`
// (BR-F10-26): expired reservations the sweeper has not removed yet count for nothing.

const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

function sums(rows: { id: string; n: number | string }[]): Map<string, number> {
  return new Map(rows.map((row) => [row.id, Number(row.n)]));
}

export class DbStockCommitments implements StockCommitments {
  async backordered(stockIds: readonly string[]): Promise<Map<string, number>> {
    if (stockIds.length === 0) return new Map();
    const found = await db.execute<{ id: string; n: number }>(sql`
      select stock_id as id, sum(n)::int as n from (
        select stock_id, quantity_backordered as n from stock_allocation
          where stock_id in (${idList(stockIds)}) and quantity_backordered > 0
        union all
        select stock_id, quantity_backordered from stock_reservation
          where stock_id in (${idList(stockIds)}) and quantity_backordered > 0 and expires_at > now()
      ) as held group by stock_id`);
    return sums(found.rows);
  }

  async preorderUsed(
    variantIds: readonly string[],
    channelId: string,
    excludeCheckoutId?: string,
  ): Promise<Map<string, { channel: number; global: number }>> {
    if (variantIds.length === 0) return new Map();
    const exclude = excludeCheckoutId
      ? sql`and checkout_id is distinct from ${excludeCheckoutId}::uuid`
      : sql``;
    const found = await db.execute<{ id: string; channel: number; global: number }>(sql`
      select variant_id as id,
        coalesce(sum(quantity) filter (where channel_id = ${channelId}::uuid), 0)::int as channel,
        coalesce(sum(quantity), 0)::int as global
      from (
        select variant_id, channel_id, quantity from stock_allocation
          where kind = 'preorder' and variant_id in (${idList(variantIds)})
        union all
        select variant_id, channel_id, quantity from stock_reservation
          where kind = 'preorder' and variant_id in (${idList(variantIds)})
            and expires_at > now() ${exclude}
      ) as used group by variant_id`);
    return new Map(found.rows.map((row) => [row.id, { channel: row.channel, global: row.global }]));
  }

  async ownReservations(
    checkoutId: string,
    stockIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (stockIds.length === 0) return new Map();
    const found = await db.execute<{ id: string; n: number }>(sql`
      select stock_id as id, sum(quantity)::int as n from stock_reservation
      where checkout_id = ${checkoutId}::uuid and stock_id in (${idList(stockIds)})
        and expires_at > now()
      group by stock_id`);
    return sums(found.rows);
  }

  async expiredReservations(stockIds: readonly string[]): Promise<Map<string, number>> {
    if (stockIds.length === 0) return new Map();
    const found = await db.execute<{ id: string; n: number }>(sql`
      select stock_id as id, sum(quantity)::int as n from stock_reservation
      where stock_id in (${idList(stockIds)}) and expires_at <= now()
      group by stock_id`);
    return sums(found.rows);
  }

  async rowSummary(stockId: string) {
    const found = await db.execute<{
      a_count: number;
      a_quantity: number;
      a_backordered: number;
      r_count: number;
      r_quantity: number;
    }>(sql`
      select
        (select count(*)::int from stock_allocation where stock_id = ${stockId}::uuid) as a_count,
        (select coalesce(sum(quantity), 0)::int from stock_allocation where stock_id = ${stockId}::uuid) as a_quantity,
        (select coalesce(sum(quantity_backordered), 0)::int from stock_allocation where stock_id = ${stockId}::uuid) as a_backordered,
        (select count(*)::int from stock_reservation where stock_id = ${stockId}::uuid and expires_at > now()) as r_count,
        (select coalesce(sum(quantity), 0)::int from stock_reservation where stock_id = ${stockId}::uuid and expires_at > now()) as r_quantity`);
    const row = found.rows[0];
    return {
      allocations: {
        count: row?.a_count ?? 0,
        quantity: row?.a_quantity ?? 0,
        quantity_backordered: row?.a_backordered ?? 0,
      },
      reservations: { count: row?.r_count ?? 0, quantity: row?.r_quantity ?? 0 },
    };
  }
}

/** Σ backordered of allocations and active reservations of a row, as a SQL expression on `s`. */
export const BACKORDERED_OF_S = sql`(
  coalesce((select sum(a.quantity_backordered) from stock_allocation a where a.stock_id = s.id), 0)
  + coalesce((select sum(r.quantity_backordered) from stock_reservation r
      where r.stock_id = s.id and r.expires_at > now()), 0))::int`;
