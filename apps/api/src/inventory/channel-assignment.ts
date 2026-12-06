import { decodePublicId, encodePublicId, type ChannelWarehouseList } from '@commerce/contracts';
import { db, schema, sql, type ActorType } from '@commerce/db';
import { emit, invalid, notFound, type EventContext } from '../attributes/support.js';

// F10 §5.3, §6.2 channel ↔ warehouse assignment: a join row per pair with a contiguous `sort`.
// This file does not import the warehouse handlers so that they can use it (warehouse.create,
// list filters, presentation).

export const MAX_WAREHOUSES_PER_CHANNEL = 200;

export type ChannelRef = typeof schema.channel.$inferSelect;

/** `chn_…` or a channel slug; NOT_FOUND on `field` otherwise. */
export async function findChannelRow(
  ref: string,
  field = 'channel_id',
  lock = false,
): Promise<ChannelRef> {
  const id = decodePublicId('chn', ref);
  const query = db
    .select()
    .from(schema.channel)
    .where(
      id === undefined ? sql`${schema.channel.slug} = ${ref}` : sql`${schema.channel.id} = ${id}`,
    )
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound(field);
  return row;
}

/** The assigned warehouse ids of a channel in priority order. */
export async function assignedOrder(channelId: string): Promise<string[]> {
  const rows = await db
    .select({ id: schema.channelWarehouse.warehouse_id })
    .from(schema.channelWarehouse)
    .where(sql`${schema.channelWarehouse.channel_id} = ${channelId}`)
    .orderBy(schema.channelWarehouse.sort);
  return rows.map((row) => row.id);
}

/** Rewrites the assignment of a channel to exactly `order` (sort 0..n-1): inserts, updates, deletes. */
export async function writeOrder(
  channel: ChannelRef,
  order: readonly string[],
  actor: { type: ActorType; id: string | null },
): Promise<void> {
  if (order.length > MAX_WAREHOUSES_PER_CHANNEL) {
    throw invalid('warehouse_ids', 'too_many_warehouses', { max: MAX_WAREHOUSES_PER_CHANNEL });
  }
  const existing = new Set(await assignedOrder(channel.id));
  if (order.length === 0) {
    await db.execute(sql`delete from channel_warehouse where channel_id = ${channel.id}`);
    return;
  }
  await db.execute(sql`delete from channel_warehouse where channel_id = ${channel.id}
    and warehouse_id not in (${sql.join(
      order.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  for (const [sort, warehouseId] of order.entries()) {
    if (existing.has(warehouseId)) {
      await db.execute(
        sql`update channel_warehouse set sort = ${sort}
          where channel_id = ${channel.id} and warehouse_id = ${warehouseId}`,
      );
    } else {
      await db.insert(schema.channelWarehouse).values({
        environment_id: channel.environment_id,
        channel_id: channel.id,
        warehouse_id: warehouseId,
        sort,
        created_by_type: actor.type,
        created_by_id: actor.id,
      });
    }
  }
}

export type AssignResult = { order: string[]; added: string[]; changed: boolean };

/** Appends warehouses (or inserts them at `position`); already assigned ones keep their place. */
export async function addWarehouses(
  channel: ChannelRef,
  warehouseIds: readonly string[],
  position: number | undefined,
  actor: { type: ActorType; id: string | null },
): Promise<AssignResult> {
  const current = await assignedOrder(channel.id);
  const fresh = [...new Set(warehouseIds)].filter((id) => !current.includes(id));
  if (fresh.length === 0) return { order: current, added: [], changed: false };
  const at = Math.min(position ?? current.length, current.length);
  const order = [...current.slice(0, at), ...fresh, ...current.slice(at)];
  await writeOrder(channel, order, actor);
  return { order, added: fresh, changed: true };
}

/** Releases reservations are F10.6; for now removing rows is all BR-F10-10 needs. */
export async function removeWarehouses(
  channel: ChannelRef,
  warehouseIds: readonly string[],
  actor: { type: ActorType; id: string | null },
): Promise<{ order: string[]; changed: boolean }> {
  const current = await assignedOrder(channel.id);
  const drop = new Set(warehouseIds);
  const order = current.filter((id) => !drop.has(id));
  if (order.length === current.length) return { order: current, changed: false };
  await writeOrder(channel, order, actor);
  return { order, changed: true };
}

export async function presentAssignment(
  channel: ChannelRef,
  warnings: ChannelWarehouseList['warnings'] = [],
): Promise<ChannelWarehouseList> {
  const rows = await db.execute<{
    id: string;
    name: string;
    slug: string;
    is_active: boolean;
    is_private: boolean;
    is_shipping_enabled: boolean;
    click_and_collect_option: 'disabled' | 'local_stock' | 'all_warehouses';
    sort: number;
  }>(sql`select w.id, w.name, w.slug, w.is_active, w.is_private, w.is_shipping_enabled,
      w.click_and_collect_option, cw.sort
    from channel_warehouse cw join warehouse w on w.id = cw.warehouse_id
    where cw.channel_id = ${channel.id} and w.deleted_at is null
    order by cw.sort`);
  return {
    channel_id: encodePublicId('chn', channel.id),
    items: rows.rows.map((row) => ({
      warehouse: {
        id: encodePublicId('wh', row.id),
        name: row.name,
        slug: row.slug,
        is_active: row.is_active,
        is_private: row.is_private,
        is_shipping_enabled: row.is_shipping_enabled,
        click_and_collect_option: row.click_and_collect_option,
      },
      sort: row.sort,
    })),
    warnings,
  };
}

/** `channel.warehouses_changed` (§10.1). */
export async function emitWarehousesChanged(
  context: EventContext,
  channel: ChannelRef,
): Promise<void> {
  const order = await assignedOrder(channel.id);
  await emit(context, 'channel.warehouses_changed', channel.id, {
    channel_id: encodePublicId('chn', channel.id),
    warehouses: order.map((id, sort) => ({ id: encodePublicId('wh', id), sort })),
  });
}
