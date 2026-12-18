import { sql, type SQL } from '@commerce/db';

/**
 * F22's read interface for the `best_selling` sorts (F08 §8.11): the units of a product sold in
 * a channel in the last `windowDays` store-local days, from `analytics_daily_product`. Listings
 * of other modules sort by this expression instead of reading the rollup themselves.
 */
export const DEFAULT_BEST_SELLING_WINDOW_DAYS = 30;

export function unitsSoldSql(
  productId: SQL,
  channelId: string | undefined,
  windowDays: number = DEFAULT_BEST_SELLING_WINDOW_DAYS,
): SQL {
  const channel = channelId === undefined ? sql`` : sql`and d.channel_id = ${channelId}::uuid`;
  return sql`coalesce((select sum(d.units_sold) from analytics_daily_product d
     where d.product_id = ${productId} ${channel}
       and d.local_date > (now() at time zone coalesce(
             (select s.timezone from store_settings s where s.environment_id = d.environment_id),
             'UTC'))::date - ${windowDays}::int), 0)`;
}
