import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type inventorySyncLevels,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import { fromScaled, StockChangeSet, toScaled } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { ensureStockRow, lockStock } from './stock-locks.js';

// F10 §8.15 external stock sync (slice F10.14). Each applied item is one `external_sync` movement
// carrying the connection and the item's idempotency key, so a repeated item is found in the ledger
// (dedupe window 30 days) and never applied twice.

const DEDUPE_DAYS = 30;
/** Platform movements an ERP that also receives our orders does not know of yet (§8.15). */
const PLATFORM_ORDER_REASONS = [
  'fulfillment',
  'fulfillment_cancel',
  'return_restock',
  'order_import',
];

type ItemResult = {
  index: number;
  status: 'applied' | 'unchanged' | 'duplicate' | 'skipped' | 'error';
  delta: number | null;
  code: string | null;
};

export function syncHandlers(deps: InventoryDependencies) {
  async function variantOf(
    context: OperationContext,
    item: { variant_id?: string | undefined; sku?: string | undefined },
  ): Promise<string | null> {
    if (item.variant_id !== undefined) {
      return (
        await findVariant(environmentOf(context).id, item.variant_id, { field: 'variant_id' })
      ).id;
    }
    if (item.sku === undefined) return null;
    const found = await db.execute<{ id: string }>(sql`
      select id from product_variant where sku = ${item.sku} and deleted_at is null limit 1`);
    return found.rows[0]?.id ?? null;
  }

  async function warehouseOf(context: OperationContext, ref: string): Promise<string | null> {
    try {
      return (await findWarehouse(environmentOf(context).id, ref, { field: 'warehouse' })).id;
    } catch (error) {
      if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async function seen(stockId: string, connectionId: string, key: string): Promise<boolean> {
    const found = await db.execute(sql`
      select 1 from stock_movement
      where stock_id = ${stockId} and integration_connection_id = ${connectionId}
        and idempotency_key = ${key}
        and occurred_at > now() - make_interval(days => ${DEDUPE_DAYS})
      limit 1`);
    return found.rows.length > 0;
  }

  async function unsyncedSince(stockId: string, asOf: Date): Promise<number> {
    const [row] = (
      await db.execute<{ delta: number }>(sql`
        select coalesce(sum(on_hand_delta), 0)::int as delta from stock_movement
        where stock_id = ${stockId} and occurred_at > ${asOf}
          and reason in (${sql.join(
            PLATFORM_ORDER_REASONS.map((reason) => sql`${reason}`),
            sql`, `,
          )})`)
    ).rows;
    return row?.delta ?? 0;
  }

  const syncLevels = (async (input, context) => {
    const connectionId = decodePublicId('con', input.connection_id);
    const connection = connectionId ? await deps.connections.find(connectionId) : null;
    if (!connection) throw notFound('connection_id');
    if (!connection.active) {
      throw new ApiError({
        code: 'INVALID',
        field: 'connection_id',
        details: { reason: 'connection_inactive' },
      });
    }
    const mode = input.mode ?? connection.settings.stock_sync_mode ?? 'absolute';
    const erpHandlesOrders = connection.settings.erp_handles_platform_orders ?? true;
    const reporting = await deps.references.reportingCurrency();
    const batchId = newId();
    const changes = new StockChangeSet(context);
    const results: ItemResult[] = [];
    const reference = { type: 'integration_sync' as const, id: connection.id };

    for (const [index, item] of input.items.entries()) {
      const fail = (code: string) => {
        results.push({ index, status: 'error', delta: null, code });
      };
      const variantId = await variantOf(context, item);
      if (variantId === null) {
        fail('UNKNOWN_SKU');
        continue;
      }
      const warehouseId = await warehouseOf(context, item.warehouse);
      if (warehouseId === null) {
        fail('UNKNOWN_WAREHOUSE');
        continue;
      }
      const stockId = await ensureStockRow(
        environmentOf(context).id,
        variantId,
        warehouseId,
        context.principal.actor,
      );
      const key =
        item.external_event_id ??
        createHash('sha256')
          .update(
            JSON.stringify([
              connection.id,
              variantId,
              warehouseId,
              item.as_of ?? null,
              item.quantity,
              mode,
            ]),
          )
          .digest('hex');
      if (await seen(stockId, connection.id, key)) {
        results.push({ index, status: 'duplicate', delta: null, code: null });
        continue;
      }
      const row = (await lockStock([stockId])).get(stockId);
      if (!row) {
        fail('NOT_FOUND');
        continue;
      }
      const asOf = item.as_of ? new Date(item.as_of) : new Date();
      let delta: number;
      if (mode === 'delta') {
        delta = item.quantity;
      } else {
        if (row.last_synced_at && asOf < new Date(row.last_synced_at)) {
          results.push({ index, status: 'skipped', delta: null, code: 'STALE_SNAPSHOT' });
          continue;
        }
        const unsynced = erpHandlesOrders ? await unsyncedSince(stockId, asOf) : 0;
        delta = item.quantity + unsynced - row.quantity_on_hand;
      }
      if (delta !== 0) {
        const cost =
          delta > 0 && item.unit_cost && (item.unit_cost.currency ?? reporting)
            ? {
                amount: fromScaled(toScaled(item.unit_cost.amount)),
                currency: (item.unit_cost.currency ?? reporting ?? '').toUpperCase(),
              }
            : undefined;
        await changes.apply({
          stockId,
          reason: 'external_sync',
          onHandDelta: delta,
          reference,
          integrationConnectionId: connection.id,
          batchId,
          idempotencyKey: key,
          note: asOf.toISOString(),
          ...(cost ? { unitCost: cost } : {}),
        });
      }
      await db
        .update(schema.stock)
        .set({ last_synced_at: asOf })
        .where(sql`${schema.stock.id} = ${stockId}`);
      results.push({
        index,
        status: delta === 0 ? 'unchanged' : 'applied',
        delta,
        code: null,
      });
    }
    await changes.finish();
    const applied = results.filter((result) => result.status === 'applied').length;
    const skipped = results.filter(
      (result) => result.status === 'skipped' || result.status === 'duplicate',
    ).length;
    await emit(context, 'inventory.synced', batchId, {
      connection_id: encodePublicId('con', connection.id),
      batch_id: batchId,
      applied,
      skipped,
      errors_count: results.filter((result) => result.status === 'error').length,
    });
    return { batch_id: batchId, applied, skipped, items: results };
  }) satisfies OperationHandler<typeof inventorySyncLevels>;

  return { syncLevels };
}
