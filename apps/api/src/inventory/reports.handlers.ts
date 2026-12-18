import {
  ApiError,
  encodePublicId,
  type inventoryLowStockReport,
  type inventoryMove,
  type inventorySetBySku,
  type inventoryValuationSummary,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import { fromScaled, toScaled } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { refId } from './stock-locks.js';
import { stockHandlers } from './stock.handlers.js';
import { transferHandlers } from './transfers.handlers.js';

// F10 §8.16, §9.4, §9.11 valuation, the low-stock report and the MCP composites (slice F10.15).

const BATCH = 100;
const COVER_DAYS = 28;

export function reportHandlers(deps: InventoryDependencies) {
  const stock = stockHandlers(deps);
  const transfers = transferHandlers(deps);

  async function warehouseIds(environmentId: string, refs: readonly string[] | undefined) {
    if (!refs?.length) return undefined;
    const ids: string[] = [];
    for (const [index, ref] of refs.entries()) {
      ids.push(
        (await findWarehouse(environmentId, ref, { field: `warehouse_ids[${String(index)}]` })).id,
      );
    }
    return ids;
  }

  const inList = (ids: readonly string[]) =>
    sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );

  const valuationSummary = (async (input, context) => {
    const environment = environmentOf(context);
    const ids = await warehouseIds(environment.id, input.warehouse_ids);
    const rows = await db.execute<{
      warehouse_id: string;
      warehouse_name: string;
      units: number;
      value: string | null;
      sku_count: number;
      missing_cost_count: number;
      currency: string | null;
    }>(sql`
      select w.id as warehouse_id, w.name as warehouse_name,
             coalesce(sum(greatest(s.quantity_on_hand, 0)), 0)::int as units,
             sum(greatest(s.quantity_on_hand, 0) * s.unit_cost_amount)::text as value,
             count(s.id) filter (where s.quantity_on_hand <> 0)::int as sku_count,
             count(s.id) filter (where s.quantity_on_hand > 0 and s.unit_cost_amount is null)::int
               as missing_cost_count,
             max(s.cost_currency) as currency
      from warehouse w
      left join stock s on s.warehouse_id = w.id
      where w.deleted_at is null ${ids ? sql`and w.id in (${inList(ids)})` : sql``}
      group by w.id, w.name
      order by w.name, w.id`);
    const reporting = await deps.references.reportingCurrency();
    let totalUnits = 0;
    let totalValue = 0n;
    let currency: string | null = reporting;
    const items = rows.rows.map((row) => {
      totalUnits += row.units;
      const rowCurrency = row.currency ?? reporting;
      currency ??= rowCurrency;
      const amount = row.value === null ? null : fromScaled(toScaled(row.value));
      if (amount !== null) totalValue += toScaled(amount);
      return {
        warehouse_id: encodePublicId('wh', row.warehouse_id),
        warehouse_name: row.warehouse_name,
        units: row.units,
        value: amount === null || rowCurrency === null ? null : { amount, currency: rowCurrency },
        sku_count: row.sku_count,
        missing_cost_count: row.missing_cost_count,
      };
    });
    return {
      items,
      total: {
        units: totalUnits,
        value: currency === null ? null : { amount: fromScaled(totalValue), currency },
      },
    };
  }) satisfies OperationHandler<typeof inventoryValuationSummary>;

  const lowStockReport = (async (input, context) => {
    const environment = environmentOf(context);
    const ids = await warehouseIds(environment.id, input.warehouse_ids);
    const channelId = input.channel_id ? refId('chn', input.channel_id, 'channel_id') : undefined;
    const found = await db.execute<{
      stock_id: string;
      variant_id: string;
      sku: string | null;
      product_name: string;
      warehouse_id: string;
      sellable: number;
      reorder_point: number | null;
      reorder_quantity: number | null;
      daily: string | null;
    }>(sql`
      select s.id as stock_id, s.variant_id, v.sku::text as sku, p.name as product_name,
             s.warehouse_id,
             greatest(s.quantity_on_hand - s.quantity_allocated - s.quantity_reserved - s.safety_stock, 0)::int
               as sellable,
             s.reorder_point, s.reorder_quantity,
             (select (sum(-m.on_hand_delta)::numeric / ${COVER_DAYS})::text from stock_movement m
               where m.stock_id = s.id and m.reason = 'fulfillment'
                 and m.occurred_at > now() - make_interval(days => ${COVER_DAYS})) as daily
      from stock s
      join product_variant v on v.id = s.variant_id and v.deleted_at is null
      join product p on p.id = v.product_id
      where (
          (s.reorder_point is not null
            and s.quantity_on_hand - s.quantity_allocated - s.quantity_reserved - s.safety_stock
                <= s.reorder_point)
          ${
            input.include_backordered
              ? sql`or exists (select 1 from stock_allocation a
                       where a.stock_id = s.id and a.quantity_backordered > 0)`
              : sql``
          })
        ${ids ? sql`and s.warehouse_id in (${inList(ids)})` : sql``}
        ${
          channelId
            ? sql`and s.warehouse_id in (select warehouse_id from channel_warehouse where channel_id = ${channelId})`
            : sql``
        }
      limit 5000`);
    const items = found.rows.map((row) => {
      const daily = row.daily === null ? 0 : Number(row.daily);
      return {
        stock_id: encodePublicId('stk', row.stock_id),
        variant_id: encodePublicId('var', row.variant_id),
        sku: row.sku,
        product_name: row.product_name,
        warehouse_id: encodePublicId('wh', row.warehouse_id),
        sellable: row.sellable,
        reorder_point: row.reorder_point,
        reorder_quantity: row.reorder_quantity,
        days_of_cover: daily > 0 ? Math.round((row.sellable / daily) * 10) / 10 : null,
      };
    });
    items.sort((a, b) => {
      if (a.days_of_cover === null && b.days_of_cover !== null) return 1;
      if (b.days_of_cover === null && a.days_of_cover !== null) return -1;
      const cover = (a.days_of_cover ?? 0) - (b.days_of_cover ?? 0);
      return cover !== 0 ? cover : a.sellable - b.sellable;
    });
    return { items: items.slice(0, input.limit ?? 200) };
  }) satisfies OperationHandler<typeof inventoryLowStockReport>;

  const setBySku = (async (input, context) => {
    const environment = environmentOf(context);
    const warehouse = await findWarehouse(environment.id, input.warehouse_id, {
      field: 'warehouse_id',
    });
    const skus = [...new Set(input.items.map((item) => item.sku))];
    const found = await db.execute<{ sku: string; variant_id: string; on_hand: number | null }>(sql`
      select v.sku::text as sku, v.id as variant_id, s.quantity_on_hand as on_hand
      from product_variant v
      left join stock s on s.variant_id = v.id and s.warehouse_id = ${warehouse.id}
      where v.deleted_at is null and v.sku in (${sql.join(
        skus.map((sku) => sql`${sku}`),
        sql`, `,
      )})`);
    const bySku = new Map(found.rows.map((row) => [row.sku, row]));
    const unknown = skus.filter((sku) => !bySku.has(sku));
    const rows = input.items.map((item) => {
      const row = bySku.get(item.sku);
      const current = row?.on_hand ?? 0;
      return {
        sku: item.sku,
        variant_id: row ? encodePublicId('var', row.variant_id) : null,
        current,
        target: item.quantity,
        delta: item.quantity - current,
      };
    });
    if (input.dry_run || unknown.length > 0) {
      return { dry_run: true, rows, unknown_skus: unknown, applied: 0 };
    }
    const changed = rows.filter((row) => row.delta !== 0 && row.variant_id !== null);
    let applied = 0;
    for (let offset = 0; offset < changed.length; offset += BATCH) {
      const batch = changed.slice(offset, offset + BATCH);
      await stock.bulkSet(
        {
          items: batch.map((row) => ({
            variant_id: row.variant_id ?? '',
            warehouse_id: encodePublicId('wh', warehouse.id),
            quantity: row.target,
          })),
          ...(input.reason_code === undefined ? {} : { reason_code: input.reason_code }),
        },
        context,
      );
      applied += batch.length;
    }
    return { dry_run: false, rows, unknown_skus: [], applied };
  }) satisfies OperationHandler<typeof inventorySetBySku>;

  const move = (async (input, context) => {
    const variant = input.variant_id ?? (input.sku === undefined ? undefined : `sku:${input.sku}`);
    if (variant === undefined) throw new ApiError({ code: 'REQUIRED', field: 'variant_id' });
    const transfer = await transfers.create(
      {
        source_warehouse_id: input.from_warehouse_id,
        destination_warehouse_id: input.to_warehouse_id,
        lines: [{ variant_id: variant, quantity: input.quantity }],
        ship_now: input.ship_now ?? true,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
      context,
    );
    return { transfer_id: transfer.id, number: transfer.number, status: transfer.status };
  }) satisfies OperationHandler<typeof inventoryMove>;

  return { valuationSummary, lowStockReport, setBySku, move };
}
