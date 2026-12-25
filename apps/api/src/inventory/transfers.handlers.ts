import {
  ApiError,
  decodePublicId,
  encodePublicId,
  inventoryError,
  resolveList,
  type ListSpec,
  type StockTransfer,
  type stockTransferCancel,
  type stockTransferClose,
  type stockTransferCreate,
  type stockTransferGet,
  type stockTransferList,
  type stockTransferReceive,
  type stockTransferReceiveAll,
  type stockTransferShip,
  type stockTransferUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import { StockChangeSet } from './ledger.js';
import { countOf } from './list-count.js';
import type { InventoryDependencies } from './ports.js';
import { ensureStockRow, lockStock } from './stock-locks.js';

// F10 §5.9–5.10, §7.1, §9.4 stock transfers (slice F10.9). Every quantity change goes through the
// ledger (`StockChangeSet`), which emits `stock.updated` per touched row once per request.

type Transfer = schema.StockTransferRow;
type Line = schema.StockTransferLineRow;
type NamedLine = Line & { sku: string | null; name: string };

const stt = (id: string) => encodePublicId('stt', id);
const wh = (id: string) => encodePublicId('wh', id);
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const remainingOf = (line: Line) =>
  line.quantity - line.quantity_received - line.quantity_damaged - line.quantity_lost;

function stateTransition(from: string, to: string): ApiError {
  return new ApiError({ code: 'STATE_TRANSITION', field: 'status', details: { from, to } });
}

const SORT: SortColumns = {
  id: sql`t.id`,
  created_at: sql`t.created_at`,
  number: sql`t.number`,
};
const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'in'],
    source_warehouse_id: ['eq', 'in'],
    destination_warehouse_id: ['eq', 'in'],
    is_overdue: ['eq'],
    expected_arrival_on: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    shipped_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at', 'number'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const FILTERS: FilterColumns = {
  id: { expr: sql`t.id`, type: 'uuid', prefix: 'stt' },
  created_at: { expr: sql`t.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`t.updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`t.external_reference`, type: 'text' },
  status: { expr: sql`t.status`, type: 'text' },
  source_warehouse_id: { expr: sql`t.source_warehouse_id`, type: 'uuid', prefix: 'wh' },
  destination_warehouse_id: { expr: sql`t.destination_warehouse_id`, type: 'uuid', prefix: 'wh' },
  /** On its way after the day it was expected. */
  is_overdue: {
    expr: sql`(t.status in ('in_transit', 'partially_received') and coalesce(t.expected_arrival_on < current_date::text, false))`,
    type: 'boolean',
  },
  expected_arrival_on: { expr: sql`t.expected_arrival_on`, type: 'text' },
  shipped_at: { expr: sql`t.shipped_at`, type: 'timestamp' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export function transferHandlers(deps: InventoryDependencies) {
  async function linesOf(transferId: string): Promise<NamedLine[]> {
    const found = await db.execute<NamedLine>(sql`
      select l.*, v.sku::text as sku, concat_ws(' · ', p.name, v.name) as name
      from stock_transfer_line l
      join product_variant v on v.id = l.variant_id
      join product p on p.id = v.product_id
      where l.transfer_id = ${transferId}
      order by l.sort, l.created_at, l.id`);
    return found.rows;
  }

  async function present(row: Transfer): Promise<StockTransfer> {
    const lines = await linesOf(row.id);
    return {
      id: stt(row.id),
      number: row.number,
      status: row.status,
      source_warehouse_id: wh(row.source_warehouse_id),
      destination_warehouse_id: wh(row.destination_warehouse_id),
      expected_arrival_on: row.expected_arrival_on,
      shipped_at: iso(row.shipped_at),
      received_at: iso(row.received_at),
      cancelled_at: iso(row.cancelled_at),
      carrier: row.carrier,
      tracking_number: row.tracking_number,
      tracking_url: row.tracking_url,
      note: row.note,
      total_quantity: row.total_quantity,
      total_received: row.total_received,
      total_damaged: row.total_damaged,
      total_lost: row.total_lost,
      external_reference: row.external_reference,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
      lines: lines.map((line) => ({
        id: encodePublicId('stl', line.id),
        variant_id: encodePublicId('var', line.variant_id),
        sku: line.sku,
        name: line.name,
        quantity: line.quantity,
        quantity_received: line.quantity_received,
        quantity_damaged: line.quantity_damaged,
        quantity_lost: line.quantity_lost,
        quantity_remaining: remainingOf(line),
        note: line.note,
        sort: line.sort,
      })),
    };
  }

  /** The transfer of `ref` (public id or number), locked for the rest of the request. */
  async function load(ref: string, lock = true): Promise<Transfer> {
    const id = decodePublicId('stt', ref);
    const where =
      id === undefined
        ? sql`${schema.stockTransfer.number} = ${ref}`
        : sql`${schema.stockTransfer.id} = ${id}`;
    const query = db.select().from(schema.stockTransfer).where(where).limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  async function nextNumber(environmentId: string): Promise<string> {
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`stock_transfer:${environmentId}`}))`,
    );
    const [row] = (
      await db.execute<{ next: number }>(sql`
        select coalesce(max(substring(number from '^TR-(\\d+)$')::int), 0) + 1 as next
        from stock_transfer`)
    ).rows;
    return `TR-${String(row?.next ?? 1).padStart(5, '0')}`;
  }

  async function activeWarehouse(context: OperationContext, ref: string, field: string) {
    const row = await findWarehouse(environmentOf(context).id, ref, { field });
    if (!row.is_active) throw inventoryError('INACTIVE_WAREHOUSE', field);
    return row;
  }

  type LineInput = {
    variant_id?: string | undefined;
    sku?: string | undefined;
    quantity: number;
    note?: string | null | undefined;
  };

  async function variantOf(context: OperationContext, line: LineInput, field: string) {
    const ref = line.variant_id ?? (line.sku === undefined ? undefined : `sku:${line.sku}`);
    if (ref === undefined) throw new ApiError({ code: 'REQUIRED', field: `${field}.variant_id` });
    return findVariant(environmentOf(context).id, ref, { field: `${field}.variant_id` });
  }

  async function recount(transferId: string): Promise<Transfer> {
    const [row] = (
      await db.execute<{ id: string }>(sql`
        update stock_transfer t set
          total_quantity = coalesce(s.quantity, 0), total_received = coalesce(s.received, 0),
          total_damaged = coalesce(s.damaged, 0), total_lost = coalesce(s.lost, 0),
          version = t.version + 1, updated_at = now()
        from (select sum(quantity)::int as quantity, sum(quantity_received)::int as received,
                     sum(quantity_damaged)::int as damaged, sum(quantity_lost)::int as lost
              from stock_transfer_line where transfer_id = ${transferId}) s
        where t.id = ${transferId}
        returning t.id`)
    ).rows;
    if (!row) throw notFound('id');
    return load(stt(transferId), false);
  }

  async function setStatus(row: Transfer, changes: Partial<Transfer>): Promise<Transfer> {
    const [updated] = await db
      .update(schema.stockTransfer)
      .set({ ...changes, version: sql`${schema.stockTransfer.version} + 1` })
      .where(sql`${schema.stockTransfer.id} = ${row.id}`)
      .returning();
    return updated ?? row;
  }

  function eventData(row: Transfer) {
    return {
      id: stt(row.id),
      number: row.number,
      status: row.status,
      source_warehouse_id: wh(row.source_warehouse_id),
      destination_warehouse_id: wh(row.destination_warehouse_id),
      total_quantity: row.total_quantity,
      total_received: row.total_received,
      total_damaged: row.total_damaged,
      total_lost: row.total_lost,
    };
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    before: Transfer | null,
    after: Transfer,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'stock_transfer', id: after.id, display: after.number },
      ...(before ? { before } : {}),
      after,
    });
  }

  /** Inserts or updates lines by variant (draft only). */
  async function upsertLines(
    context: OperationContext,
    transfer: Transfer,
    lines: readonly LineInput[],
    field: string,
    insertOnly: boolean,
  ): Promise<void> {
    const seen = new Set<string>();
    const existing = new Map((await linesOf(transfer.id)).map((line) => [line.variant_id, line]));
    let sort = existing.size;
    for (const [index, line] of lines.entries()) {
      const at = `${field}[${String(index)}]`;
      const variant = await variantOf(context, line, at);
      if (seen.has(variant.id) || (insertOnly && existing.has(variant.id))) {
        throw inventoryError('DUPLICATE_LINE', `${at}.variant_id`);
      }
      seen.add(variant.id);
      const current = existing.get(variant.id);
      if (current) {
        await db
          .update(schema.stockTransferLine)
          .set({
            quantity: line.quantity,
            ...(line.note === undefined ? {} : { note: line.note }),
          })
          .where(sql`${schema.stockTransferLine.id} = ${current.id}`);
      } else {
        await db.insert(schema.stockTransferLine).values({
          environment_id: transfer.environment_id,
          transfer_id: transfer.id,
          variant_id: variant.id,
          quantity: line.quantity,
          note: line.note ?? null,
          sort: sort++,
        });
      }
    }
  }

  /** draft → in_transit (BR-F10-56): every line needs on_hand − allocated − reserved ≥ quantity. */
  async function ship(context: OperationContext, transfer: Transfer): Promise<Transfer> {
    if (transfer.status !== 'draft') throw stateTransition(transfer.status, 'in_transit');
    const lines = await linesOf(transfer.id);
    if (lines.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'lines' });
    const actor = context.principal.actor;
    const stockIds = new Map<string, { source: string; destination: string }>();
    for (const line of lines) {
      stockIds.set(line.id, {
        source: await ensureStockRow(
          transfer.environment_id,
          line.variant_id,
          transfer.source_warehouse_id,
          actor,
        ),
        destination: await ensureStockRow(
          transfer.environment_id,
          line.variant_id,
          transfer.destination_warehouse_id,
          actor,
        ),
      });
    }
    const locked = await lockStock(
      [...stockIds.values()].flatMap((ids) => [ids.source, ids.destination]),
    );
    const short: { line_id: string; sku: string | null; requested: number; available: number }[] =
      [];
    for (const line of lines) {
      const source = locked.get(stockIds.get(line.id)?.source ?? '');
      const available = source
        ? source.quantity_on_hand - source.quantity_allocated - source.quantity_reserved
        : 0;
      if (available < line.quantity) {
        short.push({
          line_id: encodePublicId('stl', line.id),
          sku: line.sku,
          requested: line.quantity,
          available: Math.max(available, 0),
        });
      }
    }
    if (short.length > 0) {
      throw inventoryError('TRANSFER_INSUFFICIENT_STOCK', 'lines', { lines: short });
    }
    const changes = new StockChangeSet(context);
    const reference = { type: 'transfer' as const, id: transfer.id, number: transfer.number };
    for (const line of lines) {
      const ids = stockIds.get(line.id);
      if (!ids) continue;
      const source = locked.get(ids.source);
      await changes.apply({
        stockId: ids.source,
        reason: 'transfer_out',
        onHandDelta: -line.quantity,
        reference,
      });
      await changes.apply({
        stockId: ids.destination,
        reason: 'transfer_in_transit',
        incomingDelta: line.quantity,
        reference,
      });
      await db
        .update(schema.stockTransferLine)
        .set({
          unit_cost_amount: source?.unit_cost_amount ?? null,
          cost_currency: source?.cost_currency ?? null,
        })
        .where(sql`${schema.stockTransferLine.id} = ${line.id}`);
    }
    await changes.finish();
    const shipped = await setStatus(transfer, { status: 'in_transit', shipped_at: new Date() });
    await emit(context, 'inventory.transfer.shipped', shipped.id, eventData(shipped));
    return shipped;
  }

  async function destinationStock(transfer: Transfer, line: Line, context: OperationContext) {
    return ensureStockRow(
      transfer.environment_id,
      line.variant_id,
      transfer.destination_warehouse_id,
      context.principal.actor,
    );
  }

  async function receive(
    context: OperationContext,
    transfer: Transfer,
    items: readonly {
      lineId: string;
      received: number;
      damaged: number;
      note?: string;
      field: string;
    }[],
  ): Promise<Transfer> {
    if (transfer.status !== 'in_transit' && transfer.status !== 'partially_received') {
      throw stateTransition(transfer.status, 'received');
    }
    const lines = new Map((await linesOf(transfer.id)).map((line) => [line.id, line]));
    const planned = new Map<string, { line: Line; received: number; damaged: number }>();
    for (const item of items) {
      const line = lines.get(item.lineId);
      if (!line) throw notFound(item.field);
      const entry = planned.get(line.id) ?? { line, received: 0, damaged: 0 };
      entry.received += item.received;
      entry.damaged += item.damaged;
      if (entry.received + entry.damaged > remainingOf(line)) {
        throw inventoryError('RECEIVE_EXCEEDS_REMAINING', item.field, {
          remaining: remainingOf(line),
        });
      }
      planned.set(line.id, entry);
    }
    const changes = new StockChangeSet(context);
    const reference = { type: 'transfer' as const, id: transfer.id, number: transfer.number };
    const receivedItems = [];
    for (const { line, received, damaged } of planned.values()) {
      if (received === 0 && damaged === 0) continue;
      const stockId = await destinationStock(transfer, line, context);
      if (received > 0) {
        await changes.apply({
          stockId,
          reason: 'transfer_in',
          onHandDelta: received,
          incomingDelta: -received,
          reference,
          ...(line.unit_cost_amount !== null && line.cost_currency !== null
            ? { unitCost: { amount: line.unit_cost_amount, currency: line.cost_currency } }
            : {}),
        });
      }
      if (damaged > 0) {
        await changes.apply({
          stockId,
          reason: 'transfer_loss',
          incomingDelta: -damaged,
          reference,
        });
      }
      await db
        .update(schema.stockTransferLine)
        .set({
          quantity_received: line.quantity_received + received,
          quantity_damaged: line.quantity_damaged + damaged,
        })
        .where(sql`${schema.stockTransferLine.id} = ${line.id}`);
      receivedItems.push({
        line_id: encodePublicId('stl', line.id),
        variant_id: encodePublicId('var', line.variant_id),
        received,
        damaged,
      });
    }
    await changes.finish();
    let updated = await recount(transfer.id);
    const complete =
      updated.total_received + updated.total_damaged + updated.total_lost >= updated.total_quantity;
    updated = await setStatus(
      updated,
      complete ? { status: 'received', received_at: new Date() } : { status: 'partially_received' },
    );
    await emit(context, 'inventory.transfer.received', updated.id, {
      ...eventData(updated),
      is_complete: complete,
      received_items: receivedItems,
    });
    return updated;
  }

  // -------------------------------------------------------------------------------------------

  const list = (async (input, context) => {
    const resolved = resolveList(input, LIST_SPEC);
    const environment = environmentOf(context);
    const source = input.source_warehouse_id
      ? (
          await findWarehouse(environment.id, input.source_warehouse_id, {
            field: 'source_warehouse_id',
          })
        ).id
      : undefined;
    const destination = input.destination_warehouse_id
      ? (
          await findWarehouse(environment.id, input.destination_warehouse_id, {
            field: 'destination_warehouse_id',
          })
        ).id
      : undefined;
    const variant = input.variant_id
      ? (await findVariant(environment.id, input.variant_id, { field: 'variant_id' })).id
      : undefined;
    const like = resolved.search ? `%${escapeLike(resolved.search)}%` : undefined;
    const cursorQuery = {
      op: 'stock_transfer.list',
      filter: {
        status: input.status ?? null,
        source: source ?? null,
        destination: destination ?? null,
        variant: variant ?? null,
        search: resolved.search ?? null,
        filter: input.filter ?? null,
      },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const base = sql`
      from stock_transfer t
      where ${predicateToSql(resolved.filter, FILTERS)}
        ${input.status ? sql`and t.status = ${input.status}` : sql``}
        ${source ? sql`and t.source_warehouse_id = ${source}` : sql``}
        ${destination ? sql`and t.destination_warehouse_id = ${destination}` : sql``}
        ${variant ? sql`and exists (select 1 from stock_transfer_line l where l.transfer_id = t.id and l.variant_id = ${variant})` : sql``}
        ${
          like
            ? sql`and (t.number ilike ${like} or t.tracking_number ilike ${like} or exists (
                select 1 from stock_transfer_line l join product_variant v on v.id = l.variant_id
                where l.transfer_id = t.id and v.sku::text ilike ${like}))`
            : sql``
        }`;
    const found = await db.execute<{ id: string; created_at: Date; number: string }>(sql`
      select t.id, t.created_at, t.number ${base}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, SORT)}` : sql``}
      order by ${orderBy(resolved.sort, SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: StockTransfer[] = [];
    for (const row of page.items) items.push(await present(await load(stt(row.id), false)));
    return {
      items,
      page_info: page.page_info,
      ...(resolved.includeTotal ? { total_count: await countOf(base) } : {}),
    };
  }) satisfies OperationHandler<typeof stockTransferList>;

  const get = (async (input) => present(await load(input.id, false))) satisfies OperationHandler<
    typeof stockTransferGet
  >;

  const create = (async (input, context) => {
    const environment = environmentOf(context);
    const source = await activeWarehouse(context, input.source_warehouse_id, 'source_warehouse_id');
    const destination = await activeWarehouse(
      context,
      input.destination_warehouse_id,
      'destination_warehouse_id',
    );
    if (source.id === destination.id) {
      throw inventoryError('SAME_WAREHOUSE', 'destination_warehouse_id');
    }
    const [row] = await db
      .insert(schema.stockTransfer)
      .values({
        environment_id: environment.id,
        number: await nextNumber(environment.id),
        source_warehouse_id: source.id,
        destination_warehouse_id: destination.id,
        expected_arrival_on: input.expected_arrival_on ?? null,
        carrier: input.carrier ?? null,
        tracking_number: input.tracking_number ?? null,
        tracking_url: input.tracking_url ?? null,
        note: input.note ?? null,
        external_reference: input.external_reference ?? null,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await upsertLines(context, row, input.lines, 'lines', true);
    let transfer = await recount(row.id);
    await emit(context, 'inventory.transfer.created', transfer.id, eventData(transfer));
    await audit(context, 'stock_transfer.create', 'create', null, transfer);
    if (input.ship_now) transfer = await ship(context, transfer);
    return present(transfer);
  }) satisfies OperationHandler<typeof stockTransferCreate>;

  const update = (async (input, context) => {
    const before = await load(input.id);
    if (input.expected_version !== undefined && input.expected_version !== before.version) {
      throw new ApiError({
        code: 'CONFLICT',
        field: 'expected_version',
        details: { current_version: before.version },
      });
    }
    if (before.status === 'received' || before.status === 'cancelled') {
      throw stateTransition(before.status, before.status);
    }
    const touchesLines = (input.lines_upsert?.length ?? 0) + (input.lines_delete?.length ?? 0) > 0;
    if (touchesLines && before.status !== 'draft') throw stateTransition(before.status, 'draft');
    const header: Partial<Transfer> = {};
    for (const key of [
      'expected_arrival_on',
      'carrier',
      'tracking_number',
      'tracking_url',
      'note',
      'external_reference',
    ] as const) {
      const value = input[key];
      if (value !== undefined) header[key] = value;
    }
    if (Object.keys(header).length > 0) {
      await db
        .update(schema.stockTransfer)
        .set(header)
        .where(sql`${schema.stockTransfer.id} = ${before.id}`);
    }
    if (input.lines_upsert) {
      await upsertLines(context, before, input.lines_upsert, 'lines_upsert', false);
    }
    for (const [index, ref] of (input.lines_delete ?? []).entries()) {
      const id = decodePublicId('stl', ref);
      const deleted = id
        ? await db
            .delete(schema.stockTransferLine)
            .where(
              sql`${schema.stockTransferLine.id} = ${id} and ${schema.stockTransferLine.transfer_id} = ${before.id}`,
            )
            .returning({ id: schema.stockTransferLine.id })
        : [];
      if (deleted.length === 0) throw notFound(`lines_delete[${String(index)}]`);
    }
    const after = await recount(before.id);
    await emit(context, 'inventory.transfer.updated', after.id, eventData(after));
    await audit(context, 'stock_transfer.update', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stockTransferUpdate>;

  const shipHandler = (async (input, context) => {
    let transfer = await load(input.id);
    if (input.carrier !== undefined || input.tracking_number !== undefined) {
      transfer = await setStatus(transfer, {
        ...(input.carrier === undefined ? {} : { carrier: input.carrier }),
        ...(input.tracking_number === undefined ? {} : { tracking_number: input.tracking_number }),
      });
    }
    const shipped = await ship(context, transfer);
    await audit(context, 'stock_transfer.ship', 'update', transfer, shipped);
    return present(shipped);
  }) satisfies OperationHandler<typeof stockTransferShip>;

  const receiveHandler = (async (input, context) => {
    const transfer = await load(input.id);
    const items = input.items.map((item, index) => {
      const field = `items[${String(index)}].line_id`;
      const lineId = decodePublicId('stl', item.line_id);
      if (lineId === undefined) throw notFound(field);
      return {
        lineId,
        received: item.received,
        damaged: item.damaged ?? 0,
        field,
        ...(item.note === undefined ? {} : { note: item.note }),
      };
    });
    const received = await receive(context, transfer, items);
    await audit(context, 'stock_transfer.receive', 'update', transfer, received);
    return present(received);
  }) satisfies OperationHandler<typeof stockTransferReceive>;

  const receiveAll = (async (input, context) => {
    const transfer = await load(input.id);
    const items = (await linesOf(transfer.id))
      .filter((line) => remainingOf(line) > 0)
      .map((line) => ({
        lineId: line.id,
        received: remainingOf(line),
        damaged: 0,
        field: 'id',
      }));
    const received = await receive(context, transfer, items);
    await audit(context, 'stock_transfer.receive_all', 'update', transfer, received);
    return present(received);
  }) satisfies OperationHandler<typeof stockTransferReceiveAll>;

  const close = (async (input, context) => {
    const transfer = await load(input.id);
    if (transfer.status !== 'partially_received') {
      throw stateTransition(transfer.status, 'received');
    }
    const changes = new StockChangeSet(context);
    const reference = { type: 'transfer' as const, id: transfer.id, number: transfer.number };
    for (const line of await linesOf(transfer.id)) {
      const lost = remainingOf(line);
      if (lost <= 0) continue;
      await changes.apply({
        stockId: await destinationStock(transfer, line, context),
        reason: 'transfer_loss',
        incomingDelta: -lost,
        reference,
      });
      await db
        .update(schema.stockTransferLine)
        .set({ quantity_lost: line.quantity_lost + lost })
        .where(sql`${schema.stockTransferLine.id} = ${line.id}`);
    }
    await changes.finish();
    let closed = await recount(transfer.id);
    closed = await setStatus(closed, {
      status: 'received',
      received_at: new Date(),
      ...(input.note === undefined ? {} : { note: input.note }),
    });
    await emit(context, 'inventory.transfer.closed', closed.id, eventData(closed));
    await audit(context, 'stock_transfer.close', 'update', transfer, closed);
    return present(closed);
  }) satisfies OperationHandler<typeof stockTransferClose>;

  const cancel = (async (input, context) => {
    const transfer = await load(input.id);
    if (transfer.status === 'partially_received') {
      throw inventoryError('TRANSFER_PARTIALLY_RECEIVED', 'id');
    }
    if (transfer.status !== 'draft' && transfer.status !== 'in_transit') {
      throw stateTransition(transfer.status, 'cancelled');
    }
    if (transfer.status === 'in_transit') {
      if (transfer.total_received > 0 || transfer.total_damaged > 0) {
        throw inventoryError('TRANSFER_PARTIALLY_RECEIVED', 'id');
      }
      const changes = new StockChangeSet(context);
      const reference = { type: 'transfer' as const, id: transfer.id, number: transfer.number };
      const actor = context.principal.actor;
      for (const line of await linesOf(transfer.id)) {
        await changes.apply({
          stockId: await ensureStockRow(
            transfer.environment_id,
            line.variant_id,
            transfer.source_warehouse_id,
            actor,
          ),
          reason: 'transfer_cancel',
          onHandDelta: line.quantity,
          reference,
        });
        await changes.apply({
          stockId: await destinationStock(transfer, line, context),
          reason: 'transfer_cancel',
          incomingDelta: -line.quantity,
          reference,
        });
      }
      await changes.finish();
    }
    const cancelled = await setStatus(transfer, {
      status: 'cancelled',
      cancelled_at: new Date(),
      ...(input.reason === undefined ? {} : { note: input.reason }),
    });
    await emit(context, 'inventory.transfer.cancelled', cancelled.id, eventData(cancelled));
    await audit(context, 'stock_transfer.cancel', 'update', transfer, cancelled);
    return present(cancelled);
  }) satisfies OperationHandler<typeof stockTransferCancel>;

  return {
    list,
    get,
    create,
    update,
    ship: shipHandler,
    receive: receiveHandler,
    receiveAll,
    close,
    cancel,
  };
}
