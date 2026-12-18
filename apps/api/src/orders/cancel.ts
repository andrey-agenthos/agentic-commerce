import {
  ApiError,
  assertExpectedVersion,
  orderError,
  type Order,
  type orderCancel,
  type orderCancelLines,
  type orderConfirm,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  currencyDecimals,
  formatAmount,
  minOf,
  parseAmount,
  toNumeric,
} from '../payments/money.js';
import { confirmOrder, recomputePayment } from './payment-status.js';
import type { CancellationRefundLine, OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { countedLines, recomputeStatus } from './status.js';
import {
  emitOrder,
  findOrder,
  notFound,
  orlId,
  recordEvent,
  uuidOf,
  type OrderRow,
} from './support.js';

// F18 §8.8 cancellation and §9.2 `order.confirm` (slice F18.5). A full cancel keeps the totals as
// the record of what was ordered (the charge basis of a cancelled order is 0, §8.3); a partial
// cancel removes exactly the cancelled units' share from the line and order totals without
// re-pricing anything else, then settles the difference. Stock goes back through F10, voucher and
// promotion redemptions through F13 `releaseOrder`, awaited offline payments are cancelled (F16.6),
// authorizations voided and captured money refunded (F18.9 `RefundService`) through the ports.

type LineRow = schema.OrderLineRow;
type DiscountRow = schema.OrderDiscountRow;
type RefundMode = 'auto' | 'grant' | 'none';

const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
const units = (value: string | null) => parseAmount(value ?? '0');

/** Rounds `value × quantity / of` half up to `places` decimals (values in 4-decimal units). */
export function shareOf(value: bigint, quantity: number, of: number, places: number): bigint {
  if (quantity === of) return value;
  const step = 10n ** BigInt(4 - Math.min(4, places));
  const numerator = value * BigInt(quantity);
  const denominator = BigInt(of) * step;
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = ((2n * abs + denominator) / (2n * denominator)) * step;
  return negative ? -rounded : rounded;
}

/** The order discount allocations of a line, per order-scope discount. */
const allocationOf = (discount: DiscountRow, lineId: string) =>
  units(discount.allocations.find((entry) => entry.order_line_id === lineId)?.amount ?? '0');

/** BR-F18-03 money invariants on the stored rows; a violation aborts the transaction. */
export function assertMoneyInvariants(
  order: Pick<
    OrderRow,
    'total_gross_amount' | 'total_net_amount' | 'shipping_gross_amount' | 'shipping_net_amount'
  >,
  lines: readonly LineRow[],
  discounts: readonly DiscountRow[],
): void {
  const counted = countedLines(lines);
  const gross = sum(counted.map((line) => units(line.total_price_gross_amount)));
  const net = sum(counted.map((line) => units(line.total_price_net_amount)));
  const allocated = sum(counted.map((line) => units(line.order_discount_allocated_amount)));
  const discountAllocations = sum(
    discounts
      .filter((discount) => discount.scope === 'order')
      .flatMap((discount) => discount.allocations.map((entry) => units(entry.amount))),
  );
  const ok =
    units(order.total_gross_amount) === gross + units(order.shipping_gross_amount) &&
    units(order.total_net_amount) === net + units(order.shipping_net_amount) &&
    allocated === discountAllocations;
  if (!ok) throw orderError('ORDER_INVARIANT_VIOLATED');
}

/** BR-F18-37 refunds need orders:refund besides orders:cancel. */
function requireRefundPermission(context: OperationContext, refund: RefundMode): void {
  if (refund === 'none' || context.principal.permissions.has('orders:refund')) return;
  throw new ApiError({
    code: 'PERMISSION_DENIED',
    field: 'refund',
    details: { required: ['orders:refund'] },
  });
}

const stateTransition = (order: OrderRow, to: string) =>
  new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: order.status, to } });

/**
 * Cancels the fulfillments that are not fulfilled yet (`waiting_for_approval`, `pending`) before a
 * full cancellation (BR-F18-35). Fulfillments arrive with F18.6.
 */
export type PendingFulfillmentCanceller = (
  context: EventContext,
  order: OrderRow,
) => Promise<{ blocking: number }>;

const noFulfillments: PendingFulfillmentCanceller = () => Promise.resolve({ blocking: 0 });

export function cancelHandlers(
  deps: OrderDependencies,
  fulfillments: PendingFulfillmentCanceller = noFulfillments,
) {
  const present = async (order: OrderRow, context: OperationContext): Promise<Order> =>
    presentOrder(await loadView(order), context.principal.permissions);

  const reload = async (id: string): Promise<OrderRow> => {
    const [row] = await db.select().from(schema.salesOrder).where(eq(schema.salesOrder.id, id));
    return row as OrderRow;
  };

  const linesOf = (orderId: string) =>
    db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, orderId))
      .orderBy(schema.orderLine.sort, schema.orderLine.id)
      .for('update');

  /** Voids what is still authorized (F16 `void_remaining`) with its timeline entry. */
  const voidRemaining = async (context: EventContext, order: OrderRow) => {
    const requests = await deps.payments.voidRemaining(context, order.id);
    if (requests.length === 0) return;
    await recordEvent(context, order, 'payment_cancel_requested', {
      data: {
        reason: 'cancellation',
        transactions: requests.map((request) => ({
          transaction_id: request.transactionId,
          amount: toNumeric(request.amount),
          status: request.status,
        })),
      },
    });
  };

  /** A cancellation refund of `amount` (F18.9 port) with its timeline entry when one was created. */
  const refundCancellation = async (
    context: EventContext,
    order: OrderRow,
    mode: RefundMode,
    amount: bigint,
    lines: readonly CancellationRefundLine[],
    settlement: boolean,
  ): Promise<string | null> => {
    if (mode === 'none' || amount <= 0n) return null;
    const refund = await deps.refunds.grantCancellationRefund(context, order, {
      amount,
      execute: mode === 'auto',
      lines,
      settlement,
    });
    return refund?.refundId ?? null;
  };

  /**
   * The whole-order cancellation (§8 cancel): pending fulfillments, stock, discounts, payments,
   * timeline, events and audit. The caller holds the order lock and checked who may cancel.
   */
  const cancelWhole = async (
    context: OperationContext,
    order: OrderRow,
    input: {
      reason: NonNullable<OrderRow['cancel_reason']>;
      note?: string | undefined;
      refund: RefundMode;
      notify_customer: boolean;
    },
  ): Promise<OrderRow> => {
    if (order.status === 'cancelled' || order.status === 'expired') {
      throw stateTransition(order, 'cancelled');
    }
    // BR-F18-35: fulfilled units first need their fulfillments cancelled.
    if (order.status !== 'unconfirmed' && order.status !== 'unfulfilled') {
      throw orderError('ORDER_HAS_FULFILLMENTS', 'id');
    }
    const { blocking } = await fulfillments(context, order);
    if (blocking > 0) throw orderError('ORDER_HAS_FULFILLMENTS', 'id', { count: blocking });

    // Payment facts before the order stops counting (the charge basis of a cancelled order is 0).
    const before = (await recomputePayment(deps, context, order.id))?.order ?? order;
    const lines = await linesOf(order.id);
    for (const line of lines) {
      const cancelled = line.quantity - line.quantity_fulfilled;
      if (cancelled !== line.quantity_cancelled) {
        await db
          .update(schema.orderLine)
          .set({ quantity_cancelled: cancelled, updated_at: deps.now() })
          .where(eq(schema.orderLine.id, line.id));
      }
      await deps.stock.deallocate(context, line.id, 'all');
    }
    // F13 release (promotion and voucher redemptions, per the discount settings).
    await deps.discounts.release(context, before, 'order_cancelled');

    const now = deps.now();
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        status: 'cancelled',
        cancelled_at: now,
        cancel_reason: input.reason,
        cancel_note: input.note ?? null,
        items_quantity: 0,
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, order.id))
      .returning();
    let cancelled = row as OrderRow;

    // Payments: awaited offline payments are cancelled (F16.6, BR-F16-32), authorizations
    // voided, what was captured refunded.
    await deps.payments.cancelOffline(context, order.id);
    if (units(before.total_authorized_amount) > 0n) await voidRemaining(context, cancelled);
    const charged = units(before.total_charged_amount);
    const counted = countedLines(lines);
    const refundId = await refundCancellation(
      context,
      cancelled,
      input.refund,
      charged,
      counted.map((line) => ({
        orderLineId: line.id,
        quantity: line.quantity - line.quantity_fulfilled,
        amount: units(line.total_price_gross_amount),
        tax: units(line.tax_amount),
      })),
      false,
    );

    await recordEvent(context, cancelled, 'cancelled', {
      message: input.note ?? null,
      is_customer_visible: true,
      ...(refundId ? { refund_id: refundId } : {}),
      data: {
        reason: input.reason,
        ...(input.note ? { note: input.note } : {}),
        refund: input.refund,
        notify_customer: input.notify_customer,
      },
    });
    await recordEvent(context, cancelled, 'status_changed', {
      data: { from: order.status, to: 'cancelled' },
      is_customer_visible: true,
    });
    cancelled =
      (await recomputePayment(deps, context, order.id))?.order ?? (await reload(order.id));
    const view = eventData(await presentOrder(await loadView(cancelled), new Set()));
    const options = { channelId: cancelled.channel_id, isTest: cancelled.is_test };
    await emitOrder(context, 'order.updated', cancelled.id, view, {
      ...options,
      changes: { status: [order.status, 'cancelled'] },
    });
    await emitOrder(context, 'order.cancelled', cancelled.id, view, options);
    await writeAudit(deps.audit, context, {
      operation: 'order.cancel',
      action: 'update',
      resource: { type: 'order', id: order.id, display: order.number ?? order.id },
      before: { status: order.status },
      after: { status: 'cancelled' },
      context: {
        reason: input.reason,
        refund: input.refund,
        ...(refundId ? { refund_id: refundId } : {}),
      },
    });
    return cancelled;
  };

  return {
    cancelWhole,
    confirm: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(order.version, input.expected_version);
      if (order.status !== 'unconfirmed') throw stateTransition(order, 'unfulfilled');
      // BR-F18-17: a hold blocks confirmation.
      if (order.is_on_hold) throw orderError('ORDER_ON_HOLD', 'id');
      const confirmed = await confirmOrder(deps, context, order, 'manual');
      const view = eventData(await presentOrder(await loadView(confirmed), new Set()));
      await emitOrder(context, 'order.confirmed', confirmed.id, view, {
        channelId: confirmed.channel_id,
        isTest: confirmed.is_test,
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.confirm',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        before: { status: order.status },
        after: { status: confirmed.status },
      });
      return present(confirmed, context);
    }) satisfies OperationHandler<typeof orderConfirm>,

    cancel: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(order.version, input.expected_version);
      requireRefundPermission(context, input.refund);
      return present(await cancelWhole(context, order, input), context);
    }) satisfies OperationHandler<typeof orderCancel>,

    cancelLines: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      assertExpectedVersion(order.version, input.expected_version);
      requireRefundPermission(context, input.refund);
      if (!['unconfirmed', 'unfulfilled', 'partially_fulfilled'].includes(order.status)) {
        throw stateTransition(order, order.status);
      }
      const lines = await linesOf(order.id);
      const byId = new Map(lines.map((line) => [line.id, line]));
      const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
      const wanted = new Map<string, number>();
      for (const [index, entry] of input.lines.entries()) {
        const field = `lines.${String(index)}.order_line_id`;
        const id = uuidOf('orl', entry.order_line_id);
        const line = id === undefined ? undefined : byId.get(id);
        if (!line) throw notFound(field);
        // §8.4: bundle parents mirror their components; cancel the components.
        if (parents.has(line.id)) {
          throw new ApiError({ code: 'INVALID', field, details: { reason: 'bundle_parent' } });
        }
        wanted.set(line.id, (wanted.get(line.id) ?? 0) + entry.quantity);
      }
      for (const [index, entry] of input.lines.entries()) {
        const id = uuidOf('orl', entry.order_line_id) as string;
        const line = byId.get(id) as LineRow;
        const toFulfill =
          line.quantity -
          line.quantity_cancelled -
          line.quantity_fulfilled -
          line.quantity_in_pending_fulfillments;
        if ((wanted.get(id) ?? 0) > toFulfill) {
          throw orderError('QUANTITY_EXCEEDS_UNFULFILLED', `lines.${String(index)}.quantity`, {
            order_line_id: orlId(id),
            available: toFulfill,
          });
        }
      }

      const places = await currencyDecimals(order.currency);
      const discounts = await db
        .select()
        .from(schema.orderDiscount)
        .where(eq(schema.orderDiscount.order_id, order.id))
        .for('update');
      const orderScope = discounts.filter((discount) => discount.scope === 'order');
      /** Removed allocation per discount id, per line id. */
      const removedAllocations = new Map<string, Map<string, bigint>>();
      const removed: { line: LineRow; quantity: number; gross: bigint; tax: bigint }[] = [];
      let removedLineDiscount = 0n;
      const now = deps.now();
      for (const [lineId, quantity] of wanted) {
        const line = byId.get(lineId) as LineRow;
        const n = line.quantity - line.quantity_cancelled;
        const share = (value: string) => shareOf(units(value), quantity, n, places);
        const gross = share(line.total_price_gross_amount);
        const tax = share(line.tax_amount);
        const subtotalNet = share(line.line_subtotal_net_amount);
        const subtotalGross = share(line.line_subtotal_gross_amount);
        const undiscountedNet = share(line.undiscounted_total_price_net_amount);
        const undiscountedGross = share(line.undiscounted_total_price_gross_amount);
        let allocation = 0n;
        for (const discount of orderScope) {
          const part = shareOf(allocationOf(discount, lineId), quantity, n, places);
          if (part === 0n) continue;
          const perLine = removedAllocations.get(discount.id) ?? new Map<string, bigint>();
          perLine.set(lineId, part);
          removedAllocations.set(discount.id, perLine);
          allocation += part;
        }
        removedLineDiscount +=
          share(
            order.prices_entered_with_tax
              ? line.undiscounted_total_price_gross_amount
              : line.undiscounted_total_price_net_amount,
          ) - (order.prices_entered_with_tax ? subtotalGross : subtotalNet);
        const nextGross = units(line.total_price_gross_amount) - gross;
        const nextTax = units(line.tax_amount) - tax;
        await db
          .update(schema.orderLine)
          .set({
            quantity_cancelled: line.quantity_cancelled + quantity,
            total_price_gross_amount: toNumeric(nextGross),
            tax_amount: toNumeric(nextTax),
            total_price_net_amount: toNumeric(nextGross - nextTax),
            line_subtotal_net_amount: toNumeric(units(line.line_subtotal_net_amount) - subtotalNet),
            line_subtotal_gross_amount: toNumeric(
              units(line.line_subtotal_gross_amount) - subtotalGross,
            ),
            undiscounted_total_price_net_amount: toNumeric(
              units(line.undiscounted_total_price_net_amount) - undiscountedNet,
            ),
            undiscounted_total_price_gross_amount: toNumeric(
              units(line.undiscounted_total_price_gross_amount) - undiscountedGross,
            ),
            order_discount_allocated_amount: toNumeric(
              units(line.order_discount_allocated_amount) - allocation,
            ),
            updated_at: now,
          })
          .where(eq(schema.orderLine.id, lineId));
        await deps.stock.deallocate(context, lineId, quantity);
        removed.push({ line, quantity, gross, tax });
      }
      for (const discount of orderScope) {
        const perLine = removedAllocations.get(discount.id);
        if (!perLine) continue;
        const allocations = discount.allocations.map((entry) => ({
          ...entry,
          amount: toNumeric(units(entry.amount) - (perLine.get(entry.order_line_id) ?? 0n)),
        }));
        const amount = units(discount.amount) - sum([...perLine.values()]);
        await db
          .update(schema.orderDiscount)
          .set({ amount: toNumeric(amount), allocations, updated_at: now })
          .where(eq(schema.orderDiscount.id, discount.id));
      }

      // Order totals from the lines (BR-F18-03); shipping is untouched.
      const after = await linesOf(order.id);
      const counted = countedLines(after);
      const total = (pick: (line: LineRow) => string) => sum(counted.map((l) => units(pick(l))));
      const subtotalNet = total((l) => l.line_subtotal_net_amount);
      const subtotalGross = total((l) => l.line_subtotal_gross_amount);
      const undiscountedNet = total((l) => l.undiscounted_total_price_net_amount);
      const undiscountedGross = total((l) => l.undiscounted_total_price_gross_amount);
      const totalNet = total((l) => l.total_price_net_amount) + units(order.shipping_net_amount);
      const totalGross =
        total((l) => l.total_price_gross_amount) + units(order.shipping_gross_amount);
      const orderDiscount =
        sum(orderScope.map((discount) => units(discount.amount))) -
        sum([...removedAllocations.values()].flatMap((perLine) => [...perLine.values()]));
      const lineDiscount = units(order.line_discount_amount) - removedLineDiscount;
      const nextLineDiscount = lineDiscount < 0n ? 0n : lineDiscount;
      const [row] = await db
        .update(schema.salesOrder)
        .set({
          subtotal_net_amount: toNumeric(subtotalNet),
          subtotal_gross_amount: toNumeric(subtotalGross),
          undiscounted_subtotal_net_amount: toNumeric(undiscountedNet),
          undiscounted_subtotal_gross_amount: toNumeric(undiscountedGross),
          undiscounted_total_net_amount: toNumeric(
            undiscountedNet + units(order.undiscounted_shipping_net_amount),
          ),
          undiscounted_total_gross_amount: toNumeric(
            undiscountedGross + units(order.undiscounted_shipping_gross_amount),
          ),
          total_net_amount: toNumeric(totalNet),
          total_gross_amount: toNumeric(totalGross),
          total_tax_amount: toNumeric(totalGross - totalNet),
          order_discount_amount: toNumeric(orderDiscount),
          line_discount_amount: toNumeric(nextLineDiscount),
          total_discount_amount: toNumeric(
            nextLineDiscount + orderDiscount + units(order.shipping_discount_amount),
          ),
          items_quantity: counted.reduce((n, l) => n + l.quantity - l.quantity_cancelled, 0),
          version: sql`${schema.salesOrder.version} + 1`,
          updated_at: now,
        })
        .where(eq(schema.salesOrder.id, order.id))
        .returning();
      let updated = row as OrderRow;
      assertMoneyInvariants(
        updated,
        after,
        await db
          .select()
          .from(schema.orderDiscount)
          .where(eq(schema.orderDiscount.order_id, order.id)),
      );

      const eventLines = removed.map((entry) => ({
        line_id: orlId(entry.line.id),
        sku: entry.line.sku,
        quantity: entry.quantity,
        amount: toNumeric(entry.gross),
        tax: toNumeric(entry.tax),
      }));
      await recordEvent(context, updated, 'cancelled', {
        is_customer_visible: true,
        data: {
          lines: eventLines,
          removed_gross: toNumeric(sum(removed.map((entry) => entry.gross))),
          refund: input.refund,
          notify_customer: input.notify_customer,
        },
      });

      // Settle: refund the overpayment, or void when nothing is left to authorize for.
      const settled = (await recomputePayment(deps, context, order.id))?.order ?? updated;
      const due = units(settled.amount_due);
      let refundId: string | null = null;
      if (due < 0n) {
        refundId = await refundCancellation(
          context,
          settled,
          input.refund,
          minOf(-due, units(settled.total_charged_amount)),
          removed.map((entry) => ({
            orderLineId: entry.line.id,
            quantity: entry.quantity,
            amount: entry.gross,
            tax: entry.tax,
          })),
          true,
        );
      }
      updated = await recomputeStatus(deps, context, settled);
      if (
        (units(settled.charge_basis_amount) === 0n || updated.status === 'cancelled') &&
        units(settled.total_authorized_amount) > 0n
      ) {
        await voidRemaining(context, updated);
      }
      updated = (await recomputePayment(deps, context, order.id))?.order ?? updated;

      const view = eventData(await presentOrder(await loadView(updated), new Set()));
      const options = { channelId: updated.channel_id, isTest: updated.is_test };
      await emitOrder(context, 'order.updated', updated.id, view, {
        ...options,
        changes: {
          lines: [null, eventLines],
          total_gross_amount: [order.total_gross_amount, updated.total_gross_amount],
        },
      });
      await emitOrder(
        context,
        'order.lines_cancelled',
        updated.id,
        {
          order_id: view.id,
          number: updated.number,
          currency: updated.currency,
          lines: removed.map((entry) => ({
            order_line_id: orlId(entry.line.id),
            quantity: entry.quantity,
            amount: formatAmount(entry.gross, places),
          })),
        },
        options,
      );
      await writeAudit(deps.audit, context, {
        operation: 'order.cancel_lines',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        before: { total_gross_amount: order.total_gross_amount },
        after: { total_gross_amount: updated.total_gross_amount },
        context: {
          lines: eventLines.map((line) => ({ line_id: line.line_id, quantity: line.quantity })),
          refund: input.refund,
          ...(refundId ? { refund_id: refundId } : {}),
        },
      });
      return present(updated, context);
    }) satisfies OperationHandler<typeof orderCancelLines>,
  };
}
