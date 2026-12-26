import {
  ApiError,
  decodePublicId,
  encodePublicId,
  inventoryError,
  resolveList,
  type ListSpec,
  type Movement,
  type Stock,
  type inventoryAdjust,
  type inventoryBulkSet,
  type stockCreate,
  type stockDelete,
  type stockGet,
  type stockList,
  type stockMovementList,
  type stockUpdateSettings,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  emit,
  environmentOf,
  invalid,
  notFound,
  runBulk,
  writeAudit,
  type BulkItemResult,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { enqueueForStock } from './availability-queue.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import {
  StockChangeSet,
  evaluateLowStock,
  emitStockLow,
  fromScaled,
  sellableOf,
  toScaled,
  type StockRow,
} from './ledger.js';
import { BACKORDERED_OF_S } from './commitments.js';
import type { InventoryDependencies } from './ports.js';
import { findReason } from './reasons.js';

// F10 §5.5, §6.3, §6.11, §8.13, §9.4 stock rows, adjustments and the movement list (slice F10.3).

const stkId = (id: string) => encodePublicId('stk', id);
const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value === null ? null : iso(value));
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

type Joined = StockRow & {
  variant_sku: string | null;
  variant_name: string | null;
  product_id: string;
  product_name: string;
  warehouse_name: string;
  quantity_backordered: number;
};

const STOCK_FROM = sql`from stock s
  join product_variant v on v.id = s.variant_id and v.deleted_at is null
  join product p on p.id = v.product_id
  join warehouse w on w.id = s.warehouse_id and w.deleted_at is null`;
const STOCK_COLUMNS = sql`s.*, v.sku::text as variant_sku, v.name as variant_name, v.product_id,
  p.name as product_name, lower(p.name) as product_name_key, w.name as warehouse_name,
  ${BACKORDERED_OF_S} as quantity_backordered`;

const canSeeCost = (context: OperationContext) =>
  context.principal.permissions.has('products:read_cost');

function presentStock(row: Joined, cost: boolean): Stock {
  const available =
    row.quantity_available ?? row.quantity_on_hand - row.quantity_allocated - row.quantity_reserved;
  return {
    id: stkId(row.id),
    variant: {
      id: encodePublicId('var', row.variant_id),
      sku: row.variant_sku,
      name: row.variant_name,
      product_id: encodePublicId('prd', row.product_id),
      product_name: row.product_name,
    },
    warehouse: { id: encodePublicId('wh', row.warehouse_id), name: row.warehouse_name },
    quantity_on_hand: row.quantity_on_hand,
    quantity_allocated: row.quantity_allocated,
    quantity_reserved: row.quantity_reserved,
    quantity_incoming: row.quantity_incoming,
    quantity_available: available,
    quantity_sellable: sellableOf(row),
    safety_stock: row.safety_stock,
    low_stock_threshold: row.low_stock_threshold,
    reorder_point: row.reorder_point,
    reorder_quantity: row.reorder_quantity,
    allow_backorder: row.allow_backorder,
    backorder_limit: row.backorder_limit,
    quantity_backordered: row.quantity_backordered,
    bin_location: row.bin_location,
    ...(cost
      ? {
          unit_cost:
            row.unit_cost_amount === null || row.cost_currency === null
              ? null
              : { amount: row.unit_cost_amount, currency: row.cost_currency },
        }
      : {}),
    low_stock_alert_state: row.low_stock_alert_state,
    last_counted_at: isoOrNull(row.last_counted_at),
    last_movement_at: isoOrNull(row.last_movement_at),
    last_synced_at: isoOrNull(row.last_synced_at),
    metadata: row.metadata,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function loadJoined(environmentId: string, ids: readonly string[]): Promise<Joined[]> {
  if (ids.length === 0) return [];
  const found = await db.execute<Joined>(sql`
    select ${STOCK_COLUMNS} ${STOCK_FROM}
    where s.environment_id = ${environmentId}
      and s.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
  return found.rows;
}

async function presentById(context: OperationContext, id: string): Promise<Stock> {
  const environment = environmentOf(context);
  const [row] = await loadJoined(environment.id, [id]);
  if (!row) throw notFound();
  return presentStock(row, canSeeCost(context));
}

async function stockByRef(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<StockRow> {
  const id = decodePublicId('stk', ref);
  if (id === undefined) throw notFound(options.field ?? 'id');
  const query = db
    .select()
    .from(schema.stock)
    .where(sql`${schema.stock.environment_id} = ${environmentId} and ${schema.stock.id} = ${id}`)
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'id');
  return row;
}

const LIST_SPEC: ListSpec = {
  filters: {
    warehouse_id: ['eq', 'in', 'neq', 'nin'],
    variant_id: ['eq', 'in', 'neq', 'nin'],
    product_id: ['eq', 'in', 'neq', 'nin'],
    sku: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    quantity_on_hand: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    quantity_available: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    bin_location: ['eq', 'in', 'starts_with', 'is_null'],
    reorder_point: ['eq', 'gt', 'gte', 'lt', 'lte', 'is_null'],
    last_movement_at: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
  },
  sortable: [
    'sku',
    'product_name',
    'quantity_on_hand',
    'quantity_available',
    'updated_at',
    'last_movement_at',
  ],
  defaultSort: [{ field: 'product_name' }, { field: 'sku' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`s.id`,
  sku: sql`v.sku::text`,
  product_name: sql`lower(p.name)`,
  quantity_on_hand: sql`s.quantity_on_hand`,
  quantity_available: sql`s.quantity_available`,
  updated_at: sql`s.updated_at`,
  last_movement_at: sql`s.last_movement_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`s.id`, type: 'uuid', prefix: 'stk' },
  created_at: { expr: sql`s.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`s.updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  warehouse_id: { expr: sql`s.warehouse_id`, type: 'uuid', prefix: 'wh' },
  variant_id: { expr: sql`s.variant_id`, type: 'uuid', prefix: 'var' },
  product_id: { expr: sql`v.product_id`, type: 'uuid', prefix: 'prd' },
  sku: { expr: sql`v.sku::text`, type: 'text' },
  quantity_on_hand: { expr: sql`s.quantity_on_hand`, type: 'number' },
  quantity_available: { expr: sql`s.quantity_available`, type: 'number' },
  bin_location: { expr: sql`s.bin_location`, type: 'text' },
  reorder_point: { expr: sql`s.reorder_point`, type: 'number' },
  last_movement_at: { expr: sql`s.last_movement_at`, type: 'timestamp' },
};

const SELLABLE_SQL = sql`greatest(0, s.quantity_available - s.safety_stock)`;

/** §12.4 stock status chips. `backordered`: allocations or active reservations beyond stock. */
export function statusSql(status: string): SQL {
  switch (status) {
    case 'in_stock':
      return sql`${SELLABLE_SQL} > 0`;
    case 'low':
      return sql`s.reorder_point is not null and ${SELLABLE_SQL} <= s.reorder_point`;
    case 'out':
      return sql`s.quantity_available <= 0`;
    case 'negative':
      return sql`s.quantity_on_hand < 0`;
    case 'backordered':
      return sql`${BACKORDERED_OF_S} > 0`;
    case 'over_reorder':
      return sql`s.reorder_point is not null and ${SELLABLE_SQL} > s.reorder_point`;
    default:
      return sql`false`;
  }
}

/** The ids of a cost string as a validated 4-decimal amount (`"21.4"` → `"21.4000"`). */
export function cleanAmount(amount: string, field: string): string {
  const text = amount.trim();
  if (!/^\d{1,15}(\.\d{1,4})?$/.test(text)) throw invalid(field, 'invalid_amount');
  return fromScaled(toScaled(text));
}

const BIN_PATTERN = /^[A-Za-z0-9._/-]{1,64}$/;

export function stockHandlers(deps: InventoryDependencies) {
  /** `{amount, currency}` of an input cost in the reporting currency (open question 8). */
  async function resolveCost(
    cost: { amount: string; currency?: string | undefined },
    field: string,
  ): Promise<{ amount: string; currency: string }> {
    const amount = cleanAmount(cost.amount, `${field}.amount`);
    const reporting = await deps.references.reportingCurrency();
    const currency = (cost.currency ?? reporting)?.toUpperCase();
    if (currency === undefined) throw invalid(`${field}.currency`, 'required');
    if (reporting !== null && currency !== reporting) {
      throw invalid(`${field}.currency`, 'not_reporting_currency', {
        reporting_currency: reporting,
      });
    }
    return { amount, currency };
  }

  async function getOrCreateStock(
    context: OperationContext,
    variantRef: string,
    warehouseRef: string,
    prefix: string,
  ): Promise<{ row: StockRow; created: boolean }> {
    const environment = environmentOf(context);
    const variant = await findVariant(environment.id, variantRef, { field: `${prefix}variant_id` });
    const warehouse = await findWarehouse(environment.id, warehouseRef, {
      field: `${prefix}warehouse_id`,
    });
    const inserted = await db
      .insert(schema.stock)
      .values({
        id: newId(),
        environment_id: environment.id,
        variant_id: variant.id,
        warehouse_id: warehouse.id,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { row: inserted[0], created: true };
    const [row] = await db
      .select()
      .from(schema.stock)
      .where(
        sql`${schema.stock.variant_id} = ${variant.id} and ${schema.stock.warehouse_id} = ${warehouse.id}`,
      )
      .limit(1);
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    return { row, created: false };
  }

  type ItemOutcome = { stockId: string; movementId?: string };

  /** One adjustment item (§9.4 `inventory.adjust`, BR-F10-60/61). */
  async function adjustOne(
    changes: StockChangeSet,
    context: OperationContext,
    input: {
      stock_id?: string | undefined;
      variant_id?: string | undefined;
      warehouse_id?: string | undefined;
      delta?: number | undefined;
      set_quantity?: number | undefined;
      reason_code: string;
      note?: string | undefined;
      unit_cost?: { amount: string; currency?: string | undefined } | undefined;
    },
    options: {
      force: boolean;
      batchId: string;
      referenceType: 'adjustment' | 'bulk_operation';
      batchNote: string | undefined;
    },
  ): Promise<ItemOutcome> {
    const environment = environmentOf(context);
    if ((input.delta === undefined) === (input.set_quantity === undefined)) {
      throw invalid('delta', 'delta_or_set_quantity');
    }
    const reason = await findReason(environment.id, input.reason_code, 'reason_code');
    if (!reason.is_active) throw invalid('reason_code', 'reason_inactive');

    let row: StockRow;
    if (input.stock_id !== undefined) {
      row = await stockByRef(environment.id, input.stock_id, { lock: true, field: 'stock_id' });
    } else if (input.variant_id !== undefined && input.warehouse_id !== undefined) {
      row = (await getOrCreateStock(context, input.variant_id, input.warehouse_id, '')).row;
    } else {
      throw invalid('stock_id', 'stock_or_variant_and_warehouse');
    }
    const [locked] = await db
      .select()
      .from(schema.stock)
      .where(eq(schema.stock.id, row.id))
      .for('update');
    row = locked ?? row;
    // §8.15: a warehouse mastered by an external system takes no manual adjustments.
    const masters = await deps.connections.blockingAdjustments(row.warehouse_id);
    if (masters.length > 0) {
      throw inventoryError('WAREHOUSE_EXTERNALLY_MANAGED', 'warehouse_id', {
        connection_ids: masters.map((id) => encodePublicId('con', id)),
      });
    }

    const delta = input.delta ?? (input.set_quantity ?? 0) - row.quantity_on_hand;
    if (input.delta === 0) throw invalid('delta', 'zero_delta');
    const note = (input.note ?? options.batchNote)?.trim();
    // BR-F10-60: direction, note and cost follow the reason.
    if (delta !== 0) {
      if (
        (reason.direction === 'increase' && delta < 0) ||
        (reason.direction === 'decrease' && delta > 0)
      ) {
        throw inventoryError('REASON_DIRECTION_MISMATCH', 'reason_code', {
          direction: reason.direction,
        });
      }
    }
    if (reason.requires_note && (note === undefined || note === '')) {
      throw inventoryError('NOTE_REQUIRED', 'note');
    }
    let cost: { amount: string; currency: string } | undefined;
    if (delta > 0 && reason.captures_unit_cost) {
      if (input.unit_cost === undefined) throw inventoryError('UNIT_COST_REQUIRED', 'unit_cost');
      cost = await resolveCost(input.unit_cost, 'unit_cost');
    }
    if (delta === 0) return { stockId: row.id };
    const after = row.quantity_on_hand + delta;
    if (after < 0) throw invalid('delta', 'below_zero', { quantity_on_hand: row.quantity_on_hand });
    if (delta < 0 && after < row.quantity_allocated && !options.force) {
      throw inventoryError('BELOW_ALLOCATED', 'delta', {
        quantity_allocated: row.quantity_allocated,
        quantity_on_hand_after: after,
      });
    }
    const applied = await changes.apply({
      stockId: row.id,
      reason: 'adjustment',
      onHandDelta: delta,
      adjustmentReasonId: reason.id,
      ...(cost ? { unitCost: cost } : {}),
      ...(note ? { note } : {}),
      batchId: options.batchId,
      reference: { type: options.referenceType, id: options.batchId },
    });
    return { stockId: row.id, movementId: applied.movementId };
  }

  async function runAdjustments(
    context: OperationContext,
    items: readonly Parameters<typeof adjustOne>[2][],
    options: {
      force: boolean;
      onError: 'reject_everything' | 'reject_failed_rows';
      note: string | undefined;
      referenceType: 'adjustment' | 'bulk_operation';
      operation: string;
    },
  ) {
    const environment = environmentOf(context);
    const batchId = newId();
    const changes = new StockChangeSet(context);
    const { results } = await runBulk(items, options.onError, (item) =>
      adjustOne(changes, context, item, {
        force: options.force,
        batchId,
        referenceType: options.referenceType,
        batchNote: options.note,
      }),
    );
    await changes.finish();
    const applied = results.filter((entry) => entry.item?.movementId !== undefined);
    const moved = await loadJoined(environment.id, [
      ...new Set(results.flatMap((entry) => (entry.item ? [entry.item.stockId] : []))),
    ]);
    const byId = new Map(moved.map((entry) => [entry.id, entry]));
    const cost = canSeeCost(context);
    if (applied.length > 0) {
      const lines = await db.execute<{
        stock_id: string;
        variant_id: string;
        warehouse_id: string;
        on_hand_delta: number;
        on_hand_after: number;
        code: string;
      }>(sql`select m.stock_id, m.variant_id, m.warehouse_id, m.on_hand_delta, m.on_hand_after, r.code
        from stock_movement m join inventory_adjustment_reason r on r.id = m.adjustment_reason_id
        where m.environment_id = ${environment.id} and m.batch_id = ${batchId}
        order by m.occurred_at, m.id`);
      await emit(context, 'inventory.adjusted', batchId, {
        batch_id: batchId,
        items: lines.rows.map((line) => ({
          stock_id: stkId(line.stock_id),
          variant_id: encodePublicId('var', line.variant_id),
          warehouse_id: encodePublicId('wh', line.warehouse_id),
          delta: line.on_hand_delta,
          reason_code: line.code,
          on_hand_after: line.on_hand_after,
        })),
        note: options.note ?? null,
      });
      await writeAudit(deps.audit, context, {
        operation: options.operation,
        action: 'execute',
        resource: {
          type: 'inventory_batch',
          id: batchId,
          display: `${String(applied.length)} items`,
        },
        context: { items: applied.length, force: options.force, note: options.note ?? null },
      });
    }
    return {
      batch_id: batchId,
      results: results.map((entry: BulkItemResult<ItemOutcome>) => {
        const joined = entry.item ? byId.get(entry.item.stockId) : undefined;
        const error = entry.errors[0];
        return {
          index: entry.index,
          ...(joined ? { stock: presentStock(joined, cost) } : {}),
          ...(entry.item?.movementId
            ? { movement_id: encodePublicId('smv', entry.item.movementId) }
            : {}),
          ...(error
            ? {
                error: {
                  code: error.code,
                  ...(error.field === undefined ? {} : { field: error.field }),
                  message: error.message,
                },
              }
            : {}),
        };
      }),
    };
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'stock.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
        extra: [
          input.channel_id ?? null,
          input.stock_status?.join(',') ?? null,
          input.has_bin ?? null,
          input.bin_prefix ?? null,
          input.updated_since ?? null,
        ],
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const conditions: SQL[] = [
        sql`s.environment_id = ${environment.id}`,
        predicateToSql(list.filter, FILTER_COLUMNS),
      ];
      if (like) {
        conditions.push(
          sql`(v.sku::text ilike ${like} or v.name ilike ${like} or p.name ilike ${like}
            or v.gtin ilike ${like} or s.bin_location ilike ${like})`,
        );
      }
      if (input.channel_id !== undefined) {
        const channelUuid = decodePublicId('chn', input.channel_id);
        if (channelUuid === undefined) throw invalid('channel_id', 'invalid_id');
        conditions.push(
          sql`s.warehouse_id in (select warehouse_id from channel_warehouse where channel_id = ${channelUuid})`,
        );
      }
      if (input.stock_status !== undefined) {
        conditions.push(sql`(${sql.join(input.stock_status.map(statusSql), sql` or `)})`);
      }
      if (input.has_bin !== undefined) {
        conditions.push(
          input.has_bin ? sql`s.bin_location is not null` : sql`s.bin_location is null`,
        );
      }
      if (input.bin_prefix !== undefined) {
        conditions.push(sql`s.bin_location like ${`${escapeLike(input.bin_prefix)}%`}`);
      }
      if (input.updated_since !== undefined) {
        conditions.push(sql`s.updated_at >= ${input.updated_since}`);
      }
      const base = sql.join(conditions, sql` and `);
      const found = await db.execute<Joined & { product_name_key: string }>(sql`
        select ${STOCK_COLUMNS} ${STOCK_FROM}
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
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
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n ${STOCK_FROM} where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const cost = canSeeCost(context);
      return {
        items: page.items.map((row) => presentStock(row, cost)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof stockList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await stockByRef(environment.id, input.id);
      const stock = await presentById(context, row.id);
      const summary = await deps.commitments.rowSummary(row.id);
      return { ...stock, ...summary };
    }) satisfies OperationHandler<typeof stockGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const variant = await findVariant(environment.id, input.variant_id, { field: 'variant_id' });
      const warehouse = await findWarehouse(environment.id, input.warehouse_id, {
        field: 'warehouse_id',
      });
      const settings = settingsColumns(input);
      const inserted = await db
        .insert(schema.stock)
        .values({
          ...settings,
          id: newId(),
          environment_id: environment.id,
          variant_id: variant.id,
          warehouse_id: warehouse.id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .onConflictDoNothing()
        .returning();
      const row = inserted[0];
      if (!row) throw new ApiError({ code: 'UNIQUE', field: 'warehouse_id' });
      const changes = new StockChangeSet(context);
      const quantity = input.quantity_on_hand ?? 0;
      if (quantity > 0) {
        const cost = input.unit_cost ? await resolveCost(input.unit_cost, 'unit_cost') : undefined;
        await changes.apply({
          stockId: row.id,
          reason: 'initial_stock',
          onHandDelta: quantity,
          ...(cost ? { unitCost: cost } : {}),
        });
      } else {
        changes.touch(row.id, 'created');
      }
      await changes.finish();
      const [after] = await db.select().from(schema.stock).where(eq(schema.stock.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'stock.create',
        action: 'create',
        resource: {
          type: 'stock',
          id: row.id,
          display: `${variant.sku ?? variant.id} @ ${warehouse.name}`,
        },
        after: after ?? row,
      });
      return presentById(context, row.id);
    }) satisfies OperationHandler<typeof stockCreate>,

    updateSettings: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await stockByRef(environment.id, input.id, { lock: true });
      const changes = settingsColumns(input);
      await enqueueForStock([current.id]);
      const [updated] = await db
        .update(schema.stock)
        .set({
          ...changes,
          version: sql`${schema.stock.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.stock.id, current.id))
        .returning();
      if (!updated) throw notFound('id');
      const set = new StockChangeSet(context);
      const sellableChanged = sellableOf(updated) !== sellableOf(current);
      if (sellableChanged) {
        set.touch(updated.id, 'settings');
        await set.finish();
      } else {
        // The reorder point may have moved across the quantity: re-evaluate the alert.
        const evaluated = await evaluateLowStock(updated);
        if (evaluated.alerted) {
          const sku =
            (
              await db.execute<{ sku: string | null }>(
                sql`select sku::text as sku from product_variant where id = ${updated.variant_id}`,
              )
            ).rows[0]?.sku ?? null;
          await emitStockLow(context, evaluated.row, sku);
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'stock.update_settings',
        action: 'update',
        resource: { type: 'stock', id: updated.id },
        before: current,
        after: updated,
      });
      return presentById(context, updated.id);
    }) satisfies OperationHandler<typeof stockUpdateSettings>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await stockByRef(environment.id, input.id, { lock: true });
      if (
        row.quantity_on_hand !== 0 ||
        row.quantity_allocated !== 0 ||
        row.quantity_reserved !== 0 ||
        row.quantity_incoming !== 0
      ) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: {
            blockers: [
              {
                type: 'stock_quantity',
                on_hand: row.quantity_on_hand,
                allocated: row.quantity_allocated,
                reserved: row.quantity_reserved,
                incoming: row.quantity_incoming,
              },
            ],
          },
        });
      }
      await enqueueForStock([row.id]);
      await db.delete(schema.stock).where(eq(schema.stock.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'stock.delete',
        action: 'delete',
        resource: { type: 'stock', id: row.id },
        before: row,
      });
      await emit(context, 'stock.deleted', row.id, {
        stock_id: stkId(row.id),
        variant_id: encodePublicId('var', row.variant_id),
        warehouse_id: encodePublicId('wh', row.warehouse_id),
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof stockDelete>,

    adjust: (async (input, context) =>
      runAdjustments(context, input.items, {
        force: input.force ?? false,
        onError: input.on_error ?? 'reject_everything',
        note: input.batch_note,
        referenceType: 'adjustment',
        operation: 'inventory.adjust',
      })) satisfies OperationHandler<typeof inventoryAdjust>,

    bulkSet: (async (input, context) => {
      const environment = environmentOf(context);
      const items = [];
      for (const [index, item] of input.items.entries()) {
        let variantRef = item.variant_id;
        if (variantRef === undefined) {
          if (item.sku === undefined)
            throw invalid(`items[${String(index)}].sku`, 'sku_or_variant');
          const found = await db.execute<{ id: string }>(
            sql`select id from product_variant
              where environment_id = ${environment.id} and sku = ${item.sku} and deleted_at is null limit 1`,
          );
          const id = found.rows[0]?.id;
          if (id === undefined) {
            throw inventoryError('UNKNOWN_SKU', `items[${String(index)}].sku`);
          }
          variantRef = encodePublicId('var', id);
        }
        items.push({
          variant_id: variantRef,
          warehouse_id: item.warehouse_id,
          set_quantity: item.quantity,
          reason_code: input.reason_code ?? 'count_correction',
          ...(input.note === undefined ? {} : { note: input.note }),
        });
      }
      return runAdjustments(context, items, {
        force: input.force ?? false,
        onError: input.on_error ?? 'reject_everything',
        note: input.note,
        referenceType: 'bulk_operation',
        operation: 'inventory.bulk_set',
      });
    }) satisfies OperationHandler<typeof inventoryBulkSet>,

    movements: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, MOVEMENT_SPEC);
      const cursorQuery = {
        op: 'stock_movement.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const base = sql`m.environment_id = ${environment.id}
        and ${predicateToSql(list.filter, MOVEMENT_FILTERS)}
        and ${like ? sql`(v.sku::text ilike ${like} or m.reference_number ilike ${like})` : sql`true`}`;
      const from = sql`from stock_movement m
        left join product_variant v on v.id = m.variant_id
        left join inventory_adjustment_reason r on r.id = m.adjustment_reason_id`;
      const found = await db.execute<MovementJoined>(sql`
        select m.*, v.sku::text as variant_sku, r.code as reason_code, r.name as reason_name ${from}
        where ${base} and ${after ? keysetWhere(list.sort, after, MOVEMENT_SORT) : sql`true`}
        order by ${orderBy(list.sort, MOVEMENT_SORT)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n ${from} where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const cost = canSeeCost(context);
      return {
        items: page.items.map((row) => presentMovement(row, cost)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof stockMovementList>,
  };
}

type SettingsInput = {
  safety_stock?: number | undefined;
  low_stock_threshold?: number | null | undefined;
  reorder_point?: number | null | undefined;
  reorder_quantity?: number | null | undefined;
  allow_backorder?: boolean | null | undefined;
  backorder_limit?: number | null | undefined;
  bin_location?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
};

/** The settings columns an input sets (§5.5 ranges and formats). */
function settingsColumns(input: SettingsInput): Partial<typeof schema.stock.$inferInsert> {
  const out: Partial<typeof schema.stock.$inferInsert> = {};
  if (input.safety_stock !== undefined) out.safety_stock = input.safety_stock;
  if (input.low_stock_threshold !== undefined) out.low_stock_threshold = input.low_stock_threshold;
  if (input.reorder_point !== undefined) out.reorder_point = input.reorder_point;
  if (input.reorder_quantity !== undefined) out.reorder_quantity = input.reorder_quantity;
  if (input.allow_backorder !== undefined) out.allow_backorder = input.allow_backorder;
  if (input.backorder_limit !== undefined) out.backorder_limit = input.backorder_limit;
  if (input.bin_location !== undefined) {
    const bin = input.bin_location === null ? null : input.bin_location.trim();
    if (bin !== null && bin !== '' && !BIN_PATTERN.test(bin))
      throw invalid('bin_location', 'invalid_bin');
    out.bin_location = bin === '' ? null : bin;
  }
  if (input.metadata !== undefined) out.metadata = input.metadata;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Movements

type MovementJoined = schema.StockMovementRow & {
  variant_sku: string | null;
  reason_code: string | null;
  reason_name: string | null;
};

const MOVEMENT_SPEC: ListSpec = {
  filters: {
    stock_id: ['eq', 'in'],
    variant_id: ['eq', 'in'],
    warehouse_id: ['eq', 'in'],
    reason: ['eq', 'in'],
    reference_type: ['eq', 'in'],
    reference_id: ['eq'],
    order_id: ['eq'],
    batch_id: ['eq'],
    adjustment_reason_id: ['eq', 'in'],
    actor_type: ['eq', 'in'],
    actor_id: ['eq'],
    occurred_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['occurred_at'],
  defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
};
const MOVEMENT_SORT: SortColumns = { id: sql`m.id`, occurred_at: sql`m.occurred_at` };
const MOVEMENT_FILTERS: FilterColumns = {
  id: { expr: sql`m.id`, type: 'uuid', prefix: 'smv' },
  created_at: { expr: sql`m.occurred_at`, type: 'timestamp' },
  updated_at: { expr: sql`m.occurred_at`, type: 'timestamp' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  stock_id: { expr: sql`m.stock_id`, type: 'uuid', prefix: 'stk' },
  variant_id: { expr: sql`m.variant_id`, type: 'uuid', prefix: 'var' },
  warehouse_id: { expr: sql`m.warehouse_id`, type: 'uuid', prefix: 'wh' },
  reason: { expr: sql`m.reason`, type: 'text' },
  reference_type: { expr: sql`m.reference_type`, type: 'text' },
  reference_id: { expr: sql`m.reference_id`, type: 'uuid' },
  order_id: { expr: sql`m.order_id`, type: 'uuid', prefix: 'ord' },
  batch_id: { expr: sql`m.batch_id`, type: 'uuid' },
  adjustment_reason_id: { expr: sql`m.adjustment_reason_id`, type: 'uuid', prefix: 'iar' },
  actor_type: { expr: sql`m.actor_type`, type: 'text' },
  actor_id: { expr: sql`m.actor_id`, type: 'uuid' },
  occurred_at: { expr: sql`m.occurred_at`, type: 'timestamp' },
};

const REFERENCE_PREFIX: Record<string, string> = {
  order: 'ord',
  fulfillment: 'ful',
  transfer: 'stt',
  stocktake: 'stc',
};

function presentMovement(row: MovementJoined, cost: boolean): Movement {
  return {
    id: encodePublicId('smv', row.id),
    occurred_at: iso(row.occurred_at),
    stock_id: stkId(row.stock_id),
    variant_id: encodePublicId('var', row.variant_id),
    warehouse_id: encodePublicId('wh', row.warehouse_id),
    sku: row.variant_sku,
    reason: row.reason,
    on_hand_delta: row.on_hand_delta,
    allocated_delta: row.allocated_delta,
    incoming_delta: row.incoming_delta,
    on_hand_after: row.on_hand_after,
    allocated_after: row.allocated_after,
    reference: row.reference_type
      ? {
          type: row.reference_type,
          id: row.reference_id
            ? REFERENCE_PREFIX[row.reference_type]
              ? encodePublicId(REFERENCE_PREFIX[row.reference_type] as string, row.reference_id)
              : row.reference_id
            : null,
          number: row.reference_number,
        }
      : null,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    adjustment_reason:
      row.adjustment_reason_id && row.reason_code
        ? {
            id: encodePublicId('iar', row.adjustment_reason_id),
            code: row.reason_code,
            name: row.reason_name ?? row.reason_code,
          }
        : null,
    ...(cost
      ? {
          unit_cost:
            row.unit_cost_amount === null || row.cost_currency === null
              ? null
              : { amount: row.unit_cost_amount, currency: row.cost_currency },
        }
      : {}),
    note: row.note,
    batch_id: row.batch_id,
    actor: { type: row.actor_type, id: row.actor_id },
  };
}

export type StockHandlers = ReturnType<typeof stockHandlers>;
