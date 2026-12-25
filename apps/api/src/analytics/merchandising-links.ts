import { db, sql } from '@commerce/db';
import type { MerchandisingSales } from '../merchandising/ports.js';
import { DEFAULT_BEST_SELLING_WINDOW_DAYS } from './sales-rank.js';

/** What F11 reads of sales for bestsellers and rule ranking (F22 owns the daily rollup). */
export class F22MerchandisingSales implements MerchandisingSales {
  async recent(
    productIds: readonly string[],
    channelId: string | null,
  ): Promise<Map<string, { units: number; revenue: number }>> {
    if (productIds.length === 0) return new Map();
    const ids = sql.join(
      productIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const result = await db.execute<{ id: string; units: number; revenue: number }>(sql`
      select d.product_id::text as id, sum(d.units_sold)::float8 as units,
             sum(d.net_sales)::float8 as revenue
        from analytics_daily_product d
       where d.product_id in (${ids})
         ${channelId === null ? sql`` : sql`and d.channel_id = ${channelId}::uuid`}
         and d.local_date > (now() at time zone coalesce(
               (select s.timezone from store_settings s where s.environment_id = d.environment_id),
               'UTC'))::date - ${DEFAULT_BEST_SELLING_WINDOW_DAYS}::int
       group by d.product_id
      having sum(d.units_sold) > 0`);
    return new Map(result.rows.map((row) => [row.id, { units: row.units, revenue: row.revenue }]));
  }
}
