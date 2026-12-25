// F18 §9.11 storefront order API (slice F18.16, partial): the shopper's view of an order by the
// customer token or the order's public token, and self-cancellation within the channel's
// `customer_cancel_window_minutes`. The order history list is F14's `customer.orders_list`.
// Reorder and pay wait for F15/F16; the returns are in order-return-storefront.ts.
// Handlers: apps/api/src/orders/storefront.handlers.ts.
import { z } from 'zod';
import { ORDER_INVOICE_KIND_VALUES } from './order-invoice.js';
import {
  ORDER_CHARGE_STATUS_VALUES,
  ORDER_DELIVERY_TYPE_VALUES,
  ORDER_REFUND_STATUS_VALUES,
  ORDER_SHIPMENT_STATUS_VALUES,
  OrderAddressSchema,
  OrderTotalsSchema,
} from './orders.js';
import { registry } from './registry.js';

const STOREFRONT = {
  surface: 'storefront' as const,
  permissions: [] as string[],
  mcp: { exclude: true },
};

export const STOREFRONT_ORDER_STATUS_LABELS = [
  'awaiting_payment',
  'processing',
  'partially_shipped',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

const Decimal = z.string();

export const StorefrontOrderSchema = z.object({
  id: z.string(),
  number: z.string().nullable(),
  channel_id: z.string(),
  status_label: z.enum(STOREFRONT_ORDER_STATUS_LABELS),
  placed_at: z.iso.datetime().nullable(),
  cancelled_at: z.iso.datetime().nullable(),
  currency: z.string(),
  /** The order's language; the hosted order page (F30 §8.6) renders in it. */
  customer_locale: z.string(),
  customer_email: z.string().nullable(),
  billing_address: OrderAddressSchema.nullable(),
  shipping_address: OrderAddressSchema.nullable(),
  /** False when the addresses and email are masked (token without the matching email). */
  full_details: z.boolean(),
  lines: z.array(
    z.object({
      id: z.string(),
      product_name: z.string(),
      variant_name: z.string().nullable(),
      sku: z.string().nullable(),
      quantity: z.number().int(),
      quantity_cancelled: z.number().int(),
      quantity_fulfilled: z.number().int(),
      unit_price: Decimal,
      /** After the line's share of the order discounts (`order_discount_allocated`). */
      total_price: Decimal,
      /** The line's share of the order-level discounts; the line before them is the sum. */
      order_discount_allocated: Decimal,
      /** A bundle component names its bundle's line (F11.14); the bundle line is the sum of them. */
      bundle_parent_line_id: z.string().nullable(),
      /** The line's picture, for F09 `media.assets`; null without one. */
      thumbnail_asset_id: z.string().nullable(),
    }),
  ),
  totals: OrderTotalsSchema,
  /**
   * The order-level discounts by name (promotions, codes, loyalty points), each once. Line offers
   * and catalogue sales are already in the line prices; shipping discounts in the shipping price.
   */
  discounts: z.array(z.object({ name: z.string(), source: z.string(), amount: Decimal })),
  payment: z.object({
    charge_status: z.enum(ORDER_CHARGE_STATUS_VALUES),
    refund_status: z.enum(ORDER_REFUND_STATUS_VALUES),
    total_charged: Decimal,
    total_refunded: Decimal,
    amount_due: Decimal,
    /** Paid with gift cards (F13.12) and store credit (F13.14); the rest is `amount_due`. */
    gift_card_tender: Decimal,
    store_credit_tender: Decimal,
    payment_method_summary: z.string().nullable(),
    payment_due_at: z.string().nullable(),
  }),
  delivery: z.object({
    type: z.enum(ORDER_DELIVERY_TYPE_VALUES),
    method_name: z.string().nullable(),
  }),
  shipment_status: z.enum(ORDER_SHIPMENT_STATUS_VALUES),
  /**
   * The issued invoices, proformas and credit notes that have a file, newest first; empty while
   * the details are masked. `order.invoice_download` gives the file. The API always sends it.
   */
  invoices: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(ORDER_INVOICE_KIND_VALUES),
        number: z.string().nullable(),
        issued_on: z.string().nullable(),
      }),
    )
    .optional(),
  available_actions: z.object({
    cancel: z.boolean(),
    cancel_until: z.iso.datetime().nullable(),
  }),
});
export type StorefrontOrder = z.infer<typeof StorefrontOrderSchema>;

export const orderGetMine = registry.define({
  ...STOREFRONT,
  name: 'order.get_mine',
  kind: 'read_action',
  http: { method: 'GET', path: '/customer/me/orders/{id}' },
  title: 'Get one of my orders',
  summary:
    'An order of the signed-in shopper (X-Customer-Token) by `ord_…` id or number: lines, totals, payment and shipment state and the actions the shopper may take. No private metadata, costs, risk or internal notes. NOT_FOUND for an order of someone else.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: StorefrontOrderSchema,
});

export const orderGetByToken = registry.define({
  ...STOREFRONT,
  name: 'order.get_by_token',
  kind: 'read_action',
  http: { method: 'GET', path: '/orders/by-token/{token}' },
  title: 'Get an order by its link',
  summary:
    'The order of a guest order link (`public_token`). Addresses and email are masked unless `email` matches the order’s email (`full_details`). NOT_FOUND for an unknown token.',
  input: z.object({
    token: z.string().min(16).max(200),
    email: z.string().max(320).optional(),
  }),
  output: StorefrontOrderSchema,
});

export const orderInvoiceDownloadMine = registry.define({
  ...STOREFRONT,
  name: 'order.invoice_download',
  kind: 'read_action',
  http: { method: 'POST', path: '/orders/invoice-download' },
  title: 'Download my invoice',
  summary:
    'A URL of an issued document of the shopper’s order: a signed URL of the PDF (15 minutes) or the provider’s URL. With the customer token, or with the order link `token` and the order’s `email`, because the document shows the buyer’s address. NOT_FOUND for a document of someone else, one that is not issued or has no file yet.',
  input: z.object({
    invoice_id: z.string().min(1).max(100),
    token: z.string().min(16).max(200).optional(),
    email: z.string().max(320).optional(),
  }),
  output: z.object({ url: z.string(), expires_at: z.iso.datetime().nullable() }),
});

export const orderCancelMine = registry.define({
  ...STOREFRONT,
  name: 'order.cancel_mine',
  kind: 'action',
  http: { method: 'POST', path: '/orders/cancel' },
  title: 'Cancel my order',
  summary:
    'The shopper cancels an order within the channel’s `customer_cancel_window_minutes` while nothing is fulfilled: with the customer token and `id`, or with the order link `token` and the order’s `email`. Stock and discounts are released, authorizations voided and captured payments refunded; the reason recorded is `customer_request`. CANCEL_WINDOW_CLOSED after the window, CANNOT_CANCEL when the channel does not allow self-cancellation or the order is already being fulfilled, NOT_FOUND for an order of someone else.',
  input: z.object({
    id: z.string().min(1).max(100).optional(),
    token: z.string().min(16).max(200).optional(),
    email: z.string().max(320).optional(),
    reason: z.string().max(1000).optional(),
  }),
  output: StorefrontOrderSchema,
  externalEffects: true,
  moneyMoving: true,
});
