import {
  ApiError,
  decodePublicId,
  encodePublicId,
  inventoryError,
  MAX_STOCKTAKE_LINES,
  resolveList,
  type ListSpec,
  type Stocktake,
  type StocktakeDetail,
  type stocktakeCancel,
  type stocktakeComplete,
  type stocktakeCreate,
  type stocktakeGet,
  type stocktakeList,
  type stocktakePreviewVariances,
  type stocktakeRecordCounts,
  type stocktakeReopen,
  type stocktakeRequestRecount,
  type stocktakeStart,
  type stocktakeSubmit,
  type stocktakeUpdate,
} from '@commerce/contracts';
import { db, newId, schema, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import { StockChangeSet, toScaled } from './ledger.js';
import { countOf } from './list-count.js';
import type { InventoryDependencies } from './ports.js';
import { findReason } from './reasons.js';
import { ensureStockRow, lockStock } from './stock-locks.js';

// F10 §5.12–5.13, §7.2, §8.10, §9.4 stocktakes (slice F10.10). Variances are posted through the
// ledger as `stocktake` movements; completion compares each count with the snapshot plus the
// movements between the snapshot and the moment the line was counted (§8.10).

type Take = schema.StocktakeRow;
type Line = schema.StocktakeLineRow & { sku: string | null; name: string };
type Scope = schema.StocktakeScope;

const stc = (id: string) => encodePublicId('stc', id);
const scl = (id: string) => encodePublicId('scl', id);
const iso = (value: Date | null) => (value ? new Date(value).toISOString() : null);
const SORT: SortColumns = { id: sql`t.id`, created_at: sql`t.created_at` };
const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'in'],
    warehouse_id: ['eq', 'in'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    started_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    completed_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const FILTERS: FilterColumns = {
  id: { expr: sql`t.id`, type: 'uuid', prefix: 'stc' },
  created_at: { expr: sql`t.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`t.updated_at`, type: 'timestamp' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  status: { expr: sql`t.status`, type: 'text' },
  warehouse_id: { expr: sql`t.warehouse_id`, type: 'uuid', prefix: 'wh' },
  started_at: { expr: sql`t.started_at`, type: 'timestamp' },
  completed_at: { expr: sql`t.completed_at`, type: 'timestamp' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

function stateTransition(from: string, to: string): ApiError {
  return new ApiError({ code: 'STATE_TRANSITION', field: 'status', details: { from, to } });
}

/** A signed 4-decimal amount from scaled units. */
function signedAmount(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / 10_000n).toString();
  const fraction = (abs % 10_000n).toString().padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

export function stocktakeHandlers(deps: InventoryDependencies) {
  const canSeeExpected = (context: OperationContext) =>
    context.principal.permissions.has('inventory:stocktake_approve');

  function present(row: Take): Stocktake {
    return {
      id: stc(row.id),
      number: row.number,
      name: row.name,
      warehouse_id: encodePublicId('wh', row.warehouse_id),
      status: row.status,
      scope: {
        ...row.scope,
        ...(row.scope.variant_ids
          ? { variant_ids: row.scope.variant_ids.map((id) => encodePublicId('var', id)) }
          : {}),
        ...(row.scope.product_type_ids
          ? { product_type_ids: row.scope.product_type_ids.map((id) => encodePublicId('pty', id)) }
          : {}),
      },
      is_blind: row.is_blind,
      include_zero_stock: row.include_zero_stock,
      snapshot_at: iso(row.snapshot_at),
      started_at: iso(row.started_at),
      submitted_at: iso(row.submitted_at),
      completed_at: iso(row.completed_at),
      cancelled_at: iso(row.cancelled_at),
      note: row.note,
      line_count: row.line_count,
      counted_line_count: row.counted_line_count,
      variance_units_net: row.variance_units_net,
      variance_units_abs: row.variance_units_abs,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  async function linesOf(id: string): Promise<Line[]> {
    const found = await db.execute<Line>(sql`
      select l.*, v.sku::text as sku, concat_ws(' · ', p.name, v.name) as name
      from stocktake_line l
      join product_variant v on v.id = l.variant_id
      join product p on p.id = v.product_id
      where l.stocktake_id = ${id}
      order by l.bin_location nulls last, v.sku, l.id`);
    return found.rows;
  }

  async function detail(
    row: Take,
    context: OperationContext,
    preview?: Map<string, { system: number; adjustment: number }>,
  ): Promise<StocktakeDetail> {
    const hide = row.is_blind && !canSeeExpected(context);
    return {
      ...present(row),
      lines: (await linesOf(row.id)).map((line) => {
        const previewed = preview?.get(line.id);
        return {
          id: scl(line.id),
          variant_id: encodePublicId('var', line.variant_id),
          sku: line.sku,
          name: line.name,
          bin_location: line.bin_location,
          expected_quantity: hide ? null : line.expected_quantity,
          counted_quantity: line.counted_quantity,
          counted_at: iso(line.counted_at),
          system_quantity_at_count: previewed?.system ?? line.system_quantity_at_count,
          adjustment_quantity: previewed?.adjustment ?? line.adjustment_quantity,
          status: line.status,
          is_added: line.is_added,
          note: line.note,
        };
      }),
    };
  }

  async function load(ref: string, lock = true): Promise<Take> {
    const id = decodePublicId('stc', ref);
    const where =
      id === undefined
        ? sql`${schema.stocktake.number} = ${ref}`
        : sql`${schema.stocktake.id} = ${id}`;
    const query = db.select().from(schema.stocktake).where(where).limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  async function nextNumber(environmentId: string): Promise<string> {
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`stocktake:${environmentId}`}))`);
    const [row] = (
      await db.execute<{ next: number }>(sql`
        select coalesce(max(substring(number from '^ST-(\\d+)$')::int), 0) + 1 as next
        from stocktake`)
    ).rows;
    return `ST-${String(row?.next ?? 1).padStart(5, '0')}`;
  }

  async function update(row: Take, changes: Partial<Take>): Promise<Take> {
    const [updated] = await db
      .update(schema.stocktake)
      .set({ ...changes, version: sql`${schema.stocktake.version} + 1` })
      .where(sql`${schema.stocktake.id} = ${row.id}`)
      .returning();
    return updated ?? row;
  }

  async function recount(row: Take, changes: Partial<Take> = {}): Promise<Take> {
    const [counts] = (
      await db.execute<{ lines: number; counted: number }>(sql`
        select count(*)::int as lines,
               count(*) filter (where status in ('counted', 'accepted'))::int as counted
        from stocktake_line where stocktake_id = ${row.id}`)
    ).rows;
    return update(row, {
      ...changes,
      line_count: counts?.lines ?? 0,
      counted_line_count: counts?.counted ?? 0,
    });
  }

  function eventData(row: Take) {
    return {
      id: stc(row.id),
      number: row.number,
      name: row.name,
      warehouse_id: encodePublicId('wh', row.warehouse_id),
      status: row.status,
      line_count: row.line_count,
      counted_line_count: row.counted_line_count,
      variance_units_net: row.variance_units_net,
      variance_units_abs: row.variance_units_abs,
    };
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    before: Take | null,
    after: Take,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'stocktake', id: after.id, display: after.number },
      ...(before ? { before } : {}),
      after,
    });
  }

  /** The scope as stored: ids decoded, validated against the environment. */
  type ScopeInput = {
    type: 'full' | 'partial';
    bin_prefixes?: string[] | undefined;
    variant_ids?: string[] | undefined;
    product_type_ids?: string[] | undefined;
    only_with_movements_since?: string | null | undefined;
  };

  async function cleanScope(
    context: OperationContext,
    scope: ScopeInput | undefined,
  ): Promise<Scope> {
    if (!scope) return { type: 'full' };
    const environment = environmentOf(context);
    const variantIds: string[] = [];
    for (const [index, ref] of (scope.variant_ids ?? []).entries()) {
      variantIds.push(
        (await findVariant(environment.id, ref, { field: `scope.variant_ids[${String(index)}]` }))
          .id,
      );
    }
    const typeIds = (scope.product_type_ids ?? []).map((ref, index) => {
      const id = decodePublicId('pty', ref);
      if (id === undefined) throw notFound(`scope.product_type_ids[${String(index)}]`);
      return id;
    });
    return {
      type: scope.type,
      ...(scope.bin_prefixes?.length ? { bin_prefixes: scope.bin_prefixes } : {}),
      ...(variantIds.length ? { variant_ids: variantIds } : {}),
      ...(typeIds.length ? { product_type_ids: typeIds } : {}),
      ...(scope.only_with_movements_since
        ? { only_with_movements_since: scope.only_with_movements_since }
        : {}),
    };
  }

  /** The stock rows of the scope (§5.12.1): full, or the union of the partial selectors. */
  function scopeWhere(row: Take): SQL {
    const scope = row.scope;
    const parts: SQL[] = [sql`s.warehouse_id = ${row.warehouse_id}`];
    if (!row.include_zero_stock) parts.push(sql`s.quantity_on_hand <> 0`);
    if (scope.only_with_movements_since) {
      parts.push(sql`s.last_movement_at >= ${scope.only_with_movements_since}`);
    }
    if (scope.type === 'partial') {
      const any: SQL[] = [];
      for (const prefix of scope.bin_prefixes ?? []) {
        any.push(sql`s.bin_location like ${`${prefix.replace(/[\\%_]/g, '\\$&')}%`}`);
      }
      if (scope.variant_ids?.length) {
        any.push(
          sql`s.variant_id in (${sql.join(
            scope.variant_ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      }
      if (scope.product_type_ids?.length) {
        any.push(
          sql`p.product_type_id in (${sql.join(
            scope.product_type_ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      }
      parts.push(any.length ? sql`(${sql.join(any, sql` or `)})` : sql`false`);
    }
    return sql.join(parts, sql` and `);
  }

  async function scopeCount(row: Take): Promise<number> {
    const [found] = (
      await db.execute<{ n: number }>(sql`
        select count(*)::int as n from stock s
        join product_variant v on v.id = s.variant_id and v.deleted_at is null
        join product p on p.id = v.product_id
        where ${scopeWhere(row)}`)
    ).rows;
    return found?.n ?? 0;
  }

  /** Σ on_hand_delta of the row after `from` up to `to`, without stocktake postings (§8.10). */
  async function movesBetween(stockId: string, from: Date, to: Date): Promise<number> {
    const [found] = (
      await db.execute<{ delta: number }>(sql`
        select coalesce(sum(on_hand_delta), 0)::int as delta from stock_movement
        where stock_id = ${stockId} and occurred_at > ${from} and occurred_at <= ${to}
          and reason <> 'stocktake'`)
    ).rows;
    return found?.delta ?? 0;
  }

  async function variantFor(
    context: OperationContext,
    count: { variant_id?: string | undefined; sku?: string | undefined },
    field: string,
  ): Promise<string> {
    const environment = environmentOf(context);
    if (count.variant_id !== undefined) {
      return (await findVariant(environment.id, count.variant_id, { field: `${field}.variant_id` }))
        .id;
    }
    if (count.sku === undefined) throw new ApiError({ code: 'REQUIRED', field: `${field}.sku` });
    const found = await db.execute<{ id: string }>(sql`
      select id from product_variant where sku = ${count.sku} and deleted_at is null limit 1`);
    const id = found.rows[0]?.id;
    if (id === undefined) throw inventoryError('UNKNOWN_SKU', `${field}.sku`);
    return id;
  }

  type Plan = { line: Line; counted: number; at: Date; stockId: string; system: number };

  /** What completion posts now for the lines it would post (§8.10). */
  async function planOf(take: Take, policy: 'skip' | 'zero' | undefined, now: Date) {
    const plans: Plan[] = [];
    const snapshot = take.snapshot_at ?? now;
    for (const line of await linesOf(take.id)) {
      const counted = line.status === 'counted' || line.status === 'accepted';
      const uncounted = line.status === 'pending' || line.status === 'recount_requested';
      if (!counted && !(uncounted && policy === 'zero')) continue;
      const at = counted && line.counted_at ? new Date(line.counted_at) : now;
      const stockId =
        line.stock_id ??
        (await ensureStockRow(take.environment_id, line.variant_id, take.warehouse_id, {
          type: 'system',
          id: null,
        }));
      const system = line.expected_quantity + (await movesBetween(stockId, snapshot, at));
      plans.push({
        line,
        counted: counted ? (line.counted_quantity ?? 0) : 0,
        at,
        stockId,
        system,
      });
    }
    return plans;
  }

  // -------------------------------------------------------------------------------------------

  const list = (async (input, context) => {
    const resolved = resolveList(input, LIST_SPEC);
    const like = resolved.search ? `%${escapeLike(resolved.search)}%` : undefined;
    const warehouseId = input.warehouse_id
      ? (
          await findWarehouse(environmentOf(context).id, input.warehouse_id, {
            field: 'warehouse_id',
          })
        ).id
      : undefined;
    const cursorQuery = {
      op: 'stocktake.list',
      filter: {
        warehouse: warehouseId ?? null,
        status: input.status ?? null,
        search: resolved.search ?? null,
        filter: input.filter ?? null,
      },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const base = sql`
      from stocktake t
      where ${predicateToSql(resolved.filter, FILTERS)}
        ${warehouseId ? sql`and t.warehouse_id = ${warehouseId}` : sql``}
        ${input.status ? sql`and t.status = ${input.status}` : sql``}
        ${like ? sql`and (t.number ilike ${like} or t.name ilike ${like})` : sql``}`;
    const found = await db.execute<{ id: string; created_at: Date }>(sql`
      select t.id, t.created_at ${base}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, SORT)}` : sql``}
      order by ${orderBy(resolved.sort, SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: Stocktake[] = [];
    for (const row of page.items) items.push(present(await load(stc(row.id), false)));
    return {
      items,
      page_info: page.page_info,
      ...(resolved.includeTotal ? { total_count: await countOf(base) } : {}),
    };
  }) satisfies OperationHandler<typeof stocktakeList>;

  const get = (async (input, context) =>
    detail(await load(input.id, false), context)) satisfies OperationHandler<typeof stocktakeGet>;

  const create = (async (input, context) => {
    const environment = environmentOf(context);
    const warehouse = await findWarehouse(environment.id, input.warehouse_id, {
      field: 'warehouse_id',
    });
    if (!warehouse.is_active) throw inventoryError('INACTIVE_WAREHOUSE', 'warehouse_id');
    const [row] = await db
      .insert(schema.stocktake)
      .values({
        environment_id: environment.id,
        number: await nextNumber(environment.id),
        name: input.name,
        warehouse_id: warehouse.id,
        scope: await cleanScope(context, input.scope),
        is_blind: input.is_blind ?? true,
        include_zero_stock: input.include_zero_stock ?? false,
        note: input.note ?? null,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await emit(context, 'inventory.stocktake.created', row.id, eventData(row));
    await audit(context, 'stocktake.create', 'create', null, row);
    return { ...present(row), estimated_line_count: await scopeCount(row) };
  }) satisfies OperationHandler<typeof stocktakeCreate>;

  const updateHandler = (async (input, context) => {
    const before = await load(input.id);
    if (before.status !== 'draft') throw stateTransition(before.status, 'draft');
    const after = await update(before, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.scope === undefined ? {} : { scope: await cleanScope(context, input.scope) }),
      ...(input.is_blind === undefined ? {} : { is_blind: input.is_blind }),
      ...(input.include_zero_stock === undefined
        ? {}
        : { include_zero_stock: input.include_zero_stock }),
      ...(input.note === undefined ? {} : { note: input.note }),
    });
    await audit(context, 'stocktake.update', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stocktakeUpdate>;

  const start = (async (input, context) => {
    const before = await load(input.id);
    if (before.status !== 'draft') throw stateTransition(before.status, 'counting');
    // BR-F10-62: one open stocktake per stock row in the warehouse.
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`stocktake_wh:${before.warehouse_id}`}))`,
    );
    const total = await scopeCount(before);
    if (total === 0) throw inventoryError('STOCKTAKE_EMPTY', 'scope');
    if (total > MAX_STOCKTAKE_LINES) {
      throw inventoryError('STOCKTAKE_TOO_LARGE', 'scope', { line_count: total });
    }
    const [conflict] = (
      await db.execute<{ id: string }>(sql`
        select t.id from stocktake t join stocktake_line l on l.stocktake_id = t.id
        where t.warehouse_id = ${before.warehouse_id} and t.status in ('counting', 'review')
          and t.id <> ${before.id}
          and l.stock_id in (
            select s.id from stock s
            join product_variant v on v.id = s.variant_id and v.deleted_at is null
            join product p on p.id = v.product_id
            where ${scopeWhere(before)})
        limit 1`)
    ).rows;
    if (conflict) {
      throw inventoryError('STOCKTAKE_SCOPE_CONFLICT', 'id', {
        other_stocktake_id: stc(conflict.id),
      });
    }
    const snapshot = new Date();
    const rows = await db.execute<{
      environment_id: string;
      variant_id: string;
      id: string;
      bin_location: string | null;
      quantity_on_hand: number;
    }>(sql`
      select s.environment_id, s.variant_id, s.id, s.bin_location, s.quantity_on_hand
      from stock s
      join product_variant v on v.id = s.variant_id and v.deleted_at is null
      join product p on p.id = v.product_id
      where ${scopeWhere(before)}`);
    for (let offset = 0; offset < rows.rows.length; offset += 1000) {
      await db.insert(schema.stocktakeLine).values(
        rows.rows.slice(offset, offset + 1000).map((row) => ({
          id: newId(),
          environment_id: row.environment_id,
          stocktake_id: before.id,
          variant_id: row.variant_id,
          stock_id: row.id,
          bin_location: row.bin_location,
          expected_quantity: row.quantity_on_hand,
        })),
      );
    }
    const after = await recount(before, {
      status: 'counting',
      snapshot_at: snapshot,
      started_at: snapshot,
    });
    await emit(context, 'inventory.stocktake.started', after.id, eventData(after));
    await audit(context, 'stocktake.start', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stocktakeStart>;

  const recordCounts = (async (input, context) => {
    const take = await load(input.id);
    if (take.status !== 'counting') throw stateTransition(take.status, 'counting');
    const actor = context.principal.actor;
    const now = new Date();
    for (const [index, count] of input.counts.entries()) {
      const field = `counts[${String(index)}]`;
      const variantId = await variantFor(context, count, field);
      const [line] = await db
        .select()
        .from(schema.stocktakeLine)
        .where(
          sql`${schema.stocktakeLine.stocktake_id} = ${take.id} and ${schema.stocktakeLine.variant_id} = ${variantId}`,
        )
        .limit(1)
        .for('update');
      if (!line) {
        if (!input.add_if_missing) throw inventoryError('NOT_IN_SCOPE', `${field}.variant_id`);
        // A found item (§8.10 add_line): its expected quantity is the on-hand at the snapshot.
        const [stock] = (
          await db.execute<{ id: string; on_hand: number; bin: string | null }>(sql`
            select id, quantity_on_hand as on_hand, bin_location as bin from stock
            where variant_id = ${variantId} and warehouse_id = ${take.warehouse_id}`)
        ).rows;
        const expected = stock
          ? stock.on_hand - (await movesBetween(stock.id, take.snapshot_at ?? now, now))
          : 0;
        await db.insert(schema.stocktakeLine).values({
          id: newId(),
          environment_id: take.environment_id,
          stocktake_id: take.id,
          variant_id: variantId,
          stock_id: stock?.id ?? null,
          bin_location: stock?.bin ?? null,
          expected_quantity: expected,
          counted_quantity: count.counted_quantity,
          counted_at: now,
          counted_by_type: actor.type,
          counted_by_id: actor.id,
          status: 'counted',
          is_added: true,
          note: count.note ?? null,
        });
        continue;
      }
      const quantity =
        count.mode === 'add'
          ? (line.counted_quantity ?? 0) + count.counted_quantity
          : count.counted_quantity;
      const history =
        line.counted_quantity === null || count.mode === 'add'
          ? line.count_history
          : [
              ...line.count_history,
              {
                qty: line.counted_quantity,
                at: iso(line.counted_at) ?? now.toISOString(),
                by: line.counted_by_id,
              },
            ].slice(-20);
      await db
        .update(schema.stocktakeLine)
        .set({
          counted_quantity: quantity,
          counted_at: now,
          counted_by_type: actor.type,
          counted_by_id: actor.id,
          count_history: history,
          status: 'counted',
          ...(count.note === undefined ? {} : { note: count.note }),
        })
        .where(sql`${schema.stocktakeLine.id} = ${line.id}`);
    }
    return detail(await recount(take), context);
  }) satisfies OperationHandler<typeof stocktakeRecordCounts>;

  const requestRecount = (async (input, context) => {
    const take = await load(input.id);
    if (take.status !== 'counting' && take.status !== 'review') {
      throw stateTransition(take.status, 'counting');
    }
    for (const [index, ref] of input.line_ids.entries()) {
      const id = decodePublicId('scl', ref);
      const updated = id
        ? await db
            .update(schema.stocktakeLine)
            .set({ status: 'recount_requested' })
            .where(
              sql`${schema.stocktakeLine.id} = ${id} and ${schema.stocktakeLine.stocktake_id} = ${take.id}`,
            )
            .returning({ id: schema.stocktakeLine.id })
        : [];
      if (updated.length === 0) throw notFound(`line_ids[${String(index)}]`);
    }
    return detail(await recount(take), context);
  }) satisfies OperationHandler<typeof stocktakeRequestRecount>;

  const submit = (async (input, context) => {
    const before = await recount(await load(input.id));
    if (before.status !== 'counting') throw stateTransition(before.status, 'review');
    if (before.counted_line_count === 0) throw inventoryError('NOTHING_COUNTED', 'id');
    const after = await update(before, { status: 'review', submitted_at: new Date() });
    await emit(context, 'inventory.stocktake.submitted', after.id, eventData(after));
    await audit(context, 'stocktake.submit', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stocktakeSubmit>;

  const reopen = (async (input, context) => {
    const before = await load(input.id);
    if (before.status !== 'review') throw stateTransition(before.status, 'counting');
    const after = await update(before, { status: 'counting', submitted_at: null });
    await audit(context, 'stocktake.reopen', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stocktakeReopen>;

  const previewVariances = (async (input, context) => {
    const take = await load(input.id, false);
    const plans = await planOf(take, undefined, new Date());
    const preview = new Map(
      plans.map((plan) => [
        plan.line.id,
        { system: plan.system, adjustment: plan.counted - plan.system },
      ]),
    );
    return detail(take, context, preview);
  }) satisfies OperationHandler<typeof stocktakePreviewVariances>;

  const complete = (async (input, context) => {
    const before = await load(input.id);
    if (before.status !== 'review') throw stateTransition(before.status, 'completed');
    const lines = await linesOf(before.id);
    const pending = lines.filter(
      (line) => line.status === 'pending' || line.status === 'recount_requested',
    );
    if (pending.length > 0 && input.uncounted_policy === undefined) {
      throw inventoryError('PENDING_LINES', 'uncounted_policy', { pending: pending.length });
    }
    const now = new Date();
    const plans = await planOf(before, input.uncounted_policy, now);
    const locked = await lockStock(plans.map((plan) => plan.stockId));
    const reason = await findReason(before.environment_id, 'count_correction', 'id');
    const changes = new StockChangeSet(context);
    const batchId = newId();
    const reference = { type: 'stocktake' as const, id: before.id, number: before.number };
    let net = 0;
    let abs = 0;
    let value = 0n;
    let currency: string | null = null;
    for (const plan of plans) {
      const adjustment = plan.counted - plan.system;
      if (adjustment !== 0) {
        await changes.apply({
          stockId: plan.stockId,
          reason: 'stocktake',
          onHandDelta: adjustment,
          adjustmentReasonId: reason.id,
          reference,
          batchId,
        });
        const row = locked.get(plan.stockId);
        if (row?.unit_cost_amount) {
          value += BigInt(adjustment) * toScaled(row.unit_cost_amount);
          currency ??= row.cost_currency;
        }
      }
      net += adjustment;
      abs += Math.abs(adjustment);
      await db
        .update(schema.stock)
        .set({ last_counted_at: plan.at })
        .where(sql`${schema.stock.id} = ${plan.stockId}`);
      await db
        .update(schema.stocktakeLine)
        .set({
          stock_id: plan.stockId,
          counted_quantity: plan.counted,
          counted_at: plan.at,
          system_quantity_at_count: plan.system,
          adjustment_quantity: adjustment,
          status: 'accepted',
        })
        .where(sql`${schema.stocktakeLine.id} = ${plan.line.id}`);
    }
    if (input.uncounted_policy === 'skip') {
      await db.execute(sql`
        update stocktake_line set status = 'skipped'
        where stocktake_id = ${before.id} and status in ('pending', 'recount_requested')`);
    }
    await changes.finish();
    const after = await recount(before, {
      status: 'completed',
      completed_at: now,
      variance_units_net: net,
      variance_units_abs: abs,
      variance_value_amount: currency === null ? null : signedAmount(value),
      cost_currency: currency,
    });
    await emit(context, 'inventory.stocktake.completed', after.id, eventData(after));
    await audit(context, 'stocktake.complete', 'update', before, after);
    return { ...(await detail(after, context)), batch_id: batchId };
  }) satisfies OperationHandler<typeof stocktakeComplete>;

  const cancel = (async (input, context) => {
    const before = await load(input.id);
    if (before.status === 'completed' || before.status === 'cancelled') {
      throw stateTransition(before.status, 'cancelled');
    }
    const after = await update(before, { status: 'cancelled', cancelled_at: new Date() });
    await emit(context, 'inventory.stocktake.cancelled', after.id, eventData(after));
    await audit(context, 'stocktake.cancel', 'update', before, after);
    return present(after);
  }) satisfies OperationHandler<typeof stocktakeCancel>;

  return {
    list,
    get,
    create,
    update: updateHandler,
    start,
    recordCounts,
    requestRecount,
    submit,
    reopen,
    previewVariances,
    complete,
    cancel,
  };
}
