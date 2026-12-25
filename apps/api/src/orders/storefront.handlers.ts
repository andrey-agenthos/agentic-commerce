import {
  orderError,
  type Order,
  type OrderAddress,
  type StorefrontOrder,
  type orderCancelMine,
  type orderGetByToken,
  type orderGetMine,
  type orderInvoiceDownloadMine,
} from '@commerce/contracts';
import { and, db, desc, eq, schema, sql } from '@commerce/db';
import { ApiError, customerError } from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import type { cancelHandlers } from './cancel.js';
import { invoiceUrl } from './invoice-files.js';
import { oin } from './invoices.js';
import type { OrderDependencies } from './ports.js';
import { loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { notFound, ordId, uuidOf, type OrderRow } from './support.js';

// F18 §9.11 storefront order API (slice F18.16, partial): an order seen by its shopper through the
// customer token or the order link, its invoices, and self-cancellation (AC-F18-37, AC-F18-38).

type Canceller = ReturnType<typeof cancelHandlers>['cancelWhole'];

const MINUTE_MS = 60 * 1000;
const sameEmail = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

const initial = (value: string | null) => (value ? `${value.slice(0, 1)}.` : null);

/** Masked address: initials, city and country only (§9.11 `get_by_token`). */
function mask(address: OrderAddress | null): OrderAddress | null {
  if (!address) return null;
  return {
    first_name: initial(address.first_name),
    last_name: initial(address.last_name),
    company_name: null,
    street_address_1: '***',
    street_address_2: null,
    city: address.city,
    city_area: null,
    postal_code: null,
    country: address.country,
    country_area: null,
    phone: null,
    vat_id: null,
  };
}

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

/** §9.11 status labels, derived from the order's facts. */
function statusLabel(order: Order): StorefrontOrder['status_label'] {
  if (order.status === 'cancelled' || order.status === 'expired') return 'cancelled';
  if (order.payment.refund_status === 'full') return 'refunded';
  if (order.payment.charge_status === 'none' && order.payment.payment_due_at !== null) {
    return 'awaiting_payment';
  }
  switch (order.shipment_status) {
    case 'partially_shipped':
    case 'partially_delivered':
      return 'partially_shipped';
    case 'shipped':
      return 'shipped';
    case 'delivered':
      return 'delivered';
    case 'none':
    case 'not_applicable':
      return 'processing';
  }
}

/** When the shopper may still cancel; null when self-cancellation is not offered now. */
async function cancelUntil(row: OrderRow): Promise<Date | null> {
  if (row.status !== 'unconfirmed' && row.status !== 'unfulfilled') return null;
  const settings = await loadOrderSettings(row.channel_id);
  const window = settings.customer_cancel_window_minutes;
  if (window === null || row.placed_at === null) return null;
  return new Date(row.placed_at.getTime() + window * MINUTE_MS);
}

/** Issued documents with a file; they show the buyer's address, so not while it is masked. */
async function invoicesOf(orderId: string) {
  const i = schema.orderInvoice;
  const rows = await db
    .select({ id: i.id, kind: i.kind, number: i.number, issued_on: i.issued_on })
    .from(i)
    .where(
      and(
        eq(i.order_id, orderId),
        eq(i.status, 'issued'),
        sql`(${i.asset_id} is not null or ${i.external_url} is not null)`,
      ),
    )
    .orderBy(desc(i.created_at));
  return rows.map((row) => ({ ...row, id: oin(row.id) }));
}

async function present(row: OrderRow, full: boolean, now: Date): Promise<StorefrontOrder> {
  const order = await presentOrder(await loadView(row), new Set());
  const until = await cancelUntil(row);
  return {
    id: order.id,
    number: order.number,
    channel_id: order.channel.id,
    status_label: statusLabel(order),
    placed_at: order.placed_at,
    cancelled_at: order.cancelled_at,
    currency: order.currency,
    customer_locale: order.customer_locale,
    customer_email: full ? order.customer_email : maskEmail(order.customer_email),
    billing_address: full ? order.billing_address : mask(order.billing_address),
    shipping_address: full ? order.shipping_address : mask(order.shipping_address),
    full_details: full,
    lines: order.lines.map((line) => ({
      id: line.id,
      product_name: line.translated_product_name ?? line.product_name,
      variant_name: line.translated_variant_name ?? line.variant_name,
      sku: line.sku,
      quantity: line.quantity,
      quantity_cancelled: line.quantity_cancelled,
      quantity_fulfilled: line.quantity_fulfilled,
      unit_price: line.unit_price.gross,
      total_price: line.total_price.gross,
      order_discount_allocated: line.order_discount_allocated,
      bundle_parent_line_id: line.bundle_parent_line_id,
      thumbnail_asset_id: line.thumbnail_asset_id,
    })),
    totals: order.totals,
    discounts: order.discounts
      .filter((discount) => discount.scope === 'order' && Number(discount.amount) > 0)
      .map((discount) => ({
        name: discount.translated_name ?? discount.name,
        source: discount.source,
        amount: discount.amount,
      })),
    payment: {
      charge_status: order.payment.charge_status,
      refund_status: order.payment.refund_status,
      total_charged: order.payment.total_charged,
      total_refunded: order.payment.total_refunded,
      amount_due: order.payment.amount_due,
      gift_card_tender: order.payment.gift_card_tender,
      store_credit_tender: order.payment.store_credit_tender,
      payment_method_summary: order.payment.payment_method_summary,
      payment_due_at: order.payment.payment_due_at,
    },
    delivery: { type: order.delivery.type, method_name: order.delivery.method?.name ?? null },
    shipment_status: order.shipment_status,
    invoices: full ? await invoicesOf(row.id) : [],
    available_actions: {
      cancel: until !== null && until.getTime() > now.getTime(),
      cancel_until: until === null ? null : until.toISOString(),
    },
  };
}

function customerIdOf(context: OperationContext): string {
  const shopper = context.customer;
  if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
  return shopper.customerId;
}

async function selectOrder(where: ReturnType<typeof eq>, lock: boolean) {
  const query = db.select().from(schema.salesOrder).where(where).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row && row.status !== 'draft' ? row : undefined;
}

/** The signed-in shopper's order by `ord_…`, `#number` or number. */
async function mine(context: OperationContext, ref: string, lock = false): Promise<OrderRow> {
  const environment = environmentOf(context);
  const customerId = customerIdOf(context);
  const id = uuidOf('ord', ref);
  const where =
    id === undefined
      ? eq(schema.salesOrder.number, ref.replace(/^#/, '').replace(/^number:/, ''))
      : eq(schema.salesOrder.id, id);
  const row = await selectOrder(
    and(eq(schema.salesOrder.environment_id, environment.id), where) as ReturnType<typeof eq>,
    lock,
  );
  if (!row || row.customer_id !== customerId) throw notFound('id');
  return row;
}

async function byToken(context: OperationContext, token: string, lock = false) {
  const environment = environmentOf(context);
  const row = await selectOrder(
    and(
      eq(schema.salesOrder.environment_id, environment.id),
      eq(schema.salesOrder.public_token, token),
    ) as ReturnType<typeof eq>,
    lock,
  );
  if (!row) throw notFound('token');
  return row;
}

export function storefrontOrderHandlers(
  deps: OrderDependencies,
  cancelWhole: Canceller,
  handlers: OperationHandlers,
) {
  const getMine: OperationHandler<typeof orderGetMine> = async (input, context) =>
    present(await mine(context, input.id), true, deps.now());

  const getByToken: OperationHandler<typeof orderGetByToken> = async (input, context) => {
    const row = await byToken(context, input.token);
    return present(row, sameEmail(input.email, row.customer_email), deps.now());
  };

  const cancelMine: OperationHandler<typeof orderCancelMine> = async (input, context) => {
    let row: OrderRow;
    if (input.token !== undefined) {
      row = await byToken(context, input.token, true);
      if (!sameEmail(input.email, row.customer_email)) throw notFound('token');
    } else if (input.id !== undefined) {
      row = await mine(context, input.id, true);
    } else {
      throw new ApiError({ code: 'INVALID', field: 'id', details: { reason: 'required' } });
    }
    const now = deps.now();
    const until = await cancelUntil(row);
    if (until === null) throw orderError('CANNOT_CANCEL', 'id');
    if (until.getTime() <= now.getTime()) throw orderError('CANCEL_WINDOW_CLOSED', 'id');
    let cancelled: OrderRow;
    try {
      cancelled = await cancelWhole(context, row, {
        reason: 'customer_request',
        note: input.reason,
        refund: 'auto',
        notify_customer: true,
      });
    } catch (error) {
      if (error instanceof ApiError && error.items[0]?.code === 'ORDER_HAS_FULFILLMENTS') {
        throw orderError('CANNOT_CANCEL', 'id');
      }
      throw error;
    }
    return present(cancelled, true, now);
  };

  const invoiceDownload: OperationHandler<typeof orderInvoiceDownloadMine> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const id = uuidOf('oin', input.invoice_id);
    const [invoice] =
      id === undefined
        ? []
        : await db
            .select()
            .from(schema.orderInvoice)
            .where(
              and(
                eq(schema.orderInvoice.id, id),
                eq(schema.orderInvoice.environment_id, environment.id),
                eq(schema.orderInvoice.status, 'issued'),
              ),
            )
            .limit(1);
    if (!invoice) throw notFound('invoice_id');
    if (input.token === undefined) {
      await mine(context, ordId(invoice.order_id)).catch((error: unknown) => {
        if (error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND') {
          throw notFound('invoice_id');
        }
        throw error;
      });
    } else {
      const order = await byToken(context, input.token);
      if (order.id !== invoice.order_id) throw notFound('invoice_id');
      if (!sameEmail(input.email, order.customer_email)) throw notFound('token');
    }
    const url = await invoiceUrl(handlers, context, invoice, deps.now());
    if (url === null) throw notFound('invoice_id');
    return url;
  };

  return { getMine, getByToken, cancelMine, invoiceDownload };
}
