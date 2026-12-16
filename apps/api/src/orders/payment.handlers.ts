import {
  orderError,
  type Order,
  type orderCapture,
  type orderMarkAsPaid,
  type orderVoid,
} from '@commerce/contracts';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { minOf, parseAmount, toNumeric } from '../payments/money.js';
import { recomputePayment } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { findOrder, invalid, recordEvent, type OrderRow } from './support.js';

// F18 §9.2 payment operations (slice F18.3): capture, void and mark as paid. They call the F16
// contracts (§9.7) in the same transaction; F16 recomputes the transactions and calls back
// `order.on_payment_status_changed`, so the order's statuses are current when the call returns.

const OPEN = new Set(['unconfirmed', 'unfulfilled', 'partially_fulfilled', 'fulfilled']);

export function paymentHandlers(deps: OrderDependencies) {
  const present = async (order: OrderRow, context: OperationContext): Promise<Order> =>
    presentOrder(await loadView(order), context.principal.permissions);

  /** The order after F16's callback, recomputed once more in case F16 had nothing to report. */
  const settle = async (order: OrderRow, context: OperationContext) =>
    (await recomputePayment(deps, context, order.id))?.order ?? order;

  return {
    capture: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      // BR-F18-19: a hold blocks capture.
      if (order.is_on_hold) throw orderError('ORDER_ON_HOLD', 'id');
      const current = (await recomputePayment(deps, context, order.id))?.order ?? order;
      const authorized = parseAmount(current.total_authorized_amount);
      if (authorized <= 0n) throw orderError('NOTHING_TO_CAPTURE', 'id');
      const due = parseAmount(current.amount_due);
      const amount =
        input.amount === undefined
          ? due > 0n
            ? minOf(authorized, due)
            : authorized
          : parseAmount(input.amount);
      if (amount <= 0n) throw invalid('amount', 'must_be_positive');
      if (amount > authorized) {
        throw invalid('amount', 'exceeds_authorized', { authorized: toNumeric(authorized) });
      }
      const requests = await deps.payments.capture(context, order.id, amount);
      await recordEvent(context, order, 'payment_charge_requested', {
        data: {
          amount: toNumeric(amount),
          transactions: requests.map((request) => ({
            transaction_id: request.transactionId,
            amount: toNumeric(request.amount),
            status: request.status,
          })),
        },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.capture',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        context: { amount: toNumeric(amount), requests: requests.length },
      });
      return present(await settle(order, context), context);
    }) satisfies OperationHandler<typeof orderCapture>,

    void: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      const current = (await recomputePayment(deps, context, order.id))?.order ?? order;
      if (parseAmount(current.total_authorized_amount) <= 0n) {
        throw orderError('NOTHING_TO_VOID', 'id');
      }
      const requests = await deps.payments.voidRemaining(context, order.id);
      await recordEvent(context, order, 'payment_cancel_requested', {
        data: {
          transactions: requests.map((request) => ({
            transaction_id: request.transactionId,
            amount: toNumeric(request.amount),
            status: request.status,
          })),
        },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.void',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        context: { requests: requests.length },
      });
      return present(await settle(order, context), context);
    }) satisfies OperationHandler<typeof orderVoid>,

    markAsPaid: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      const settings = await loadOrderSettings(order.channel_id);
      if (!settings.allow_mark_as_paid) throw orderError('MARK_AS_PAID_DISABLED', 'id');
      if (!OPEN.has(order.status)) throw orderError('NOTHING_DUE', 'id');
      const current = (await recomputePayment(deps, context, order.id))?.order ?? order;
      const due = parseAmount(current.amount_due);
      if (due <= 0n) throw orderError('NOTHING_DUE', 'id');
      const amount = input.amount === undefined ? due : parseAmount(input.amount);
      if (amount <= 0n) throw invalid('amount', 'must_be_positive');
      const request = await deps.payments.markAsPaid(context, {
        orderId: order.id,
        amount,
        reference: input.reference,
      });
      await recordEvent(context, order, 'marked_as_paid', {
        message: input.note ?? null,
        transaction_id: request.transactionId,
        data: { transaction_reference: input.reference, amount: toNumeric(amount) },
      });
      await writeAudit(deps.audit, context, {
        operation: 'order.mark_as_paid',
        action: 'update',
        resource: { type: 'order', id: order.id, display: order.number ?? order.id },
        context: {
          amount: toNumeric(amount),
          reference: input.reference,
          ...(input.note ? { note: input.note } : {}),
        },
      });
      return present(await settle(order, context), context);
    }) satisfies OperationHandler<typeof orderMarkAsPaid>,
  };
}
