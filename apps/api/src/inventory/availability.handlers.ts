import {
  ApiError,
  MAX_GRID_WAREHOUSES,
  decodePublicId,
  encodePublicId,
  resolveList,
  type GridCell,
  type GridRow,
  type ListSpec,
  type inventoryAvailability,
  type inventoryExplainAvailability,
  type stockGrid,
} from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, invalid, notFound } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import {
  availabilityEngine,
  presentAvailability,
  presentExplain,
  type AvailabilityParams,
  type Purpose,
} from './availability.js';
import { sellableOf } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { BACKORDERED_OF_S } from './commitments.js';
import { statusSql } from './stock.handlers.js';

// F10 §9.4 `inventory.availability`, the explain tool (§9.11) and the inventory grid (§12.4 A).

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const GRID_SPEC: ListSpec = {
  filters: {
    product_id: ['eq', 'in', 'neq', 'nin'],
    sku: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
  },
  sortable: ['product_name', 'sku'],
  defaultSort: [{ field: 'product_name' }, { field: 'sku' }],
};
const GRID_SORT: SortColumns = {
  id: sql`v.id`,
  sku: sql`v.sku::text`,
  product_name: sql`lower(p.name)`,
};
const GRID_FILTERS: FilterColumns = {
  id: { expr: sql`v.id`, type: 'uuid', prefix: 'var' },
  created_at: { expr: sql`v.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`v.updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  product_id: { expr: sql`v.product_id`, type: 'uuid', prefix: 'prd' },
  sku: { expr: sql`v.sku::text`, type: 'text' },
};

type GridVariant = {
  id: string;
  variant_sku: string | null;
  variant_name: string | null;
  product_id: string;
  product_name: string;
  product_name_key: string;
  track_inventory: boolean;
};

type GridStock = {
  id: string;
  variant_id: string;
  warehouse_id: string;
  quantity_on_hand: number;
  quantity_allocated: number;
  quantity_reserved: number;
  quantity_available: number;
  quantity_incoming: number;
  safety_stock: number;
  reorder_point: number | null;
  version: number;
  backordered: number;
};

/** `warehouse_ids` as an array, a JSON array in text or a comma separated list. */
function parseIdList(value: string[] | string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  let list: unknown = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('[')) {
      try {
        list = JSON.parse(text);
      } catch {
        throw invalid('warehouse_ids', 'invalid_json');
      }
    } else {
      list = text.split(',').map((part) => part.trim());
    }
  }
  if (
    !Array.isArray(list) ||
    list.length === 0 ||
    list.length > MAX_GRID_WAREHOUSES ||
    !list.every((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  ) {
    throw invalid('warehouse_ids', 'invalid_list', { max: MAX_GRID_WAREHOUSES });
  }
  return list;
}

function decodeChannel(ref: string, field: string): string {
  const id = decodePublicId('chn', ref);
  if (id === undefined) throw notFound(field);
  return id;
}

export function availabilityHandlers(deps: InventoryDependencies) {
  const engine = availabilityEngine(deps);

  async function params(
    context: OperationContext,
    input: {
      channel_id: string;
      destination?: AvailabilityParams['destination'];
      pickup_warehouse_id?: string | undefined;
      for_staff?: boolean | undefined;
    },
  ): Promise<AvailabilityParams> {
    const environment = environmentOf(context);
    const channelId = decodeChannel(input.channel_id, 'channel_id');
    let purpose: Purpose = { kind: 'ship' };
    if (input.pickup_warehouse_id !== undefined) {
      const warehouse = await findWarehouse(environment.id, input.pickup_warehouse_id, {
        field: 'pickup_warehouse_id',
      });
      purpose = { kind: 'pickup', warehouseId: warehouse.id };
    }
    return {
      channelId,
      destination: input.destination,
      purpose,
      forStaff: input.for_staff ?? false,
    };
  }

  async function defaultWarehouses(
    environmentId: string,
    channelRef: string | undefined,
  ): Promise<{ id: string; name: string; city: string | null }[]> {
    if (channelRef !== undefined) {
      const channelId = decodeChannel(channelRef, 'channel_id');
      const found = await db.execute<{ id: string; name: string; city: string | null }>(sql`
        select w.id, w.name, w.address->>'city' as city
        from channel_warehouse cw join warehouse w on w.id = cw.warehouse_id and w.deleted_at is null
        where cw.channel_id = ${channelId} and cw.environment_id = ${environmentId}
        order by cw.sort limit ${MAX_GRID_WAREHOUSES}`);
      return found.rows;
    }
    const found = await db.execute<{ id: string; name: string; city: string | null }>(sql`
      select w.id, w.name, w.address->>'city' as city from warehouse w
      where w.environment_id = ${environmentId} and w.deleted_at is null and w.is_active
      order by lower(w.name), w.id limit ${MAX_GRID_WAREHOUSES}`);
    return found.rows;
  }

  return {
    availability: (async (input, context) => {
      const request = await params(context, input);
      const environment = environmentOf(context);
      const ids: string[] = [];
      for (const [index, ref] of input.variant_ids.entries()) {
        const variant = await findVariant(environment.id, ref, {
          field: `variant_ids[${String(index)}]`,
        });
        ids.push(variant.id);
      }
      const { results } = await engine.compute(ids, request);
      return {
        items: ids.flatMap((id) => {
          const result = results.get(id);
          return result ? [presentAvailability(result, request.channelId)] : [];
        }),
      };
    }) satisfies OperationHandler<typeof inventoryAvailability>,

    explain: (async (input, context) => {
      const request = await params(context, input);
      const environment = environmentOf(context);
      const variant = await findVariant(environment.id, input.variant_id, {
        field: 'variant_id',
      });
      const { results, context: engineContext } = await engine.compute([variant.id], request);
      const result = results.get(variant.id);
      if (!result) throw new ApiError({ code: 'NOT_FOUND', field: 'variant_id' });
      return presentExplain(result, request.channelId, engineContext.fulfillable);
    }) satisfies OperationHandler<typeof inventoryExplainAvailability>,

    grid: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, GRID_SPEC);
      let warehouses: { id: string; name: string; city: string | null }[];
      const requested = parseIdList(input.warehouse_ids);
      if (requested !== undefined) {
        warehouses = [];
        for (const [index, ref] of requested.entries()) {
          const warehouse = await findWarehouse(environment.id, ref, {
            field: `warehouse_ids[${String(index)}]`,
          });
          const address = warehouse.address as { city?: string };
          warehouses.push({ id: warehouse.id, name: warehouse.name, city: address.city ?? null });
        }
      } else {
        warehouses = await defaultWarehouses(environment.id, input.channel_id);
      }
      const warehouseIds = warehouses.map((warehouse) => warehouse.id);

      const cursorQuery = {
        op: 'stock.grid',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
        extra: [warehouseIds, input.stock_status ?? null, input.only_stocked ?? null],
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const conditions: SQL[] = [
        sql`v.environment_id = ${environment.id}`,
        sql`v.deleted_at is null`,
        sql`p.deleted_at is null`,
        predicateToSql(list.filter, GRID_FILTERS),
      ];
      if (like) {
        conditions.push(
          sql`(v.sku::text ilike ${like} or v.name ilike ${like} or p.name ilike ${like}
            or v.gtin ilike ${like}
            or exists (select 1 from stock sb where sb.variant_id = v.id and sb.bin_location ilike ${like}))`,
        );
      }
      if (input.stock_status !== undefined || input.only_stocked === true) {
        conditions.push(
          warehouseIds.length === 0
            ? sql`false`
            : sql`exists (select 1 from stock s where s.variant_id = v.id
                and s.warehouse_id in (${uuidList(warehouseIds)})
                and ${input.stock_status === undefined ? sql`true` : statusSql(input.stock_status)})`,
        );
      }
      const base = sql.join(conditions, sql` and `);
      const found = await db.execute<GridVariant>(sql`
        select v.id, v.sku::text as variant_sku, v.name as variant_name, v.product_id,
          p.name as product_name, lower(p.name) as product_name_key, v.track_inventory
        from product_variant v join product p on p.id = v.product_id
        where ${base} and ${after ? keysetWhere(list.sort, after, GRID_SORT) : sql`true`}
        order by ${orderBy(list.sort, GRID_SORT)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'product_name'
          ? { ...key, field: 'product_name_key' }
          : key.field === 'sku'
            ? { ...key, field: 'variant_sku' }
            : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );

      const stockRows =
        page.items.length === 0 || warehouseIds.length === 0
          ? []
          : (
              await db.execute<GridStock>(sql`
                select id, variant_id, warehouse_id, quantity_on_hand, quantity_allocated,
                  quantity_reserved, quantity_available, quantity_incoming, safety_stock,
                  reorder_point, version, ${BACKORDERED_OF_S} as backordered
                from stock s where environment_id = ${environment.id}
                  and variant_id in (${uuidList(page.items.map((row) => row.id))})
                  and warehouse_id in (${uuidList(warehouseIds)})`)
            ).rows;
      const byPair = new Map(
        stockRows.map((row) => [`${row.variant_id}:${row.warehouse_id}`, row]),
      );

      const items: GridRow[] = page.items.map((variant) => {
        let onHand = 0;
        let available = 0;
        let incoming = 0;
        const cells = warehouseIds.map((warehouseId): GridCell | null => {
          const row = byPair.get(`${variant.id}:${warehouseId}`);
          if (!row) return null;
          onHand += row.quantity_on_hand;
          available += row.quantity_available;
          incoming += row.quantity_incoming;
          return {
            stock_id: encodePublicId('stk', row.id),
            quantity_on_hand: row.quantity_on_hand,
            quantity_allocated: row.quantity_allocated,
            quantity_reserved: row.quantity_reserved,
            quantity_available: row.quantity_available,
            quantity_sellable: sellableOf({
              quantity_on_hand: row.quantity_on_hand,
              quantity_allocated: row.quantity_allocated,
              quantity_reserved: row.quantity_reserved,
              safety_stock: row.safety_stock,
            }),
            quantity_incoming: row.quantity_incoming,
            reorder_point: row.reorder_point,
            has_backordered: row.backordered > 0,
            version: row.version,
          };
        });
        return {
          variant: {
            id: encodePublicId('var', variant.id),
            sku: variant.variant_sku,
            name: variant.variant_name,
            product_id: encodePublicId('prd', variant.product_id),
            product_name: variant.product_name,
            track_inventory: variant.track_inventory,
          },
          cells,
          total_on_hand: onHand,
          total_available: available,
          total_incoming: incoming,
        };
      });
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from product_variant v join product p on p.id = v.product_id where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items,
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
        warehouses: warehouses.map((warehouse) => ({
          id: encodePublicId('wh', warehouse.id),
          name: warehouse.name,
          city: warehouse.city,
        })),
      };
    }) satisfies OperationHandler<typeof stockGrid>,
  };
}
