import {
  ApiError,
  assertExpectedVersion,
  encodePublicId,
  orderError,
  resolveList,
  type Return,
  type ReturnReason,
  type returnApprove,
  type returnCancel,
  type returnCancelMine,
  type returnEligibilityMine,
  type returnGetMine,
  type returnListMine,
  type returnRequestMine,
  type returnComplete,
  type returnCreate,
  type returnEligibility,
  type returnGet,
  type returnList,
  type returnMarkInTransit,
  type returnReasonCreate,
  type returnReasonDelete,
  type returnReasonList,
  type returnReasonUpdate,
  type returnReceive,
  type returnReject,
} from '@commerce/contracts';
import { and, db, eq, inArray, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { currencyDecimals, formatAmount, parseAmount, toNumeric } from '../payments/money.js';
import { allocateNumber } from './numbering.js';
import type { OrderDependencies } from './ports.js';
import { refundHandlers, ratioOf } from './refunds.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import { byToken, mine, sameEmail } from './storefront.handlers.js';
import {
  emitOrder,
  findOrder,
  invalid,
  iso,
  notFound,
  ordId,
  orlId,
  recordEvent,
  uuidOf,
  whsId,
  type OrderRow,
} from './support.js';

// F18 returns (slice F18.11, §7.3, §8.11): reasons with their seeds, eligibility (BR-F18-50),
// request and approval with fees (BR-F18-53, BR-F18-57), receiving with F10 restock (BR-F18-55),
// completion through the F18.9 refunds (BR-F18-56). Store credit and exchange resolutions arrive
// with F13 and F18.12; labels with F17 return labels.

type ReturnRow = schema.OrderReturnRow;
type ReturnLineRow = schema.OrderReturnLineRow;
type ReasonRow = schema.ReturnReasonRow;
type LineRow = schema.OrderLineRow;
type Settings = Awaited<ReturnType<typeof loadOrderSettings>>;

const retId = (id: string) => encodePublicId('ret', id);
const rtlId = (id: string) => encodePublicId('rtl', id);
const rrsId = (id: string) => encodePublicId('rrs', id);
const units = (value: string | null | undefined) => parseAmount(value ?? '0');
const DAY_MS = 86_400_000;
/** Resolutions this slice executes; store credit (F13) and exchange (F18.12) come later. */
const EXECUTABLE = new Set(['refund', 'none']);

/** §5.9 seeds, created on first use in an environment. */
const SEEDS: readonly (Partial<typeof schema.returnReason.$inferInsert> & {
  code: string;
  name: string;
})[] = [
  { code: 'changed_mind', name: 'Changed my mind', fault: 'customer' },
  { code: 'size_too_small', name: 'Size too small', fault: 'customer' },
  { code: 'size_too_large', name: 'Size too large', fault: 'customer' },
  { code: 'not_as_described', name: 'Not as described', fault: 'merchant' },
  {
    code: 'damaged_in_transit',
    name: 'Damaged in transit',
    fault: 'carrier',
    default_restock_decision: 'do_not_restock',
    requires_photo: true,
  },
  {
    code: 'defective',
    name: 'Defective',
    fault: 'merchant',
    default_restock_decision: 'do_not_restock',
    requires_photo: true,
  },
  { code: 'wrong_item_sent', name: 'Wrong item sent', fault: 'merchant' },
  { code: 'arrived_late', name: 'Arrived too late', fault: 'carrier' },
  { code: 'better_price_found', name: 'Found a better price', fault: 'customer' },
  { code: 'other', name: 'Other', fault: 'neutral', requires_comment: true },
];

export async function ensureReturnReasons(): Promise<void> {
  const [any] = await db.select({ id: schema.returnReason.id }).from(schema.returnReason).limit(1);
  if (any) return;
  await db
    .insert(schema.returnReason)
    .values(SEEDS.map((seed, index) => ({ ...seed, sort: index * 10 })))
    .onConflictDoNothing();
}

function presentReason(row: ReasonRow): ReturnReason {
  return {
    id: rrsId(row.id),
    code: row.code,
    name: row.name,
    description: row.description,
    applies_to: row.applies_to,
    fault: row.fault,
    requires_comment: row.requires_comment,
    requires_photo: row.requires_photo,
    default_restock_decision: row.default_restock_decision,
    is_customer_selectable: row.is_customer_selectable,
    is_active: row.is_active,
    sort: row.sort,
    version: row.version,
  };
}

async function presentReturns(rows: readonly ReturnRow[]): Promise<Return[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const lines = await db
    .select()
    .from(schema.orderReturnLine)
    .where(inArray(schema.orderReturnLine.return_id, ids))
    .orderBy(schema.orderReturnLine.sort);
  const orderLineIds = [...new Set(lines.map((line) => line.order_line_id))];
  const orderLines =
    orderLineIds.length === 0
      ? []
      : await db
          .select({
            id: schema.orderLine.id,
            product_name: schema.orderLine.product_name,
            sku: schema.orderLine.sku,
          })
          .from(schema.orderLine)
          .where(inArray(schema.orderLine.id, orderLineIds));
  const names = new Map(orderLines.map((line) => [line.id, line]));
  const reasonIds = [...new Set(lines.flatMap((line) => line.reason_id ?? []))];
  const reasons =
    reasonIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.returnReason)
          .where(inArray(schema.returnReason.id, reasonIds));
  const reasonById = new Map(reasons.map((reason) => [reason.id, reason]));
  const orders = await db
    .select({ id: schema.salesOrder.id, number: schema.salesOrder.number })
    .from(schema.salesOrder)
    .where(inArray(schema.salesOrder.id, [...new Set(rows.map((row) => row.order_id))]));
  const numbers = new Map(orders.map((order) => [order.id, order.number]));
  const refunds = await db
    .select({ id: schema.orderRefund.id, return_id: schema.orderRefund.return_id })
    .from(schema.orderRefund)
    .where(inArray(schema.orderRefund.return_id, ids));
  const out: Return[] = [];
  for (const row of rows) {
    const places = await currencyDecimals(row.currency);
    const money = (value: string) => formatAmount(units(value), places);
    out.push({
      id: retId(row.id),
      number: row.number,
      order_id: ordId(row.order_id),
      order_number: numbers.get(row.order_id) ?? null,
      status: row.status,
      requested_by: row.requested_by,
      return_method: row.return_method,
      return_warehouse_id: row.return_warehouse_id ? whsId(row.return_warehouse_id) : null,
      return_shipping_paid_by: row.return_shipping_paid_by,
      return_shipping_fee_amount: money(row.return_shipping_fee_amount),
      restocking_fee_amount: money(row.restocking_fee_amount),
      fees_waived: row.fees_waived,
      currency: row.currency,
      items_value_amount: money(row.items_value_amount),
      customer_comment: row.customer_comment,
      staff_note: row.staff_note,
      rejection_reason: row.rejection_reason,
      cancellation_reason: row.cancellation_reason,
      return_deadline_at: iso(row.return_deadline_at),
      tracking_number: row.tracking_number,
      carrier: row.carrier,
      refund_ids: refunds
        .filter((refund) => refund.return_id === row.id)
        .map((refund) => encodePublicId('rfd', refund.id)),
      lines: lines
        .filter((line) => line.return_id === row.id)
        .map((line) => {
          const reason = line.reason_id ? reasonById.get(line.reason_id) : undefined;
          const orderLine = names.get(line.order_line_id);
          return {
            id: rtlId(line.id),
            order_line_id: orlId(line.order_line_id),
            product_name: orderLine?.product_name ?? '',
            sku: orderLine?.sku ?? null,
            quantity_requested: line.quantity_requested,
            quantity_approved: line.quantity_approved,
            quantity_received: line.quantity_received,
            quantity_restocked: line.quantity_restocked,
            reason: reason ? { id: rrsId(reason.id), code: reason.code, name: reason.name } : null,
            reason_comment: line.reason_comment,
            condition: line.condition,
            inspection_note: line.inspection_note,
            restock_decision: line.restock_decision,
            restock_warehouse_id: line.restock_warehouse_id
              ? whsId(line.restock_warehouse_id)
              : null,
            resolution: line.resolution,
            value_amount: money(line.value_amount),
          };
        }),
      requested_at: row.requested_at.toISOString(),
      approved_at: iso(row.approved_at),
      rejected_at: iso(row.rejected_at),
      in_transit_at: iso(row.in_transit_at),
      received_at: iso(row.received_at),
      completed_at: iso(row.completed_at),
      cancelled_at: iso(row.cancelled_at),
      version: row.version,
    });
  }
  return out;
}

async function presentReturn(row: ReturnRow): Promise<Return> {
  return (await presentReturns([row]))[0] as Return;
}

// ---------------------------------------------------------------------------------------------
// Eligibility (BR-F18-50)

type LineEligibility = {
  line: LineRow;
  returnable: number;
  windowEndsAt: Date | null;
  reasons: (
    | 'returns_disabled'
    | 'order_cancelled'
    | 'not_delivered'
    | 'window_expired'
    | 'non_returnable'
    | 'quantity_exceeded'
  )[];
};

/** Kinds never returnable unless the channel's `non_returnable_rules` say otherwise. */
function nonReturnableKinds(settings: Settings): Set<string> {
  const rules = settings.non_returnable_rules as { product_type_kinds?: unknown } | null;
  const kinds = rules?.product_type_kinds;
  return new Set(Array.isArray(kinds) ? kinds.map(String) : ['gift_card', 'digital']);
}

export async function eligibilityOf(
  order: OrderRow,
  settings: Settings,
  options: { now: Date; overridePolicy: boolean; storefront: boolean },
): Promise<LineEligibility[]> {
  const lines = await db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, order.id))
    .orderBy(schema.orderLine.sort);
  const anchors = await db.execute<{
    order_line_id: string;
    delivered: Date | null;
    fulfilled: Date | null;
  }>(sql`
    select fl.order_line_id, max(f.delivered_at) as delivered, max(f.fulfilled_at) as fulfilled
    from order_fulfillment_line fl join order_fulfillment f on f.id = fl.fulfillment_id
    where f.order_id = ${order.id} and f.status <> 'cancelled'
    group by fl.order_line_id`);
  const anchorOf = new Map(anchors.rows.map((row) => [row.order_line_id, row]));
  const open = await db.execute<{ order_line_id: string; quantity: number }>(sql`
    select l.order_line_id,
      sum(case when r.status = 'requested' then l.quantity_requested
               else l.quantity_approved - l.quantity_received end)::int as quantity
    from order_return_line l join order_return r on r.id = l.return_id
    where r.order_id = ${order.id} and r.status in ('requested', 'approved', 'in_transit')
    group by l.order_line_id`);
  const openOf = new Map(open.rows.map((row) => [row.order_line_id, row.quantity]));
  const excluded = nonReturnableKinds(settings);
  const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
  return lines
    .filter((line) => !parents.has(line.id))
    .map((line) => {
      const reasons: LineEligibility['reasons'] = [];
      if (options.storefront && !settings.allow_customer_returns) reasons.push('returns_disabled');
      if (order.status === 'cancelled') reasons.push('order_cancelled');
      const anchor = anchorOf.get(line.id);
      const at = (() => {
        const value =
          settings.return_window_anchor === 'placed'
            ? order.placed_at
            : settings.return_window_anchor === 'fulfilled'
              ? anchor?.fulfilled
              : anchor?.delivered;
        return value ? new Date(value) : null;
      })();
      if (at === null) reasons.push('not_delivered');
      const windowEndsAt =
        at === null ? null : new Date(at.getTime() + settings.return_window_days * DAY_MS);
      if (!options.overridePolicy) {
        if (windowEndsAt !== null && options.now > windowEndsAt) reasons.push('window_expired');
        if (excluded.has(line.product_type_kind)) reasons.push('non_returnable');
      }
      const returnable = Math.max(
        0,
        line.quantity_fulfilled - line.quantity_returned - (openOf.get(line.id) ?? 0),
      );
      if (returnable === 0) reasons.push('quantity_exceeded');
      return {
        line,
        returnable: reasons.length === 0 ? returnable : 0,
        windowEndsAt,
        reasons,
      };
    });
}

/** The refundable value of `quantity` units of a line (§8.12.1 share of its total). */
async function valueOf(line: LineRow, quantity: number, currency: string): Promise<bigint> {
  const places = await currencyDecimals(currency);
  const n = line.quantity - line.quantity_cancelled;
  if (n <= 0) return 0n;
  return ratioOf(units(line.total_price_gross_amount), BigInt(quantity), BigInt(n), places);
}

// ---------------------------------------------------------------------------------------------
// Handlers

function omitKeys<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Omit<T, K> {
  const out = { ...value };
  for (const key of keys) Reflect.deleteProperty(out, key);
  return out;
}

const RETURN_SORT: SortColumns = { id: sql`r.id`, requested_at: sql`r.requested_at` };

export function returnHandlers(deps: OrderDependencies) {
  const refunds = refundHandlers(deps);

  const stateTransition = (row: ReturnRow, to: string) =>
    new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: row.status, to } });

  /** The return `ref` and its order, both locked (channel guard through the order). */
  async function lockReturn(context: OperationContext, ref: string) {
    const environment = environmentOf(context);
    const id = uuidOf('ret', ref);
    const [found] =
      id === undefined
        ? []
        : await db
            .select({ order_id: schema.orderReturn.order_id })
            .from(schema.orderReturn)
            .where(eq(schema.orderReturn.id, id));
    if (!found || id === undefined) throw notFound('id');
    const order = await findOrder(deps, context, environment.id, ordId(found.order_id), {
      lock: true,
    });
    const [row] = await db
      .select()
      .from(schema.orderReturn)
      .where(eq(schema.orderReturn.id, id))
      .for('update');
    return { order, row: row as ReturnRow };
  }

  const linesOf = (returnId: string) =>
    db
      .select()
      .from(schema.orderReturnLine)
      .where(eq(schema.orderReturnLine.return_id, returnId))
      .orderBy(schema.orderReturnLine.sort);

  async function update(row: ReturnRow, fields: Partial<typeof schema.orderReturn.$inferInsert>) {
    const [updated] = await db
      .update(schema.orderReturn)
      .set({ ...fields, version: sql`${schema.orderReturn.version} + 1`, updated_at: deps.now() })
      .where(eq(schema.orderReturn.id, row.id))
      .returning();
    return updated as ReturnRow;
  }

  /** Timeline entry, outbox event and audit of one transition. */
  async function transition(
    context: OperationContext,
    order: OrderRow,
    row: ReturnRow,
    names: { timeline: schema.OrderEventType; event: string; operation: string },
    before: object | null,
  ): Promise<Return> {
    const presented = await presentReturn(row);
    await recordEvent(context, order, names.timeline, {
      return_id: row.id,
      is_customer_visible: true,
      data: { return_id: presented.id, number: row.number, status: row.status },
    });
    await emitOrder(
      context,
      names.event,
      row.id,
      { return: presented, order: { id: ordId(order.id), number: order.number } },
      { channelId: order.channel_id, isTest: order.is_test },
    );
    await writeAudit(deps.audit, context, {
      operation: names.operation,
      action: names.operation === 'return.create' ? 'create' : 'update',
      resource: { type: 'order_return', id: row.id, display: row.number },
      before,
      after: { status: row.status },
      context: { order_id: order.id },
    });
    return presented;
  }

  /** BR-F18-53, BR-F18-57: approve on locked rows; quantities default to what was requested. */
  async function approveRow(
    context: OperationContext,
    order: OrderRow,
    row: ReturnRow,
    input: {
      lines?: readonly { return_line_id: string; quantity_approved: number }[] | undefined;
      return_method?: schema.OrderReturnRow['return_method'] | undefined;
      return_warehouse_id?: string | undefined;
      waive_fees: boolean;
    },
  ): Promise<ReturnRow> {
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await linesOf(row.id);
    const wanted = new Map<string, number>();
    for (const [index, entry] of (input.lines ?? []).entries()) {
      const id = uuidOf('rtl', entry.return_line_id);
      const line = lines.find((candidate) => candidate.id === id);
      if (!line) throw notFound(`lines.${String(index)}.return_line_id`);
      if (entry.quantity_approved > line.quantity_requested) {
        throw invalid(`lines.${String(index)}.quantity_approved`, 'exceeds_requested');
      }
      wanted.set(line.id, entry.quantity_approved);
    }
    const reasons = await reasonsOf(lines);
    let items = 0n;
    let customerFault = 0n;
    let merchantFault = false;
    for (const line of lines) {
      const approved = wanted.get(line.id) ?? line.quantity_requested;
      const [orderLine] = await db
        .select()
        .from(schema.orderLine)
        .where(eq(schema.orderLine.id, line.order_line_id));
      const value =
        approved === 0 ? 0n : await valueOf(orderLine as LineRow, approved, row.currency);
      items += value;
      const fault = line.reason_id ? reasons.get(line.reason_id)?.fault : undefined;
      if (fault === 'customer') customerFault += value;
      if (fault === 'merchant' || fault === 'carrier') merchantFault = true;
      await db
        .update(schema.orderReturnLine)
        .set({
          quantity_approved: approved,
          value_amount: toNumeric(value),
          updated_at: deps.now(),
        })
        .where(eq(schema.orderReturnLine.id, line.id));
    }
    const method = input.return_method ?? row.return_method;
    const paidBy =
      settings.return_shipping_paid_by === 'by_reason'
        ? merchantFault
          ? 'merchant'
          : 'customer'
        : settings.return_shipping_paid_by;
    const places = await currencyDecimals(row.currency);
    const restocking = ratioOf(
      customerFault,
      parseAmount(settings.restocking_fee_percent),
      parseAmount('100'),
      places,
    );
    const merchantLabel =
      settings.return_label_mode !== 'none' && (method === 'label' || method === 'paperless_code');
    const shippingFee =
      paidBy === 'customer' && merchantLabel ? units(settings.return_shipping_fee_amount) : 0n;
    const warehouseId =
      input.return_warehouse_id === undefined
        ? row.return_warehouse_id
        : (uuidOf('wh', input.return_warehouse_id) ?? null);
    if (method !== 'keep_item' && warehouseId === null) {
      throw new ApiError({ code: 'REQUIRED', field: 'return_warehouse_id' });
    }
    return update(row, {
      status: 'approved',
      return_method: method,
      return_warehouse_id: warehouseId,
      return_shipping_paid_by: paidBy,
      return_shipping_fee_amount: toNumeric(input.waive_fees ? 0n : shippingFee),
      restocking_fee_amount: toNumeric(input.waive_fees ? 0n : restocking),
      fees_waived: input.waive_fees,
      items_value_amount: toNumeric(items),
      approved_at: deps.now(),
      approved_by_type: context.principal.actor.type,
      approved_by_id: context.principal.actor.id,
      return_deadline_at: new Date(deps.now().getTime() + settings.return_ship_by_days * DAY_MS),
    });
  }

  async function reasonsOf(lines: readonly ReturnLineRow[]): Promise<Map<string, ReasonRow>> {
    const ids = [...new Set(lines.flatMap((line) => line.reason_id ?? []))];
    if (ids.length === 0) return new Map();
    const rows = await db
      .select()
      .from(schema.returnReason)
      .where(inArray(schema.returnReason.id, ids));
    return new Map(rows.map((row) => [row.id, row]));
  }

  // ------------------------------------------------------------------------------------------
  // Reasons

  async function findReason(ref: string): Promise<ReasonRow> {
    const id = uuidOf('rrs', ref);
    const [row] =
      id === undefined
        ? []
        : await db.select().from(schema.returnReason).where(eq(schema.returnReason.id, id));
    if (!row) throw notFound('id');
    return row;
  }

  const reasonList = (async (input) => {
    await ensureReturnReasons();
    const conditions = [
      ...(input.is_active === undefined
        ? []
        : [eq(schema.returnReason.is_active, input.is_active)]),
      ...(input.applies_to === undefined
        ? []
        : [inArray(schema.returnReason.applies_to, [input.applies_to, 'both'])]),
    ];
    const rows = await db
      .select()
      .from(schema.returnReason)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(schema.returnReason.sort, schema.returnReason.code)
      .limit(500);
    return {
      items: rows.map(presentReason),
      page_info: {
        has_next_page: false,
        end_cursor: null,
        has_previous_page: false,
        start_cursor: null,
      },
    };
  }) satisfies OperationHandler<typeof returnReasonList>;

  const reasonCreate = (async (input, context) => {
    await ensureReturnReasons();
    const [exists] = await db
      .select({ id: schema.returnReason.id })
      .from(schema.returnReason)
      .where(eq(schema.returnReason.code, input.code));
    if (exists) throw new ApiError({ code: 'UNIQUE', field: 'code' });
    const [row] = await db
      .insert(schema.returnReason)
      .values({
        ...input,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
      })
      .returning();
    const reason = row as ReasonRow;
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.create',
      action: 'create',
      resource: { type: 'return_reason', id: reason.id, display: reason.code },
      before: null,
      after: presentReason(reason),
    });
    return presentReason(reason);
  }) satisfies OperationHandler<typeof returnReasonCreate>;

  const reasonUpdate = (async (input, context) => {
    const current = await findReason(input.id);
    assertExpectedVersion(current.version, input.expected_version);
    const fields = omitKeys(input, ['id', 'expected_version']);
    const [row] = await db
      .update(schema.returnReason)
      .set({
        ...fields,
        version: sql`${schema.returnReason.version} + 1`,
        updated_at: deps.now(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.returnReason.id, current.id))
      .returning();
    const reason = row as ReasonRow;
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.update',
      action: 'update',
      resource: { type: 'return_reason', id: reason.id, display: reason.code },
      before: presentReason(current),
      after: presentReason(reason),
    });
    return presentReason(reason);
  }) satisfies OperationHandler<typeof returnReasonUpdate>;

  const reasonDelete = (async (input, context) => {
    const current = await findReason(input.id);
    const [used] = await db
      .select({ id: schema.orderReturnLine.id })
      .from(schema.orderReturnLine)
      .where(eq(schema.orderReturnLine.reason_id, current.id))
      .limit(1);
    if (used)
      throw new ApiError({ code: 'DEPENDENCY', field: 'id', details: { used_by: 'order_return' } });
    await db.delete(schema.returnReason).where(eq(schema.returnReason.id, current.id));
    await writeAudit(deps.audit, context, {
      operation: 'return_reason.delete',
      action: 'delete',
      resource: { type: 'return_reason', id: current.id, display: current.code },
      before: presentReason(current),
      after: null,
    });
    return { id: rrsId(current.id) };
  }) satisfies OperationHandler<typeof returnReasonDelete>;

  // ------------------------------------------------------------------------------------------
  // Returns

  const list = (async (input, context) => {
    const environment = environmentOf(context);
    const resolved = resolveList(input, {
      sortable: ['requested_at'],
      defaultSort: [{ field: 'requested_at', direction: 'desc' }],
    });
    const order = input.order_id
      ? (await findOrder(deps, context, environment.id, input.order_id, { field: 'order_id' })).id
      : null;
    const warehouse = input.warehouse_id ? (uuidOf('wh', input.warehouse_id) ?? '') : null;
    const reason = input.reason_id ? (uuidOf('rrs', input.reason_id) ?? '') : null;
    const cursorQuery = {
      op: 'return.list',
      filter: { order, warehouse, reason, status: input.status ?? null },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{ id: string; requested_at: Date }>(sql`
      select r.id, r.requested_at from order_return r
      where true
        ${order !== null ? sql`and r.order_id = ${order}` : sql``}
        ${warehouse !== null ? sql`and r.return_warehouse_id = ${warehouse}` : sql``}
        ${reason !== null ? sql`and exists (select 1 from order_return_line l where l.return_id = r.id and l.reason_id = ${reason})` : sql``}
        ${
          input.status && input.status.length > 0
            ? sql`and r.status in (${sql.join(
                input.status.map((s) => sql`${s}`),
                sql`, `,
              )})`
            : sql``
        }
        ${after ? sql`and ${keysetWhere(resolved.sort, after, RETURN_SORT)}` : sql``}
      order by ${orderBy(resolved.sort, RETURN_SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await db.select().from(schema.orderReturn).where(inArray(schema.orderReturn.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: await presentReturns(ids.flatMap((id) => byId.get(id) ?? [])),
      page_info: page.page_info,
    };
  }) satisfies OperationHandler<typeof returnList>;

  const get = (async (input, context) => {
    const { row } = await lockReturn(context, input.id);
    return presentReturn(row);
  }) satisfies OperationHandler<typeof returnGet>;

  const eligibility = (async (input, context) => {
    const environment = environmentOf(context);
    const order = await findOrder(deps, context, environment.id, input.order_id, {
      field: 'order_id',
    });
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await eligibilityOf(order, settings, {
      now: deps.now(),
      overridePolicy: false,
      storefront: false,
    });
    return {
      lines: lines.map((entry) => ({
        order_line_id: orlId(entry.line.id),
        returnable_quantity: entry.returnable,
        window_ends_at: iso(entry.windowEndsAt),
        reasons_not_returnable: entry.reasons,
      })),
    };
  }) satisfies OperationHandler<typeof returnEligibility>;

  /** §8.11 `return.request` for staff (`requested_by = staff`) and, later, the storefront. */
  async function request(
    context: OperationContext,
    order: OrderRow,
    input: Parameters<OperationHandler<typeof returnCreate>>[0],
    requestedBy: 'customer' | 'staff' | 'api',
  ): Promise<Return> {
    const settings = await loadOrderSettings(order.channel_id);
    const override = input.override_policy;
    if (override && !context.principal.permissions.has('returns:override_policy')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'override_policy',
        details: { required: ['returns:override_policy'] },
      });
    }
    await ensureReturnReasons();
    const eligible = await eligibilityOf(order, settings, {
      now: deps.now(),
      overridePolicy: override,
      storefront: requestedBy === 'customer',
    });
    const byLine = new Map(eligible.map((entry) => [entry.line.id, entry]));
    const wanted = new Map<string, number>();
    const prepared: {
      line: LineRow;
      quantity: number;
      reason: ReasonRow | null;
      comment: string | null;
      photos: string[];
      resolution: schema.OrderReturnLineRow['resolution'];
    }[] = [];
    for (const [index, entry] of input.lines.entries()) {
      const field = `lines.${String(index)}`;
      const id = uuidOf('orl', entry.order_line_id);
      const state = id === undefined ? undefined : byLine.get(id);
      if (!state) throw notFound(`${field}.order_line_id`);
      const total = (wanted.get(state.line.id) ?? 0) + entry.quantity;
      wanted.set(state.line.id, total);
      const blocking = state.reasons[0];
      if (blocking !== undefined || total > state.returnable) {
        throw orderError('RETURN_NOT_ALLOWED', `${field}.quantity`, {
          order_line_id: orlId(state.line.id),
          reason: blocking ?? 'quantity_exceeded',
          returnable_quantity: state.returnable,
        });
      }
      if (
        !settings.allowed_return_resolutions.includes(entry.resolution) &&
        entry.resolution !== 'none'
      ) {
        throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.resolution`);
      }
      if (!EXECUTABLE.has(entry.resolution)) {
        throw orderError('RESOLUTION_NOT_ALLOWED', `${field}.resolution`, {
          reason: 'not_available',
        });
      }
      let reason: ReasonRow | null = null;
      if (entry.reason_code !== undefined) {
        const [found] = await db
          .select()
          .from(schema.returnReason)
          .where(eq(schema.returnReason.code, entry.reason_code));
        const usable =
          found?.is_active &&
          found.applies_to !== 'refund' &&
          (requestedBy !== 'customer' || found.is_customer_selectable);
        if (!found || !usable) throw notFound(`${field}.reason_code`);
        reason = found;
        const comment = entry.comment?.trim() ?? '';
        if (
          (found.requires_comment && comment.length === 0) ||
          (found.requires_photo && (entry.photo_asset_ids ?? []).length === 0)
        ) {
          throw orderError('RETURN_REASON_DETAILS_REQUIRED', `${field}.reason_code`, {
            requires_comment: found.requires_comment,
            requires_photo: found.requires_photo,
          });
        }
      }
      prepared.push({
        line: state.line,
        quantity: entry.quantity,
        reason,
        comment: entry.comment ?? null,
        photos: (entry.photo_asset_ids ?? []).flatMap((ref) => uuidOf('ast', ref) ?? []),
        resolution: entry.resolution,
      });
    }

    const method = input.return_method ?? 'label';
    let warehouseId: string | null =
      input.return_warehouse_id === undefined
        ? settings.default_return_warehouse_id
        : (uuidOf('wh', input.return_warehouse_id) ?? null);
    if (input.return_warehouse_id !== undefined && warehouseId === null) {
      throw notFound('return_warehouse_id');
    }
    if (warehouseId === null && method !== 'keep_item') {
      const [first] = await db
        .execute<{ warehouse_id: string }>(
          sql`
        select f.warehouse_id from order_fulfillment f
        join order_fulfillment_line fl on fl.fulfillment_id = f.id
        where f.order_id = ${order.id} and f.warehouse_id is not null
          and fl.order_line_id in (${sql.join(
            prepared.map((p) => sql`${p.line.id}`),
            sql`, `,
          )})
        order by f.sequence limit 1`,
        )
        .then((result) => result.rows);
      warehouseId = first?.warehouse_id ?? null;
    }
    if (warehouseId === null && method !== 'keep_item') {
      throw new ApiError({ code: 'REQUIRED', field: 'return_warehouse_id' });
    }

    const now = deps.now();
    const environment = environmentOf(context);
    const number = await allocateNumber(
      'return',
      {
        numbering: await deps.numbering.numbering(),
        environmentKind: environment.kind,
        at: now,
        channelId: order.channel_id,
      },
      async (candidate) => {
        const [taken] = await db
          .select({ id: schema.orderReturn.id })
          .from(schema.orderReturn)
          .where(eq(schema.orderReturn.number, candidate));
        return taken !== undefined;
      },
    );
    let items = 0n;
    const values: bigint[] = [];
    for (const entry of prepared) {
      const value = await valueOf(entry.line, entry.quantity, order.currency);
      values.push(value);
      items += value;
    }
    const [inserted] = await db
      .insert(schema.orderReturn)
      .values({
        order_id: order.id,
        number,
        status: 'requested',
        requested_by: requestedBy,
        return_method: method,
        return_warehouse_id: warehouseId,
        return_shipping_paid_by: 'customer',
        currency: order.currency,
        items_value_amount: toNumeric(items),
        customer_comment: input.customer_comment ?? null,
        staff_note: input.staff_note ?? null,
        requested_at: now,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
      })
      .returning();
    let row = inserted as ReturnRow;
    await db.insert(schema.orderReturnLine).values(
      prepared.map((entry, index) => ({
        return_id: row.id,
        order_line_id: entry.line.id,
        quantity_requested: entry.quantity,
        reason_id: entry.reason?.id ?? null,
        reason_comment: entry.comment,
        photo_asset_ids: entry.photos,
        resolution: entry.resolution,
        value_amount: toNumeric(values[index] ?? 0n),
        sort: index,
      })),
    );
    let presented = await transition(
      context,
      order,
      row,
      { timeline: 'return_requested', event: 'order.return.requested', operation: 'return.create' },
      null,
    );
    if (input.approve_now || !settings.return_requires_approval) {
      const before = row.status;
      row = await approveRow(context, order, row, { waive_fees: false });
      presented = await transition(
        context,
        order,
        row,
        {
          timeline: 'return_approved',
          event: 'order.return.approved',
          operation: 'return.approve',
        },
        { status: before },
      );
    }
    return presented;
  }

  const create = (async (input, context) => {
    const environment = environmentOf(context);
    const order = await findOrder(deps, context, environment.id, input.order_id, {
      field: 'order_id',
      lock: true,
    });
    return request(context, order, input, 'staff');
  }) satisfies OperationHandler<typeof returnCreate>;

  const approve = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested') throw stateTransition(row, 'approved');
    const updated = await approveRow(context, order, row, input);
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_approved', event: 'order.return.approved', operation: 'return.approve' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnApprove>;

  const reject = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested') throw stateTransition(row, 'rejected');
    const updated = await update(row, {
      status: 'rejected',
      rejection_reason: input.rejection_reason,
      rejected_at: deps.now(),
    });
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_rejected', event: 'order.return.rejected', operation: 'return.reject' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnReject>;

  const markInTransit = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'approved') throw stateTransition(row, 'in_transit');
    const updated = await update(row, {
      status: 'in_transit',
      in_transit_at: deps.now(),
      ...(input.tracking_number === undefined ? {} : { tracking_number: input.tracking_number }),
      ...(input.carrier === undefined ? {} : { carrier: input.carrier }),
    });
    return transition(
      context,
      order,
      updated,
      {
        timeline: 'return_in_transit',
        event: 'order.return.in_transit',
        operation: 'return.mark_in_transit',
      },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnMarkInTransit>;

  /** BR-F18-55: inspected units, F10 restock, returned quantities on the order. */
  const receive = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'approved' && row.status !== 'in_transit') {
      throw stateTransition(row, 'received');
    }
    if (row.return_method === 'keep_item') throw stateTransition(row, 'received');
    const lines = await linesOf(row.id);
    const reasons = await reasonsOf(lines);
    const restock: Parameters<OrderDependencies['stock']['restock']>[1][number][] = [];
    const now = deps.now();
    for (const [index, item] of input.items.entries()) {
      const field = `items.${String(index)}`;
      const id = uuidOf('rtl', item.return_line_id);
      const line = lines.find((candidate) => candidate.id === id);
      if (!line) throw notFound(`${field}.return_line_id`);
      const received = line.quantity_received + item.quantity_received;
      if (received > line.quantity_approved) {
        throw orderError('RECEIVE_EXCEEDS_APPROVED', `${field}.quantity_received`, {
          approved: line.quantity_approved,
          received: line.quantity_received,
        });
      }
      const decision =
        item.restock_decision ??
        (line.reason_id ? reasons.get(line.reason_id)?.default_restock_decision : undefined) ??
        'restock';
      const warehouseId =
        item.restock_warehouse_id === undefined
          ? (line.restock_warehouse_id ?? row.return_warehouse_id)
          : (uuidOf('wh', item.restock_warehouse_id) ?? null);
      if (item.restock_warehouse_id !== undefined && warehouseId === null) {
        throw notFound(`${field}.restock_warehouse_id`);
      }
      const [orderLine] = await db
        .select()
        .from(schema.orderLine)
        .where(eq(schema.orderLine.id, line.order_line_id))
        .for('update');
      const restocked =
        decision === 'restock' && item.quantity_received > 0 && orderLine?.variant_id && warehouseId
          ? item.quantity_received
          : 0;
      if (restocked > 0 && orderLine?.variant_id && warehouseId) {
        restock.push({
          variantId: orderLine.variant_id,
          warehouseId,
          quantity: restocked,
          reason: 'return_restock',
          reference: { type: 'return', id: row.id, number: row.number },
          orderId: order.id,
        });
      }
      await db
        .update(schema.orderReturnLine)
        .set({
          quantity_received: received,
          quantity_restocked: line.quantity_restocked + restocked,
          ...(item.condition === undefined ? {} : { condition: item.condition }),
          ...(item.note === undefined ? {} : { inspection_note: item.note }),
          restock_decision: decision,
          restock_warehouse_id: warehouseId,
          updated_at: now,
        })
        .where(eq(schema.orderReturnLine.id, line.id));
      line.quantity_received = received;
      if (item.quantity_received > 0) {
        await db
          .update(schema.orderLine)
          .set({
            quantity_returned: sql`${schema.orderLine.quantity_returned} + ${item.quantity_received}`,
            updated_at: now,
          })
          .where(eq(schema.orderLine.id, line.order_line_id));
        // The fulfillment lines of the order line take the units, oldest shipment first.
        let left = item.quantity_received;
        const fulfillmentLines = await db.execute<{ id: string; free: number }>(sql`
          select fl.id, (fl.quantity - fl.quantity_returned)::int as free
          from order_fulfillment_line fl join order_fulfillment f on f.id = fl.fulfillment_id
          where fl.order_line_id = ${line.order_line_id} and f.status <> 'cancelled'
            and fl.quantity > fl.quantity_returned
          order by f.sequence for update of fl`);
        for (const candidate of fulfillmentLines.rows) {
          if (left === 0) break;
          const take = Math.min(left, candidate.free);
          await db
            .update(schema.orderFulfillmentLine)
            .set({
              quantity_returned: sql`${schema.orderFulfillmentLine.quantity_returned} + ${take}`,
            })
            .where(eq(schema.orderFulfillmentLine.id, candidate.id));
          left -= take;
        }
      }
    }
    if (restock.length > 0) {
      await deps.stock.restock(context, restock);
      await recordEvent(context, order, 'return_items_restocked', {
        return_id: row.id,
        data: {
          return_id: retId(row.id),
          items: restock.map((item) => ({
            warehouse_id: whsId(item.warehouseId),
            quantity: item.quantity,
          })),
        },
      });
    }
    const done = lines.every((line) => line.quantity_received >= line.quantity_approved);
    if (!done && !input.close_remaining) {
      const updated = await update(row, {});
      await recomputeStatus(deps, context, order);
      return presentReturn(updated);
    }
    const updated = await update(row, { status: 'received', received_at: now });
    const [current] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, order.id));
    await recomputeStatus(deps, context, current as OrderRow);
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_received', event: 'order.return.received', operation: 'return.receive' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnReceive>;

  /** BR-F18-56: refund lines become one refund to the original payment, minus the fees. */
  const complete = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    const keepItem = row.return_method === 'keep_item';
    if (!(row.status === 'received' || (row.status === 'approved' && keepItem))) {
      throw stateTransition(row, 'completed');
    }
    const lines = await linesOf(row.id);
    const refundLines = lines
      .filter((line) => line.resolution === 'refund')
      .map((line) => ({
        order_line_id: orlId(line.order_line_id),
        quantity: keepItem ? line.quantity_approved : line.quantity_received,
      }))
      .filter((line) => line.quantity > 0);
    if (refundLines.length > 0) {
      const fees = row.fees_waived
        ? 0n
        : units(row.restocking_fee_amount) + units(row.return_shipping_fee_amount);
      const refund = await refunds.create(
        {
          order_id: ordId(order.id),
          lines: refundLines,
          include_shipping: false,
          ...(fees > 0n ? { fees: toNumeric(fees) } : {}),
          method: 'original_payment',
          split_mode: 'latest_first',
          reason: row.number,
          reason_code: 'return',
          reason_customer_visible: false,
          notify_customer: true,
          execute: true,
          idempotency_key: `return:${row.id}`,
        },
        context,
      );
      const refundId = uuidOf('rfd', refund.id);
      if (refundId) {
        await db
          .update(schema.orderRefund)
          .set({ return_id: row.id })
          .where(eq(schema.orderRefund.id, refundId));
      }
    }
    if (keepItem) {
      for (const line of lines) {
        await db
          .update(schema.orderReturnLine)
          .set({ quantity_received: line.quantity_approved, updated_at: deps.now() })
          .where(eq(schema.orderReturnLine.id, line.id));
      }
    }
    const updated = await update(row, { status: 'completed', completed_at: deps.now() });
    return transition(
      context,
      order,
      updated,
      {
        timeline: 'return_completed',
        event: 'order.return.completed',
        operation: 'return.complete',
      },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnComplete>;

  const cancel = (async (input, context) => {
    const { order, row } = await lockReturn(context, input.id);
    if (row.status !== 'requested' && row.status !== 'approved') {
      throw stateTransition(row, 'cancelled');
    }
    const updated = await update(row, {
      status: 'cancelled',
      cancellation_reason: input.reason,
      cancelled_at: deps.now(),
    });
    return transition(
      context,
      order,
      updated,
      { timeline: 'return_cancelled', event: 'order.return.cancelled', operation: 'return.cancel' },
      { status: row.status },
    );
  }) satisfies OperationHandler<typeof returnCancel>;

  // ------------------------------------------------------------------------------------------
  // Storefront (§9.11)

  type Access = {
    order_id?: string | undefined;
    token?: string | undefined;
    email?: string | undefined;
  };

  /** The shopper's order: customer token + `order_id`, or order link `token` + the order's email. */
  async function ownOrder(
    context: OperationContext,
    input: Access,
    lock = false,
  ): Promise<OrderRow> {
    if (input.token !== undefined) {
      const row = await byToken(context, input.token, lock);
      if (!sameEmail(input.email, row.customer_email)) throw notFound('token');
      return row;
    }
    if (input.order_id !== undefined) return mine(context, input.order_id, lock);
    throw new ApiError({ code: 'INVALID', field: 'order_id', details: { reason: 'required' } });
  }

  const toStorefront = (value: Return) =>
    omitKeys(value, ['staff_note', 'return_warehouse_id', 'refund_ids', 'version']);

  async function ownReturn(
    context: OperationContext,
    input: Access & { id: string },
    lock = false,
  ) {
    const order = await ownOrder(context, input, lock);
    const id = uuidOf('ret', input.id);
    const query = db
      .select()
      .from(schema.orderReturn)
      .where(and(eq(schema.orderReturn.id, id ?? ''), eq(schema.orderReturn.order_id, order.id)));
    const [row] = id === undefined ? [] : await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return { order, row };
  }

  const eligibilityMine = (async (input, context) => {
    const order = await ownOrder(context, input);
    const settings = await loadOrderSettings(order.channel_id);
    await ensureReturnReasons();
    const lines = await eligibilityOf(order, settings, {
      now: deps.now(),
      overridePolicy: false,
      storefront: true,
    });
    const reasons = await db
      .select()
      .from(schema.returnReason)
      .where(
        and(
          eq(schema.returnReason.is_active, true),
          eq(schema.returnReason.is_customer_selectable, true),
          inArray(schema.returnReason.applies_to, ['return', 'both']),
        ),
      )
      .orderBy(schema.returnReason.sort);
    return {
      lines: lines.map((entry) => ({
        order_line_id: orlId(entry.line.id),
        returnable_quantity: entry.returnable,
        window_ends_at: iso(entry.windowEndsAt),
        reasons_not_returnable: entry.reasons,
      })),
      reasons: reasons.map((reason) => ({
        code: reason.code,
        name: reason.name,
        description: reason.description,
        requires_comment: reason.requires_comment,
        requires_photo: reason.requires_photo,
      })),
      resolutions: [
        ...settings.allowed_return_resolutions.filter((value) => EXECUTABLE.has(value)),
      ] as ('refund' | 'store_credit' | 'exchange' | 'none')[],
    };
  }) satisfies OperationHandler<typeof returnEligibilityMine>;

  const requestMine = (async (input, context) => {
    const order = await ownOrder(context, input, true);
    const created = await request(
      context,
      order,
      {
        order_id: ordId(order.id),
        lines: input.lines,
        ...(input.return_method === undefined ? {} : { return_method: input.return_method }),
        ...(input.customer_comment === undefined
          ? {}
          : { customer_comment: input.customer_comment }),
        approve_now: false,
        override_policy: false,
      },
      'customer',
    );
    return toStorefront(created);
  }) satisfies OperationHandler<typeof returnRequestMine>;

  const listMine = (async (input, context) => {
    const order = await ownOrder(context, input);
    const rows = await db
      .select()
      .from(schema.orderReturn)
      .where(eq(schema.orderReturn.order_id, order.id))
      .orderBy(sql`${schema.orderReturn.requested_at} desc`);
    return { items: (await presentReturns(rows)).map(toStorefront) };
  }) satisfies OperationHandler<typeof returnListMine>;

  const getMine = (async (input, context) => {
    const { row } = await ownReturn(context, input);
    return toStorefront(await presentReturn(row));
  }) satisfies OperationHandler<typeof returnGetMine>;

  const cancelMine = (async (input, context) => {
    const { order, row } = await ownReturn(context, input, true);
    if (row.status !== 'requested' && row.status !== 'approved') {
      throw stateTransition(row, 'cancelled');
    }
    const updated = await update(row, {
      status: 'cancelled',
      cancellation_reason: 'customer_request',
      cancelled_at: deps.now(),
    });
    return toStorefront(
      await transition(
        context,
        order,
        updated,
        {
          timeline: 'return_cancelled',
          event: 'order.return.cancelled',
          operation: 'return.cancel_mine',
        },
        { status: row.status },
      ),
    );
  }) satisfies OperationHandler<typeof returnCancelMine>;

  // ------------------------------------------------------------------------------------------
  // §7.3 deadline job: approved returns not shipped by `return_deadline_at` are cancelled.

  async function deadlineEnvironment(now: Date): Promise<number> {
    const due = await db
      .select()
      .from(schema.orderReturn)
      .where(
        and(
          eq(schema.orderReturn.status, 'approved'),
          sql`${schema.orderReturn.return_deadline_at} < ${now.toISOString()}::timestamptz`,
        ),
      )
      .limit(200);
    const context = {
      requestId: `req_returns_${String(now.getTime())}`,
      principal: { actor: { type: 'system' as const, id: null } },
    };
    let done = 0;
    for (const candidate of due) {
      await db.transaction(async () => {
        const [row] = await db
          .select()
          .from(schema.orderReturn)
          .where(eq(schema.orderReturn.id, candidate.id))
          .for('update', { skipLocked: true });
        if (row?.status !== 'approved') return;
        const [order] = await db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, row.order_id));
        if (!order) return;
        const updated = await update(row, {
          status: 'cancelled',
          cancellation_reason: 'deadline_passed',
          cancelled_at: now,
        });
        const presented = await presentReturn(updated);
        await recordEvent(context, order, 'return_cancelled', {
          return_id: row.id,
          is_customer_visible: true,
          data: { return_id: presented.id, number: row.number, reason: 'deadline_passed' },
        });
        await emitOrder(
          context,
          'order.return.cancelled',
          row.id,
          { return: presented, order: { id: ordId(order.id), number: order.number } },
          { channelId: order.channel_id, isTest: order.is_test },
        );
        done += 1;
      });
    }
    return done;
  }

  async function deadlineTick(now: Date = deps.now()): Promise<number> {
    const environments = await runCrossEnv('return_deadline_scan', async () => {
      const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
        select e.id as environment_id, e.organization_id from environment e
        where exists (select 1 from order_return r where r.environment_id = e.id
          and r.status = 'approved' and r.return_deadline_at < ${now.toISOString()}::timestamptz)
        limit 500`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      total += await runInScope(
        {
          kind: 'environment',
          organizationId: environment.organization_id,
          environmentId: environment.environment_id,
        },
        () => deadlineEnvironment(now),
      );
    }
    return total;
  }

  return {
    eligibilityMine,
    requestMine,
    listMine,
    getMine,
    cancelMine,
    deadlineTick,
    reasonList,
    reasonCreate,
    reasonUpdate,
    reasonDelete,
    list,
    get,
    eligibility,
    create,
    approve,
    reject,
    markInTransit,
    receive,
    complete,
    cancel,
    request,
  };
}
