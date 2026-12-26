import { enqueueForChannel, enqueueForWarehouse } from './availability-queue.js';
import {
  ApiError,
  CHANNEL_INVENTORY_SETTINGS_FIELDS,
  assertExpectedVersion,
  encodePublicId,
  type ChannelInventorySettings,
  type channelInventorySettingsGet,
  type channelInventorySettingsUpdate,
  type channelWarehouseAssign,
  type channelWarehouseList,
  type channelWarehouseReorder,
  type channelWarehouseUnassign,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type {
  ChannelSettingsProvider,
  ProviderDefaultsContext,
  SettingsValues,
} from '../channels/providers.js';
import type { ChannelRow } from '../channels/present.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import {
  addWarehouses,
  assignedOrder,
  emitWarehousesChanged,
  findChannelRow,
  presentAssignment,
  removeWarehouses,
  writeOrder,
} from './channel-assignment.js';
import type { InventoryDependencies } from './ports.js';
import { reservationService } from './reservations.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';

// F10 §5.3, §5.4, §6.2, §9.3 channel assignment and inventory settings (slice F10.2), and the F05
// `ChannelSettingsProvider` (§8.3) that creates the 1:1 settings row with the channel.

type SettingsRow = schema.ChannelInventorySettingsRow;
type SettingsInsert = typeof schema.channelInventorySettings.$inferInsert;

const iso = (value: Date | string) => new Date(value).toISOString();

export function presentSettings(row: SettingsRow): ChannelInventorySettings {
  return {
    channel_id: encodePublicId('chn', row.channel_id),
    allocation_strategy: row.allocation_strategy,
    allocate_on: row.allocate_on,
    split_allocation_allowed: row.split_allocation_allowed,
    prefer_single_warehouse_per_order: row.prefer_single_warehouse_per_order,
    reservation_enabled: row.reservation_enabled,
    reservation_ttl_minutes: row.reservation_ttl_minutes,
    reservation_authenticated_enabled: row.reservation_authenticated_enabled,
    reservation_ttl_authenticated_minutes: row.reservation_ttl_authenticated_minutes,
    reserve_preorders: row.reserve_preorders,
    backorder_policy: row.backorder_policy,
    backorder_limit_default: row.backorder_limit_default,
    stock_display_mode: row.stock_display_mode,
    low_stock_threshold_default: row.low_stock_threshold_default,
    availability_scope: row.availability_scope,
    availability_event_debounce_seconds: row.availability_event_debounce_seconds,
    stock_notifications_enabled: row.stock_notifications_enabled,
    stock_notification_batch_ratio: Number(row.stock_notification_batch_ratio),
    stock_notification_max_batch: row.stock_notification_max_batch,
    stock_notification_expiry_days: row.stock_notification_expiry_days,
    stock_notification_cooldown_minutes: row.stock_notification_cooldown_minutes,
    version: row.version,
    updated_at: iso(row.updated_at),
  };
}

/** §5.4 `defaults_for`: online stores reserve for 20 minutes, POS and marketplaces do not. */
export function inventoryDefaults(
  context: Pick<ProviderDefaultsContext, 'channelType'>,
): SettingsValues {
  const reserves = context.channelType === 'online_store';
  return {
    allocation_strategy: 'prioritize_sorting_order',
    allocate_on: 'order_created',
    split_allocation_allowed: true,
    prefer_single_warehouse_per_order: true,
    reservation_enabled: reserves,
    reservation_ttl_minutes: 20,
    reservation_authenticated_enabled: reserves,
    reservation_ttl_authenticated_minutes: null,
    reserve_preorders: true,
    backorder_policy: 'disallow',
    backorder_limit_default: null,
    stock_display_mode: 'in_out_only',
    low_stock_threshold_default: 5,
    availability_scope: 'channel_and_destination',
    availability_event_debounce_seconds: 300,
    stock_notifications_enabled: true,
    stock_notification_batch_ratio: 3,
    stock_notification_max_batch: 500,
    stock_notification_expiry_days: 90,
    stock_notification_cooldown_minutes: 60,
  };
}

/** BR-F10-13: the cross-field rule of the backorder settings. */
function assertBackorder(policy: string, limit: number | null): void {
  if (policy === 'allow_with_limit' && (limit === null || limit < 1)) {
    throw invalid('backorder_limit_default', 'limit_required');
  }
}

function insertValues(channel: ChannelRow, values: SettingsValues): SettingsInsert {
  const merged = { ...inventoryDefaults({ channelType: channel.channel_type }), ...values };
  const insert: Record<string, unknown> = {
    environment_id: channel.environment_id,
    channel_id: channel.id,
    created_by_type: 'system',
    updated_by_type: 'system',
  };
  for (const key of CHANNEL_INVENTORY_SETTINGS_FIELDS) {
    const value = merged[key];
    insert[key] = key === 'stock_notification_batch_ratio' ? Number(value).toString() : value;
  }
  // `created_by_*` is not a column of this table.
  delete insert['created_by_type'];
  return insert as SettingsInsert;
}

async function settingsOf(channel: ChannelRow, lock = false): Promise<SettingsRow> {
  const query = db
    .select()
    .from(schema.channelInventorySettings)
    .where(eq(schema.channelInventorySettings.channel_id, channel.id))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (row) return row;
  // A channel created before F10.2 shipped gets its row on first use.
  const [created] = await db
    .insert(schema.channelInventorySettings)
    .values(insertValues(channel, {}))
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db
    .select()
    .from(schema.channelInventorySettings)
    .where(eq(schema.channelInventorySettings.channel_id, channel.id));
  if (!again) throw notFound('channel_id');
  return again;
}

/** F05 §8.3 provider of the 1:1 `channel_inventory_settings` row (F10 §5.4). */
export class ChannelInventorySettingsProvider implements ChannelSettingsProvider {
  readonly table = 'channel_inventory_settings';
  readonly module = 'F10';
  readonly isOneToOne = true;

  defaultsFor(context: ProviderDefaultsContext): SettingsValues {
    return inventoryDefaults(context);
  }

  async create(channel: ChannelRow, values: SettingsValues): Promise<void> {
    const merged = { ...inventoryDefaults({ channelType: channel.channel_type }), ...values };
    assertBackorder(
      String(merged['backorder_policy']),
      (merged['backorder_limit_default'] as number | null | undefined) ?? null,
    );
    await db
      .insert(schema.channelInventorySettings)
      .values(insertValues(channel, values))
      .onConflictDoNothing();
  }

  /**
   * Copies the settings and the warehouse assignment (§5.4 `clone`). No `on conflict` for the
   * second: the unique order of a channel's warehouses is deferrable, and Postgres refuses such a
   * constraint as an arbiter.
   */
  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    const [row] = await db
      .select()
      .from(schema.channelInventorySettings)
      .where(eq(schema.channelInventorySettings.channel_id, source.id));
    if (row) {
      const copy: Record<string, unknown> = {};
      for (const key of CHANNEL_INVENTORY_SETTINGS_FIELDS) {
        copy[key] = (row as Record<string, unknown>)[key];
      }
      await db
        .insert(schema.channelInventorySettings)
        .values(insertValues(target, copy))
        .onConflictDoNothing();
    }
    await db.execute(sql`insert into channel_warehouse
        (environment_id, channel_id, warehouse_id, sort, created_by_type)
      select ${target.environment_id}, ${target.id}, cw.warehouse_id, cw.sort, 'system'
      from channel_warehouse cw where cw.channel_id = ${source.id}
        and not exists (select 1 from channel_warehouse held where held.channel_id = ${target.id})`);
  }

  async reference(channelId: string): Promise<string | null> {
    const [row] = await db
      .select({ id: schema.channelInventorySettings.channel_id })
      .from(schema.channelInventorySettings)
      .where(eq(schema.channelInventorySettings.channel_id, channelId));
    return row ? encodePublicId('chn', row.id) : null;
  }

  /** BR-F10-08: a channel without an active warehouse shows every tracked product as sold out. */
  async readiness(channel: ChannelRow) {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from channel_warehouse cw
        join warehouse w on w.id = cw.warehouse_id
        where cw.channel_id = ${channel.id} and w.is_active and w.deleted_at is null`,
    );
    const active = Number(found.rows[0]?.n ?? 0);
    const fix = `/settings/channels/${encodePublicId('chn', channel.id)}?tab=inventory`;
    return [
      active > 0
        ? {
            key: 'inventory.warehouses',
            level: 'ok' as const,
            message: 'Warehouses assigned.',
            fix_link: null,
          }
        : {
            key: 'inventory.warehouses',
            level: 'warning' as const,
            message:
              'No active warehouse serves this channel; tracked products show as out of stock.',
            fix_link: fix,
          },
    ];
  }

  /** Reservations of moved checkouts and allocations of moved orders follow them (§8.4). */
  async migrate(from: ChannelRow, to: ChannelRow): Promise<number> {
    const reservations = await db.execute(
      sql`update stock_reservation set channel_id = ${to.id} where channel_id = ${from.id}`,
    );
    const allocations = await db.execute(
      sql`update stock_allocation set channel_id = ${to.id} where channel_id = ${from.id}`,
    );
    return (reservations.rowCount ?? 0) + (allocations.rowCount ?? 0);
  }
}

/** The wizard's warehouse assignment (F05 `assignments.warehouses`): known ids, appended in order. */
export const channelWarehouseAssignments = {
  async warehouses(channel: ChannelRow, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const resolved: string[] = [];
    for (const [index, ref] of ids.entries()) {
      const environmentId = channel.environment_id;
      const row = await findWarehouse(environmentId, ref, {
        field: `warehouse_ids[${String(index)}]`,
      });
      resolved.push(row.id);
    }
    await addWarehouses(channel, resolved, undefined, { type: 'system', id: null });
  },
};

export function channelInventoryHandlers(deps: InventoryDependencies) {
  const reservations = reservationService(deps);
  async function resolveWarehouses(
    environmentId: string,
    refs: readonly string[],
    field: string,
  ): Promise<schema.WarehouseRow[]> {
    const rows: schema.WarehouseRow[] = [];
    for (const [index, ref] of refs.entries()) {
      rows.push(await findWarehouse(environmentId, ref, { field: `${field}[${String(index)}]` }));
    }
    return rows;
  }

  async function audit(
    context: Parameters<OperationHandler<typeof channelWarehouseAssign>>[1],
    operation: string,
    channel: ChannelRow,
    before: string[],
    after: string[],
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'channel', id: channel.id, display: channel.name },
      context: {
        warehouses_before: before.map((id) => encodePublicId('wh', id)),
        warehouses_after: after.map((id) => encodePublicId('wh', id)),
      },
    });
  }

  return {
    list: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannelRow(input.channel_id);
      return presentAssignment(channel);
    }) satisfies OperationHandler<typeof channelWarehouseList>,

    assign: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await findChannelRow(input.channel_id, 'channel_id', true);
      const warehouses = await resolveWarehouses(
        environment.id,
        input.warehouse_ids,
        'warehouse_ids',
      );
      const before = await assignedOrder(channel.id);
      const result = await addWarehouses(
        channel,
        warehouses.map((row) => row.id),
        input.position,
        context.principal.actor,
      );
      if (result.changed) {
        await audit(context, 'channel_warehouse.assign', channel, before, result.order);
        await emitWarehousesChanged(context, channel);
        await enqueueForChannel(channel.id);
      }
      const warnings = warehouses
        .filter((row) => !row.is_active)
        .map((row) => ({ code: 'INACTIVE_WAREHOUSE', warehouse_id: encodePublicId('wh', row.id) }));
      return presentAssignment(channel, warnings);
    }) satisfies OperationHandler<typeof channelWarehouseAssign>,

    unassign: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await findChannelRow(input.channel_id, 'channel_id', true);
      const warehouses = await resolveWarehouses(
        environment.id,
        input.warehouse_ids,
        'warehouse_ids',
      );
      const before = await assignedOrder(channel.id);
      const result = await removeWarehouses(
        channel,
        warehouses.map((row) => row.id),
        context.principal.actor,
      );
      if (result.changed) {
        // BR-F10-10: the channel's reservations on those warehouses are released.
        await reservations.releaseChannelWarehouses(
          channel.id,
          warehouses.map((row) => row.id),
        );
        await audit(context, 'channel_warehouse.unassign', channel, before, result.order);
        await emitWarehousesChanged(context, channel);
        await enqueueForChannel(channel.id);
        for (const row of warehouses) await enqueueForWarehouse(row.id, [channel.id]);
      }
      return presentAssignment(channel);
    }) satisfies OperationHandler<typeof channelWarehouseUnassign>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await findChannelRow(input.channel_id, 'channel_id', true);
      const warehouses = await resolveWarehouses(
        environment.id,
        input.warehouse_ids,
        'warehouse_ids',
      );
      const ids = warehouses.map((row) => row.id);
      const before = await assignedOrder(channel.id);
      const same =
        ids.length === before.length &&
        new Set(ids).size === ids.length &&
        before.every((id) => ids.includes(id));
      if (!same) throw invalid('warehouse_ids', 'must_equal_assigned_set');
      if (ids.some((id, index) => id !== before[index])) {
        await writeOrder(channel, ids, context.principal.actor);
        await audit(context, 'channel_warehouse.reorder', channel, before, ids);
        await emitWarehousesChanged(context, channel);
        await enqueueForChannel(channel.id);
      }
      return presentAssignment(channel);
    }) satisfies OperationHandler<typeof channelWarehouseReorder>,

    getSettings: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannelRow(input.channel_id);
      return presentSettings(await settingsOf(channel));
    }) satisfies OperationHandler<typeof channelInventorySettingsGet>,

    updateSettings: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannelRow(input.channel_id, 'channel_id', true);
      const current = await settingsOf(channel, true);
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const changes: Record<string, unknown> = {};
      for (const key of CHANNEL_INVENTORY_SETTINGS_FIELDS) {
        const value = (input as Record<string, unknown>)[key];
        if (value !== undefined) {
          changes[key] =
            key === 'stock_notification_batch_ratio' ? Number(value).toString() : value;
        }
      }
      const policy =
        (changes['backorder_policy'] as string | undefined) ?? current.backorder_policy;
      const limit =
        'backorder_limit_default' in changes
          ? (changes['backorder_limit_default'] as number | null)
          : current.backorder_limit_default;
      assertBackorder(policy, limit);
      const [updated] = await db
        .update(schema.channelInventorySettings)
        .set({
          ...changes,
          version: sql`${schema.channelInventorySettings.version} + 1`,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.channelInventorySettings.channel_id, channel.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'channel_inventory_settings.update',
        action: 'update',
        resource: { type: 'channel_inventory_settings', id: channel.id, display: channel.name },
        before: current,
        after: updated,
      });
      const diff = diffFields(current, updated, CHANNEL_INVENTORY_SETTINGS_FIELDS);
      // BR-F10-12: turning a reservation toggle off deletes the channel's reservations.
      const guestsOff = current.reservation_enabled && !updated.reservation_enabled;
      const signedInOff =
        current.reservation_authenticated_enabled && !updated.reservation_authenticated_enabled;
      if (guestsOff || signedInOff) {
        await reservations.releaseChannel(channel.id);
      }
      if (Object.keys(diff).length > 0) {
        await enqueueForChannel(channel.id);
        await emit(
          context,
          'channel.inventory_settings_updated',
          channel.id,
          presentSettings(updated),
          diff,
        );
      }
      return presentSettings(updated);
    }) satisfies OperationHandler<typeof channelInventorySettingsUpdate>,
  };
}
