import { randomInt } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  orderError,
  renderNumber,
  type Fulfillment,
  type fulfillmentApprove,
  type fulfillmentCancel,
  type fulfillmentConfirmPacked,
  type fulfillmentMarkDelivered,
  type fulfillmentMarkReadyForPickup,
  type fulfillmentMarkShipped,
  type fulfillmentSetTracking,
  type orderFulfill,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { minOf, parseAmount, toNumeric } from '../payments/money.js';
import { findVariant } from '../products/support.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import type { PendingFulfillmentCanceller } from './cancel.js';
import { chargeBasisOf, confirmOrder, recomputePayment } from './payment-status.js';
import { bundleShortfall } from './bundles.js';
import type { OrderDependencies } from './ports.js';
import { loadFulfillments, loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import {
  emitOrder,
  findOrder,
  fulId,
  notFound,
  ordId,
  orlId,
  recordEvent,
  uuidOf,
  varId,
  whsId,
  type OrderRow,
} from './support.js';

// F18 §8.9 fulfillment (slice F18.6). A fulfillment ships units of one warehouse (BR-F18-40). It
// starts waiting for approval, pending or fulfilled (BR-F18-42); entering `fulfilled` deducts stock
// through F10 (`deduct_for_fulfillment`) and, with `capture_on_fulfillment`, captures through F16
// (BR-F18-48). Cancelling one restocks what was deducted and allocates the units again (BR-F10-41).
// Every change ends in `recompute_status` (§8.4), which derives the order and shipment status.

type FulfillmentRow = schema.OrderFulfillmentRow;
type LineRow = schema.OrderLineRow;
type Status = schema.FulfillmentStatus;

const units = (value: string | null) => parseAmount(value ?? '0');
const toFulfillOf = (line: LineRow) =>
  line.quantity -
  line.quantity_cancelled -
  line.quantity_fulfilled -
  line.quantity_in_pending_fulfillments;
/** Fulfillments whose units were deducted from stock. */
const DEDUCTED: readonly Status[] = ['fulfilled', 'shipped', 'ready_for_pickup', 'delivered'];
const SHIPPABLE_TYPES = new Set<string>([
  'shipping',
  'collection_point',
  'pickup_point',
  'local_delivery',
]);

const stateTransition = (from: string, to: string) =>
  new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from, to } });

export function fulfillmentHandlers(deps: OrderDependencies) {
  const reloadOrder = async (id: string): Promise<OrderRow> => {
    const [row] = await db.select().from(schema.salesOrder).where(eq(schema.salesOrder.id, id));
    return row as OrderRow;
  };
  const presentOne = async (id: string, orderId: string): Promise<Fulfillment> =>
    (await loadFulfillments(orderId, [id]))[0] as Fulfillment;
  const linesOfFulfillment = (id: string) =>
    db
      .select()
      .from(schema.orderFulfillmentLine)
      .where(eq(schema.orderFulfillmentLine.fulfillment_id, id))
      .orderBy(schema.orderFulfillmentLine.created_at, schema.orderFulfillmentLine.id);
  const orderLines = (orderId: string) =>
    db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, orderId))
      .orderBy(schema.orderLine.sort, schema.orderLine.id)
      .for('update');

  /** The fulfillment and its order, both locked (order first, as every order operation). */
  async function lockFulfillment(context: OperationContext, ref: string) {
    const environment = environmentOf(context);
    const id = uuidOf('ful', ref);
    if (id === undefined) throw notFound('id');
    const [found] = await db
      .select({ order_id: schema.orderFulfillment.order_id })
      .from(schema.orderFulfillment)
      .where(eq(schema.orderFulfillment.id, id));
    if (!found) throw notFound('id');
    const order = await findOrder(deps, context, environment.id, ordId(found.order_id), {
      lock: true,
    });
    const [row] = await db
      .select()
      .from(schema.orderFulfillment)
      .where(eq(schema.orderFulfillment.id, id))
      .for('update');
    return { order, fulfillment: row as FulfillmentRow };
  }

  /** Whether each variant's stock is tracked (F07 `track_inventory`), by variant uuid. */
  async function trackedOf(context: EventContext & OperationContext, variantIds: string[]) {
    const environment = environmentOf(context);
    const out = new Map<string, boolean>();
    for (const id of new Set(variantIds)) {
      const variant = await findVariant(environment.id, varId(id), { deleted: 'include' });
      out.set(id, variant.track_inventory);
    }
    return out;
  }

  async function emitFulfillment(
    context: EventContext,
    type: string,
    order: OrderRow,
    fulfillment: Fulfillment,
  ) {
    await emitOrder(
      context,
      type,
      order.id,
      { fulfillment, order: { id: ordId(order.id), number: order.number, status: order.status } },
      { channelId: order.channel_id, isTest: order.is_test },
    );
  }

  /** BR-F18-48: captures the fulfilled value (+ shipping on the first one) up to what is authorized. */
  async function captureOnFulfillment(
    context: EventContext,
    order: OrderRow,
    fulfillment: FulfillmentRow,
    fulfilled: readonly { line: LineRow; quantity: number }[],
  ) {
    const settings = await loadOrderSettings(order.channel_id);
    if (!settings.capture_on_fulfillment) return;
    const current = (await recomputePayment(deps, context, order.id))?.order ?? order;
    const authorized = units(current.total_authorized_amount);
    if (authorized <= 0n) return;
    let value = 0n;
    for (const { line, quantity } of fulfilled) {
      const open = line.quantity - line.quantity_cancelled;
      if (open > 0)
        value += (units(line.total_price_gross_amount) * BigInt(quantity)) / BigInt(open);
    }
    const [earlier] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.orderFulfillment)
      .where(
        sql`${schema.orderFulfillment.order_id} = ${order.id}
          and ${schema.orderFulfillment.id} <> ${fulfillment.id}
          and ${schema.orderFulfillment.fulfilled_at} is not null`,
      );
    if ((earlier?.count ?? 0) === 0) value += units(order.shipping_gross_amount);
    const amount = minOf(value, authorized);
    if (amount <= 0n) return;
    const requests = await deps.payments.capture(context, order.id, amount);
    await recordEvent(context, order, 'payment_charge_requested', {
      fulfillment_id: fulfillment.id,
      data: {
        amount: toNumeric(amount),
        reason: 'capture_on_fulfillment',
        transactions: requests.map((request) => ({
          transaction_id: request.transactionId,
          amount: toNumeric(request.amount),
          status: request.status,
        })),
      },
    });
  }

  /**
   * §8.9 `enter_fulfilled`: F10 deduction (refusal aborts everything), line quantities, the
   * fulfillment row, capture on fulfillment. The caller recomputes the order status.
   */
  async function enterFulfilled(
    context: OperationContext,
    order: OrderRow,
    fulfillment: FulfillmentRow,
    allowStockToBeExceeded: boolean,
    wasPending: boolean,
  ): Promise<FulfillmentRow> {
    const fulfillmentLines = await linesOfFulfillment(fulfillment.id);
    const lines = new Map((await orderLines(order.id)).map((line) => [line.id, line]));
    const items = fulfillmentLines.map((row) => ({
      row,
      line: lines.get(row.order_line_id) as LineRow,
    }));
    if (fulfillment.warehouse_id !== null) {
      const stocked = items.filter((item) => item.line.variant_id !== null);
      const tracked = await trackedOf(
        context,
        stocked.map((item) => item.line.variant_id as string),
      );
      if (stocked.length > 0) {
        await deps.stock.deductForFulfillment(
          context,
          {
            id: fulfillment.id,
            number: fulfillment.number,
            orderId: order.id,
            warehouseId: fulfillment.warehouse_id,
            lines: stocked.map((item) => ({
              lineId: item.line.id,
              variantId: item.line.variant_id as string,
              quantity: item.row.quantity,
              tracked: tracked.get(item.line.variant_id as string) ?? true,
            })),
          },
          allowStockToBeExceeded,
        );
      }
    }
    const now = deps.now();
    for (const { row, line } of items) {
      await db
        .update(schema.orderLine)
        .set({
          quantity_fulfilled: sql`${schema.orderLine.quantity_fulfilled} + ${row.quantity}`,
          ...(wasPending
            ? {
                quantity_in_pending_fulfillments: sql`${schema.orderLine.quantity_in_pending_fulfillments} - ${row.quantity}`,
              }
            : {}),
          updated_at: now,
        })
        .where(eq(schema.orderLine.id, line.id));
    }
    const [updated] = await db
      .update(schema.orderFulfillment)
      .set({
        status: 'fulfilled',
        fulfilled_at: now,
        stock_exceeded: allowStockToBeExceeded,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id))
      .returning();
    const row = updated as FulfillmentRow;
    await recordEvent(context, order, 'fulfillment_fulfilled', {
      fulfillment_id: row.id,
      data: { fulfillment_id: fulId(row.id), number: row.number },
    });
    // BR-F18-44: a fulfilled digital line gets its download link (F07 §8.14).
    const digital = items.filter(
      (item) => item.line.product_type_kind === 'digital' && item.line.variant_id !== null,
    );
    if (digital.length > 0) {
      const issued = await deps.digital.issue(
        context,
        digital.map((item) => ({
          orderId: order.id,
          orderLineId: item.line.id,
          variantId: item.line.variant_id as string,
          customerId: order.customer_id,
          channelId: order.channel_id,
        })),
      );
      if (issued > 0) {
        await recordEvent(context, order, 'digital_links_issued', {
          fulfillment_id: row.id,
          data: { fulfillment_id: fulId(row.id), count: issued },
        });
      }
    }
    await captureOnFulfillment(
      context,
      order,
      row,
      items.map((item) => ({ line: item.line, quantity: item.row.quantity })),
    );
    return row;
  }

  /** Recomputes the order and emits the fulfillment event with the order's new status. */
  async function finish(
    context: OperationContext,
    order: OrderRow,
    fulfillmentId: string,
    events: readonly string[],
  ): Promise<{ order: OrderRow; fulfillment: Fulfillment }> {
    const current = await recomputeStatus(deps, context, await reloadOrder(order.id));
    const fulfillment = await presentOne(fulfillmentId, order.id);
    for (const type of events) await emitFulfillment(context, type, current, fulfillment);
    return { order: current, fulfillment };
  }

  async function audit(
    context: OperationContext,
    operation: string,
    fulfillment: Pick<FulfillmentRow, 'id' | 'number'>,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'order_fulfillment', id: fulfillment.id, display: fulfillment.number },
      before,
      after,
      ...(extra ? { context: extra } : {}),
    });
  }

  /** The warehouse holding most allocated units of `lineIds` (§8.9 `suggest_warehouse`). */
  async function suggestWarehouse(lineIds: readonly string[]): Promise<string | undefined> {
    const totals = new Map<string, number>();
    for (const allocation of await deps.stock.allocations(lineIds)) {
      if (allocation.warehouseId === null || allocation.kind !== 'stock') continue;
      totals.set(
        allocation.warehouseId,
        (totals.get(allocation.warehouseId) ?? 0) + allocation.quantity,
      );
    }
    let best: string | undefined;
    for (const [id, quantity] of totals) {
      if (best === undefined || quantity > (totals.get(best) ?? 0)) best = id;
    }
    return best;
  }

  type AutoSource = 'auto_digital' | 'auto_gift_card' | 'auto_service';
  /** §8.10 automatic runs skip the approval and pending steps and end `delivered`. */
  type FulfillOptions = { auto?: AutoSource };
  type FulfillInput = Parameters<OperationHandler<typeof orderFulfill>>[0];

  const fulfill = (async (input, context) =>
    fulfillWith(input, context, {})) satisfies OperationHandler<typeof orderFulfill>;

  async function fulfillWith(
    input: FulfillInput,
    context: OperationContext,
    options: FulfillOptions,
  ) {
    const environment = environmentOf(context);
    let order = await findOrder(deps, context, environment.id, input.id, { lock: true });
    assertExpectedVersion(order.version, input.expected_version);
    // BR-F18-39: status, hold, payment condition.
    const confirmFirst = order.status === 'unconfirmed' && input.confirm_order;
    if (!['unfulfilled', 'partially_fulfilled'].includes(order.status) && !confirmFirst) {
      throw stateTransition(order.status, 'partially_fulfilled');
    }
    if (order.is_on_hold) throw orderError('ORDER_ON_HOLD', 'id');
    const settings = await loadOrderSettings(order.channel_id);
    order = (await recomputePayment(deps, context, order.id))?.order ?? order;
    const paid =
      order.charge_status === 'full' ||
      order.authorize_status === 'full' ||
      settings.allow_unpaid_fulfillment ||
      chargeBasisOf(order) === 0n;
    if (!paid) throw orderError('ORDER_NOT_PAID', 'id');
    if (confirmFirst) order = await confirmOrder(deps, context, order, 'manual');

    const groups =
      input.fulfillments ??
      (input.lines ? [{ warehouse_id: input.warehouse_id ?? null, lines: input.lines }] : []);
    if (groups.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'lines' });

    const lines = await orderLines(order.id);
    const byId = new Map(lines.map((line) => [line.id, line]));
    const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
    const wanted = new Map<string, number>();
    const resolved = groups.map((group, g) =>
      group.lines.map((entry, index) => {
        const field = `${input.fulfillments ? `fulfillments.${String(g)}.` : ''}lines.${String(index)}`;
        const id = uuidOf('orl', entry.order_line_id);
        const line = id === undefined ? undefined : byId.get(id);
        if (!line) throw notFound(`${field}.order_line_id`);
        // BR-F18-41: bundle parents mirror their components; fulfil the components.
        if (parents.has(line.id)) {
          throw new ApiError({
            code: 'INVALID',
            field: `${field}.order_line_id`,
            details: { reason: 'bundle_parent' },
          });
        }
        const total = (wanted.get(line.id) ?? 0) + entry.quantity;
        wanted.set(line.id, total);
        if (total > toFulfillOf(line)) {
          throw orderError('QUANTITY_EXCEEDS_UNFULFILLED', `${field}.quantity`, {
            order_line_id: orlId(line.id),
            available: toFulfillOf(line),
          });
        }
        return { line, quantity: entry.quantity };
      }),
    );
    // BR-F18-41: a bundle that ships together leaves in whole bundles; digital and service
    // components have fulfillments of their own.
    if (parents.size > 0 && !input.allow_partial_bundle && options.auto === undefined) {
      const rules = await deps.bundles.rules(
        lines.flatMap((line) => (parents.has(line.id) ? (line.product_id ?? []) : [])),
      );
      const short = bundleShortfall(lines, wanted, toFulfillOf, {
        parentsOf: (parent) => rules.get(parent.product_id ?? '')?.shipTogether !== false,
        counts: (child) => child.is_shipping_required,
      });
      if (short) {
        throw orderError('BUNDLE_INCOMPLETE', 'lines', {
          bundle_line_id: orlId(short.parent.id),
          order_line_id: orlId(short.line.id),
          required_quantity: short.required,
        });
      }
    }

    const numbering = await deps.numbering.numbering();
    const initial: Status = options.auto
      ? 'fulfilled'
      : settings.fulfillment_requires_approval
        ? 'waiting_for_approval'
        : settings.use_pending_fulfillment_step
          ? 'pending'
          : 'fulfilled';
    const created: FulfillmentRow[] = [];
    let sequence = order.next_fulfillment_seq;
    for (const [g, items] of resolved.entries()) {
      const group = groups[g] as (typeof groups)[number];
      // BR-F18-40: shippable and non-shippable lines never share a fulfillment.
      const shippable = items.map((item) => item.line.is_shipping_required);
      if (shippable.some(Boolean) && !shippable.every(Boolean)) {
        throw orderError('MIXED_FULFILLMENT_TYPES', 'lines');
      }
      const physical = shippable.every(Boolean);
      let warehouseId: string | null = null;
      if (physical) {
        if (group.warehouse_id) {
          warehouseId = (
            await findWarehouse(environment.id, group.warehouse_id, { field: 'warehouse_id' })
          ).id;
        } else {
          warehouseId =
            (await suggestWarehouse(items.map((item) => item.line.id))) ??
            order.collection_point_warehouse_id;
        }
        if (warehouseId === null) {
          throw new ApiError({ code: 'REQUIRED', field: 'warehouse_id' });
        }
      }
      const deliveryType: schema.FulfillmentDeliveryType = !physical
        ? items.some((item) => item.line.product_type_kind === 'digital')
          ? 'digital'
          : 'none'
        : SHIPPABLE_TYPES.has(order.delivery_type)
          ? (order.delivery_type as schema.FulfillmentDeliveryType)
          : order.requires_shipping
            ? 'shipping'
            : 'none';
      const number = renderNumber(numbering.formats.fulfillment.format, {
        seq: sequence,
        at: deps.now(),
        timeZone: numbering.timeZone,
        orderNumber: order.number ?? '',
      });
      const [row] = await db
        .insert(schema.orderFulfillment)
        .values({
          environment_id: order.environment_id,
          order_id: order.id,
          number,
          sequence,
          status: initial === 'fulfilled' ? 'pending' : initial,
          warehouse_id: warehouseId,
          delivery_type: deliveryType,
          source: options.auto ?? 'manual',
          carrier: input.carrier ?? null,
          tracking_number: input.tracking_number ?? null,
          tracking_url: input.tracking_url ?? null,
          shipping_method_name: physical ? order.shipping_method_name : null,
          notify_customer: input.notify_customer,
          external_reference:
            input.external_reference === undefined
              ? null
              : groups.length > 1
                ? `${input.external_reference}-${String(g + 1)}`
                : input.external_reference,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const fulfillment = row as FulfillmentRow;
      sequence += 1;
      await db.insert(schema.orderFulfillmentLine).values(
        items.map((item) => ({
          environment_id: order.environment_id,
          fulfillment_id: fulfillment.id,
          order_line_id: item.line.id,
          quantity: item.quantity,
        })),
      );
      // Units of a fulfillment not yet fulfilled are pending (entering fulfilled moves them).
      for (const item of items) {
        await db
          .update(schema.orderLine)
          .set({
            quantity_in_pending_fulfillments: sql`${schema.orderLine.quantity_in_pending_fulfillments} + ${item.quantity}`,
            updated_at: deps.now(),
          })
          .where(eq(schema.orderLine.id, item.line.id));
      }
      await recordEvent(context, order, 'fulfillment_created', {
        fulfillment_id: fulfillment.id,
        data: {
          fulfillment_id: fulId(fulfillment.id),
          number,
          warehouse_id: warehouseId === null ? null : whsId(warehouseId),
          status: initial,
          lines: items.map((item) => ({
            order_line_id: orlId(item.line.id),
            quantity: item.quantity,
          })),
        },
      });
      if (initial === 'waiting_for_approval') {
        await recordEvent(context, order, 'fulfillment_awaits_approval', {
          fulfillment_id: fulfillment.id,
          data: { fulfillment_id: fulId(fulfillment.id), number },
        });
      }
      created.push(
        initial === 'fulfilled'
          ? await enterFulfilled(
              context,
              order,
              fulfillment,
              input.allow_stock_to_be_exceeded,
              true,
            )
          : fulfillment,
      );
    }
    await db
      .update(schema.salesOrder)
      .set({
        next_fulfillment_seq: sequence,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: deps.now(),
      })
      .where(eq(schema.salesOrder.id, order.id));

    if (input.mark_as_shipped) {
      for (const [index, row] of created.entries()) {
        if (row.status !== 'fulfilled') continue;
        created[index] = await markShipped(context, order, row, deps.now());
      }
    }
    if (options.auto) {
      for (const [index, row] of created.entries()) {
        if (row.status !== 'fulfilled') continue;
        created[index] = await deliverNow(context, order, row);
      }
    }
    const current = await recomputeStatus(deps, context, await reloadOrder(order.id));
    const fulfillments = await loadFulfillments(
      order.id,
      created.map((row) => row.id),
    );
    for (const fulfillment of fulfillments) {
      await emitFulfillment(context, 'order.fulfillment.created', current, fulfillment);
      if (DEDUCTED.includes(fulfillment.status)) {
        await emitFulfillment(context, 'order.fulfillment.fulfilled', current, fulfillment);
      }
      if (fulfillment.status === 'shipped') {
        await emitFulfillment(context, 'order.fulfillment.shipped', current, fulfillment);
      }
      if (fulfillment.status === 'delivered') {
        await emitFulfillment(context, 'order.fulfillment.delivered', current, fulfillment);
      }
    }
    for (const fulfillment of created) {
      await audit(
        context,
        'order.fulfill',
        fulfillment,
        {},
        { status: fulfillment.status },
        {
          order_id: order.id,
        },
      );
    }
    return {
      fulfillments,
      order: await presentOrder(await loadView(current), context.principal.permissions),
    };
  }

  /** §8.10: a digital or service fulfillment is delivered as it is fulfilled. */
  async function deliverNow(
    context: EventContext,
    order: OrderRow,
    fulfillment: FulfillmentRow,
  ): Promise<FulfillmentRow> {
    const now = deps.now();
    const [row] = await db
      .update(schema.orderFulfillment)
      .set({
        status: 'delivered',
        delivered_at: now,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id))
      .returning();
    await recordEvent(context, order, 'delivered', {
      fulfillment_id: fulfillment.id,
      is_customer_visible: true,
      data: { fulfillment_id: fulId(fulfillment.id), source: 'automatic' },
    });
    return row as FulfillmentRow;
  }

  /**
   * §8.10 automatic fulfillments of a paid order (BR-F18-44, BR-F18-45): digital lines whose F07
   * content fulfils automatically (`auto_fulfill_digital`) and service lines
   * (`auto_fulfill_services`). Gift cards wait for F13 issuing. Null when nothing is to fulfil.
   */
  async function autoFulfill(context: OperationContext, orderId: string): Promise<number> {
    const [order] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, orderId))
      .for('update', { skipLocked: true });
    if (!order || order.is_on_hold || order.paid_at === null) return 0;
    if (!['unfulfilled', 'partially_fulfilled'].includes(order.status)) return 0;
    const settings = await loadOrderSettings(order.channel_id);
    const lines = await orderLines(order.id);
    const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
    const open = lines.filter((line) => toFulfillOf(line) > 0 && !parents.has(line.id));
    const digital = settings.auto_fulfill_digital
      ? open.filter((line) => line.product_type_kind === 'digital' && line.variant_id !== null)
      : [];
    const automatic = await deps.digital.automatic(
      digital.map((line) => line.variant_id as string),
    );
    const groups: [AutoSource, LineRow[]][] = [
      ['auto_digital', digital.filter((line) => automatic.has(line.variant_id as string))],
      [
        'auto_service',
        settings.auto_fulfill_services
          ? open.filter((line) => line.product_type_kind === 'service')
          : [],
      ],
    ];
    let count = 0;
    for (const [source, picked] of groups) {
      if (picked.length === 0) continue;
      await fulfillWith(
        {
          id: ordId(order.id),
          lines: picked.map((line) => ({
            order_line_id: orlId(line.id),
            quantity: toFulfillOf(line),
          })),
          notify_customer: true,
          allow_stock_to_be_exceeded: false,
          mark_as_shipped: false,
          confirm_order: false,
          allow_partial_bundle: false,
        },
        context,
        { auto: source },
      );
      count += 1;
    }
    return count;
  }

  async function markShipped(
    context: EventContext,
    order: OrderRow,
    fulfillment: FulfillmentRow,
    at: Date,
    source: 'manual' | 'carrier' = 'manual',
  ): Promise<FulfillmentRow> {
    const [row] = await db
      .update(schema.orderFulfillment)
      .set({
        status: 'shipped',
        shipped_at: at,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: deps.now(),
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id))
      .returning();
    await recordEvent(context, order, 'shipped', {
      fulfillment_id: fulfillment.id,
      is_customer_visible: true,
      data: { fulfillment_id: fulId(fulfillment.id), source },
    });
    return row as FulfillmentRow;
  }

  const approve = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    if (fulfillment.status !== 'waiting_for_approval') {
      throw stateTransition(fulfillment.status, 'pending');
    }
    if (order.is_on_hold) throw orderError('ORDER_ON_HOLD', 'id');
    const settings = await loadOrderSettings(order.channel_id);
    const now = deps.now();
    const [row] = await db
      .update(schema.orderFulfillment)
      .set({
        status: 'pending',
        approved_at: now,
        approved_by_type: context.principal.actor.type,
        approved_by_id: context.principal.actor.id,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id))
      .returning();
    await recordEvent(context, order, 'fulfillment_approved', {
      fulfillment_id: fulfillment.id,
      data: { fulfillment_id: fulId(fulfillment.id), number: fulfillment.number },
    });
    const events = ['order.fulfillment.approved'];
    if (!settings.use_pending_fulfillment_step) {
      await enterFulfilled(
        context,
        order,
        row as FulfillmentRow,
        input.allow_stock_to_be_exceeded,
        true,
      );
      events.push('order.fulfillment.fulfilled');
    }
    const done = await finish(context, order, fulfillment.id, events);
    await audit(
      context,
      'fulfillment.approve',
      fulfillment,
      { status: fulfillment.status },
      { status: done.fulfillment.status },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentApprove>;

  const confirmPacked = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    if (fulfillment.status !== 'pending') throw stateTransition(fulfillment.status, 'fulfilled');
    if (order.is_on_hold) throw orderError('ORDER_ON_HOLD', 'id');
    if (input.tracking_number !== undefined) {
      await db
        .update(schema.orderFulfillment)
        .set({
          tracking_number: input.tracking_number,
          tracking_url: input.tracking_url ?? fulfillment.tracking_url,
          carrier: input.carrier ?? fulfillment.carrier,
        })
        .where(eq(schema.orderFulfillment.id, fulfillment.id));
    }
    await enterFulfilled(context, order, fulfillment, input.allow_stock_to_be_exceeded, true);
    const done = await finish(context, order, fulfillment.id, ['order.fulfillment.fulfilled']);
    await audit(
      context,
      'fulfillment.confirm_packed',
      fulfillment,
      { status: fulfillment.status },
      { status: 'fulfilled' },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentConfirmPacked>;

  const setTracking = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    if (fulfillment.status === 'cancelled') throw stateTransition('cancelled', 'cancelled');
    await db
      .update(schema.orderFulfillment)
      .set({
        tracking_number: input.tracking_number,
        tracking_url: input.tracking_url ?? null,
        carrier: input.carrier ?? fulfillment.carrier,
        ...(input.notify_customer === undefined ? {} : { notify_customer: input.notify_customer }),
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: deps.now(),
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id));
    await recordEvent(context, order, 'tracking_updated', {
      fulfillment_id: fulfillment.id,
      is_customer_visible: true,
      data: {
        fulfillment_id: fulId(fulfillment.id),
        tracking_number: input.tracking_number,
        carrier: input.carrier ?? fulfillment.carrier,
      },
    });
    const done = await finish(context, order, fulfillment.id, [
      'order.fulfillment.tracking_updated',
    ]);
    await audit(
      context,
      'fulfillment.set_tracking',
      fulfillment,
      { tracking_number: fulfillment.tracking_number },
      { tracking_number: input.tracking_number },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentSetTracking>;

  const markShippedHandler = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    if (fulfillment.status !== 'fulfilled') throw stateTransition(fulfillment.status, 'shipped');
    if (input.notify_customer !== undefined) {
      await db
        .update(schema.orderFulfillment)
        .set({ notify_customer: input.notify_customer })
        .where(eq(schema.orderFulfillment.id, fulfillment.id));
    }
    await markShipped(
      context,
      order,
      fulfillment,
      input.shipped_at ? new Date(input.shipped_at) : deps.now(),
      input.source ?? 'manual',
    );
    const done = await finish(context, order, fulfillment.id, ['order.fulfillment.shipped']);
    await audit(
      context,
      'fulfillment.mark_shipped',
      fulfillment,
      { status: fulfillment.status },
      { status: 'shipped' },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentMarkShipped>;

  const markReadyForPickup = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    // BR-F18-46: click & collect only.
    if (fulfillment.status !== 'fulfilled' || fulfillment.delivery_type !== 'collection_point') {
      throw stateTransition(fulfillment.status, 'ready_for_pickup');
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const now = deps.now();
    await db
      .update(schema.orderFulfillment)
      .set({
        status: 'ready_for_pickup',
        ready_for_pickup_at: now,
        pickup_code: code,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id));
    await recordEvent(context, order, 'ready_for_pickup', {
      fulfillment_id: fulfillment.id,
      is_customer_visible: true,
      data: { fulfillment_id: fulId(fulfillment.id), pickup_code_hint: `****${code.slice(-2)}` },
    });
    const done = await finish(context, order, fulfillment.id, [
      'order.fulfillment.ready_for_pickup',
    ]);
    await audit(
      context,
      'fulfillment.mark_ready_for_pickup',
      fulfillment,
      { status: fulfillment.status },
      { status: 'ready_for_pickup' },
    );
    return { ...done.fulfillment, pickup_code: code };
  }) satisfies OperationHandler<typeof fulfillmentMarkReadyForPickup>;

  const markDelivered = (async (input, context) => {
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    if (!['shipped', 'ready_for_pickup', 'fulfilled'].includes(fulfillment.status)) {
      throw stateTransition(fulfillment.status, 'delivered');
    }
    const pickup = fulfillment.status === 'ready_for_pickup';
    if (pickup && input.pickup_code !== fulfillment.pickup_code) {
      throw orderError('INVALID_PICKUP_CODE', 'pickup_code');
    }
    const now = deps.now();
    await db
      .update(schema.orderFulfillment)
      .set({
        status: 'delivered',
        delivered_at: input.delivered_at ? new Date(input.delivered_at) : now,
        ...(input.picked_up_by_name ? { picked_up_by_name: input.picked_up_by_name } : {}),
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id));
    await recordEvent(context, order, pickup ? 'picked_up' : 'delivered', {
      fulfillment_id: fulfillment.id,
      is_customer_visible: true,
      data: pickup
        ? { fulfillment_id: fulId(fulfillment.id), by: input.picked_up_by_name ?? null }
        : { fulfillment_id: fulId(fulfillment.id), source: input.source ?? 'manual' },
    });
    const done = await finish(context, order, fulfillment.id, ['order.fulfillment.delivered']);
    await audit(
      context,
      'fulfillment.mark_delivered',
      fulfillment,
      { status: fulfillment.status },
      { status: 'delivered' },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentMarkDelivered>;

  /**
   * §8.9 `cancel_fulfillment` on locked rows: deducted units go back on hand (when `restock`) and
   * are allocated again; pending units become unfulfilled again.
   */
  async function cancelOne(
    context: OperationContext,
    order: OrderRow,
    fulfillment: FulfillmentRow,
    options: { restock: boolean; restockWarehouseId?: string; reason: string | null },
  ): Promise<void> {
    const fulfillmentLines = await linesOfFulfillment(fulfillment.id);
    const lines = new Map((await orderLines(order.id)).map((line) => [line.id, line]));
    const deducted = DEDUCTED.includes(fulfillment.status);
    const now = deps.now();
    const restockWarehouse = options.restockWarehouseId ?? fulfillment.warehouse_id;
    if (deducted) {
      const stocked = fulfillmentLines.filter(
        (row) => (lines.get(row.order_line_id)?.variant_id ?? null) !== null,
      );
      if (options.restock && restockWarehouse !== null && stocked.length > 0) {
        await deps.stock.restock(
          context,
          stocked.map((row) => {
            const line = lines.get(row.order_line_id) as LineRow;
            return {
              variantId: line.variant_id as string,
              warehouseId: restockWarehouse,
              quantity: row.quantity,
              reason: 'fulfillment_cancel' as const,
              reference: { type: 'fulfillment', id: fulfillment.id, number: fulfillment.number },
              orderId: order.id,
              ...(line.unit_cost_amount === null
                ? {}
                : { unitCost: { amount: line.unit_cost_amount } }),
            };
          }),
        );
        await recordEvent(context, order, 'fulfillment_restocked_items', {
          fulfillment_id: fulfillment.id,
          data: {
            warehouse_id: whsId(restockWarehouse),
            lines: stocked.map((row) => ({
              order_line_id: orlId(row.order_line_id),
              quantity: row.quantity,
            })),
          },
        });
      }
    }
    for (const row of fulfillmentLines) {
      await db
        .update(schema.orderLine)
        .set(
          deducted
            ? {
                quantity_fulfilled: sql`${schema.orderLine.quantity_fulfilled} - ${row.quantity}`,
                updated_at: now,
              }
            : {
                quantity_in_pending_fulfillments: sql`${schema.orderLine.quantity_in_pending_fulfillments} - ${row.quantity}`,
                updated_at: now,
              },
        )
        .where(eq(schema.orderLine.id, row.order_line_id));
    }
    if (deducted) {
      // BR-F10-41: the units are unfulfilled again and need stock again.
      const extra = new Map<string, number>();
      for (const row of fulfillmentLines) {
        if ((lines.get(row.order_line_id)?.variant_id ?? null) === null) continue;
        extra.set(row.order_line_id, (extra.get(row.order_line_id) ?? 0) + row.quantity);
      }
      if (extra.size > 0) {
        await deps.stock.allocateLines(
          context,
          {
            id: order.id,
            number: order.number ?? undefined,
            channelId: order.channel_id,
            origin: order.origin,
            pickupWarehouseId: order.collection_point_warehouse_id ?? undefined,
            lines: [...extra.keys()].map((lineId) => {
              const line = lines.get(lineId) as LineRow;
              return {
                id: line.id,
                variantId: line.variant_id as string,
                quantity: line.quantity - line.quantity_cancelled - line.quantity_fulfilled,
                parentLineId: line.bundle_parent_line_id ?? undefined,
              };
            }),
          },
          extra,
          restockWarehouse ?? undefined,
        );
      }
    }
    await db
      .update(schema.orderFulfillment)
      .set({
        status: 'cancelled',
        cancelled_at: now,
        cancel_reason: options.reason,
        restocked_warehouse_id: deducted && options.restock ? restockWarehouse : null,
        version: sql`${schema.orderFulfillment.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.orderFulfillment.id, fulfillment.id));
    await recordEvent(context, order, 'fulfillment_cancelled', {
      fulfillment_id: fulfillment.id,
      data: {
        fulfillment_id: fulId(fulfillment.id),
        number: fulfillment.number,
        restock: deducted && options.restock,
        warehouse_id: restockWarehouse === null ? null : whsId(restockWarehouse),
        ...(options.reason ? { reason: options.reason } : {}),
      },
    });
  }

  const cancel = (async (input, context) => {
    const environment = environmentOf(context);
    const { order, fulfillment } = await lockFulfillment(context, input.id);
    // BR-F18-47.
    if (fulfillment.status === 'delivered') throw orderError('FULFILLMENT_DELIVERED', 'id');
    if (fulfillment.status === 'cancelled') throw stateTransition('cancelled', 'cancelled');
    if (fulfillment.status === 'shipped' && !input.force) {
      throw stateTransition('shipped', 'cancelled');
    }
    const restockWarehouseId = input.restock_warehouse_id
      ? (
          await findWarehouse(environment.id, input.restock_warehouse_id, {
            field: 'restock_warehouse_id',
          })
        ).id
      : undefined;
    await cancelOne(context, order, fulfillment, {
      restock: input.restock,
      ...(restockWarehouseId ? { restockWarehouseId } : {}),
      reason: input.reason ?? null,
    });
    const done = await finish(context, order, fulfillment.id, ['order.fulfillment.cancelled']);
    await audit(
      context,
      'fulfillment.cancel',
      fulfillment,
      { status: fulfillment.status },
      { status: 'cancelled' },
      { restock: input.restock, ...(input.reason ? { reason: input.reason } : {}) },
    );
    return done.fulfillment;
  }) satisfies OperationHandler<typeof fulfillmentCancel>;

  /**
   * BR-F18-35 for `order.cancel`: fulfillments not fulfilled yet are cancelled with the order;
   * any deducted one blocks the cancellation.
   */
  const cancelPending: PendingFulfillmentCanceller = async (context, order) => {
    const rows = await db
      .select()
      .from(schema.orderFulfillment)
      .where(eq(schema.orderFulfillment.order_id, order.id))
      .orderBy(schema.orderFulfillment.sequence)
      .for('update');
    const blocking = rows.filter((row) => DEDUCTED.includes(row.status)).length;
    if (blocking > 0) return { blocking };
    for (const row of rows) {
      if (row.status !== 'waiting_for_approval' && row.status !== 'pending') continue;
      await cancelOne(context as OperationContext, order, row, {
        restock: false,
        reason: 'order_cancelled',
      });
      await emitFulfillment(
        context,
        'order.fulfillment.cancelled',
        order,
        await presentOne(row.id, order.id),
      );
    }
    return { blocking: 0 };
  };

  return {
    fulfill,
    autoFulfill,
    approve,
    confirmPacked,
    setTracking,
    markShipped: markShippedHandler,
    markReadyForPickup,
    markDelivered,
    cancel,
    cancelPending,
  };
}
