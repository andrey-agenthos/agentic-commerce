import { db, sql } from '@commerce/db';
import type { ChannelRow } from '../channels/present.js';
import type { ChannelSettingsProvider, DeleteBlocker } from '../channels/providers.js';

const STAT_COUNTERS = [
  'orders_count',
  'redemptions_count',
  'cancelled_count',
  'units_discounted',
  'discount_amount',
  'gross_revenue_amount',
  'net_revenue_amount',
  'new_customers_count',
  'refunded_amount',
] as const;

/**
 * F13's channel rows for channel deletion (F05 §8.3, not 1:1): redemptions and daily stats follow
 * migrated orders (stats of the same day and source are added up), gift cards bought in the channel
 * point at the target; promotion and voucher channel rows are removed with the channel.
 */
export class ChannelDiscountsProvider implements ChannelSettingsProvider {
  readonly table = 'promotion_rule_channel';
  readonly module = 'F13';
  readonly isOneToOne = false;

  async deleteBlockers(channel: ChannelRow): Promise<DeleteBlocker[]> {
    const [row] = (
      await db.execute<{ rules: number; vouchers: number }>(sql`
        select (select count(*)::int from promotion_rule_channel where channel_id = ${channel.id}) as rules,
               (select count(*)::int from voucher_channel_listing where channel_id = ${channel.id}) as vouchers`)
    ).rows;
    const out: DeleteBlocker[] = [];
    if (row && row.rules > 0) {
      out.push({ code: 'PROMOTION_RULES', count: row.rules, message: 'channel_removed' });
    }
    if (row && row.vouchers > 0) {
      out.push({ code: 'VOUCHERS', count: row.vouchers, message: 'channel_removed' });
    }
    return out;
  }

  async migrate(from: ChannelRow, to: ChannelRow): Promise<number> {
    let moved = 0;
    for (const table of ['promotion_redemption', 'voucher_redemption']) {
      const result = await db.execute(
        sql`update ${sql.identifier(table)} set channel_id = ${to.id} where channel_id = ${from.id}`,
      );
      moved += result.rowCount ?? 0;
    }
    const columns = sql.join(
      STAT_COUNTERS.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const sums = sql.join(
      STAT_COUNTERS.map(
        (column) =>
          sql`${sql.identifier(column)} = discount_daily_stat.${sql.identifier(column)} + excluded.${sql.identifier(column)}`,
      ),
      sql`, `,
    );
    const stats = await db.execute(sql`
      insert into discount_daily_stat
        (environment_id, stat_date, channel_id, source_type, source_id, currency, ${columns}, updated_at)
      select environment_id, stat_date, ${to.id}, source_type, source_id, currency, ${columns}, now()
      from discount_daily_stat where channel_id = ${from.id}
      on conflict (environment_id, stat_date, channel_id, source_type, source_id)
      do update set ${sums}, updated_at = now()`);
    moved += stats.rowCount ?? 0;
    await db.execute(sql`delete from discount_daily_stat where channel_id = ${from.id}`);
    const cards = await db.execute(sql`
      update gift_card set
        bought_in_channel_id = case when bought_in_channel_id = ${from.id} then ${to.id}::uuid else bought_in_channel_id end,
        usable_channel_ids = case when ${from.id}::uuid = any(usable_channel_ids)
          then array_remove(array_remove(usable_channel_ids, ${to.id}::uuid), ${from.id}::uuid) || ${to.id}::uuid
          else usable_channel_ids end
      where bought_in_channel_id = ${from.id} or ${from.id}::uuid = any(usable_channel_ids)`);
    moved += cards.rowCount ?? 0;
    return moved;
  }

  async delete(channel: ChannelRow): Promise<void> {
    await db.execute(sql`delete from promotion_rule_channel where channel_id = ${channel.id}`);
    await db.execute(sql`delete from voucher_channel_listing where channel_id = ${channel.id}`);
    await db.execute(sql`delete from discount_daily_stat where channel_id = ${channel.id}`);
    await db.execute(
      sql`update gift_card set bought_in_channel_id = null where bought_in_channel_id = ${channel.id}`,
    );
  }
}
