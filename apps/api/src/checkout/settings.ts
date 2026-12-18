import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { ChannelSettingsProvider, DeleteBlocker } from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';

// F15 §5.6 `channel_checkout_settings` (03 S-05): one row per channel with the §5.6 defaults,
// created with the channel. Channels created before F15 get their row on first use. The Admin
// `channel_checkout_settings.get/update` operations arrive with F15.13.

export type CheckoutSettings = schema.ChannelCheckoutSettingsRow;

async function selectSettings(channelId: string): Promise<CheckoutSettings | undefined> {
  const [row] = await db
    .select()
    .from(schema.channelCheckoutSettings)
    .where(sql`${schema.channelCheckoutSettings.channel_id} = ${channelId}`)
    .limit(1);
  return row;
}

/** The settings of a channel (raw uuid); inserts the defaults when the channel has none yet. */
export async function loadCheckoutSettings(channelId: string): Promise<CheckoutSettings> {
  const existing = await selectSettings(channelId);
  if (existing) return existing;
  await db
    .insert(schema.channelCheckoutSettings)
    .values({ channel_id: channelId })
    .onConflictDoNothing();
  const created = await selectSettings(channelId);
  if (!created) throw new Error(`channel_checkout_settings missing for ${channelId}`);
  return created;
}

export class ChannelCheckoutSettingsProvider implements ChannelSettingsProvider {
  readonly table = 'channel_checkout_settings';
  readonly module = 'F15';
  readonly isOneToOne = true;

  defaultsFor(): Record<string, unknown> {
    return {};
  }

  async create(channel: ChannelRow): Promise<void> {
    await db
      .insert(schema.channelCheckoutSettings)
      .values({ channel_id: channel.id, environment_id: channel.environment_id })
      .onConflictDoNothing();
  }

  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    const row = await selectSettings(source.id);
    if (!row) return;
    /* eslint-disable @typescript-eslint/no-unused-vars -- not copied */
    const {
      channel_id: _c,
      environment_id: _e,
      version: _v,
      updated_at: _u,
      updated_by_type: _t,
      updated_by_id: _i,
      // The gift wrap variant must be listed in the target channel (§5.6); the copy starts without.
      gift_wrap_variant_id: _g,
      gift_wrap_enabled: _w,
      ...rest
    } = row;
    /* eslint-enable @typescript-eslint/no-unused-vars -- end of the copied columns */
    await db
      .insert(schema.channelCheckoutSettings)
      .values({ ...rest, channel_id: target.id, environment_id: target.environment_id })
      .onConflictDoNothing();
  }

  async deleteBlockers(channel: ChannelRow): Promise<DeleteBlocker[]> {
    const [row] = (
      await db.execute<{ n: number }>(
        sql`select count(*)::int as n from checkout where channel_id = ${channel.id} and status in ('active', 'completing')`,
      )
    ).rows;
    const count = row?.n ?? 0;
    return count === 0 ? [] : [{ code: 'HAS_CHECKOUTS', count, message: 'active_checkouts' }];
  }

  /**
   * Moves a batch of checkouts (all of them: completed ones are linked from orders). The prices of
   * open checkouts expire so they recalculate in the target channel (§8.4 notes).
   */
  async migrate(from: ChannelRow, to: ChannelRow, batch: number): Promise<number> {
    const moved = await db.execute<{ id: string }>(sql`
      update checkout set channel_id = ${to.id},
        prices_expire_at = case when status in ('active', 'completing') then now() else prices_expire_at end
      where id in (select id from checkout where channel_id = ${from.id} limit ${batch})
      returning id`);
    return moved.rows.length;
  }

  async delete(channel: ChannelRow): Promise<void> {
    await db.execute(sql`delete from channel_checkout_settings where channel_id = ${channel.id}`);
  }

  async reference(channelId: string): Promise<string | null> {
    return (await selectSettings(channelId)) ? encodePublicId('chn', channelId) : null;
  }
}
