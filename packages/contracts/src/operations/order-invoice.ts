import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

// F18 §9.7 invoices and credit notes (slice F18.13): documents of an order issued by the internal
// numbering, an invoice app (`invoice.generate`), an F24 connector or uploaded by staff (§8.16,
// BR-F18-67…71), credit notes for refunds, sending and download.

const Reference = z.string().min(1).max(300);
const Amount = z.string();
const IsoDate = z.iso.date();

export const ORDER_INVOICE_KIND_VALUES = ['invoice', 'credit_note', 'proforma'] as const;
export const ORDER_INVOICE_STATUS_VALUES = ['requested', 'issued', 'failed', 'voided'] as const;
export const ORDER_INVOICE_PROVIDER_VALUES = [
  'internal',
  'app',
  'integration',
  'manual_upload',
  'external_url',
] as const;

const InvoiceLineSchema = z.object({
  name: z.string(),
  sku: z.string().nullable(),
  quantity: z.number().int(),
  unit_net: Amount,
  tax_rate: Amount,
  net: Amount,
  tax: Amount,
  gross: Amount,
});

/** What the document says (§5.13 `content_snapshot`): kept for the renderer and for audits. */
export const InvoiceContentSchema = z.object({
  seller: z.record(z.string(), z.unknown()),
  buyer: z.record(z.string(), z.unknown()),
  lines: z.array(InvoiceLineSchema),
  shipping: z
    .object({ name: z.string(), net: Amount, tax: Amount, gross: Amount, tax_rate: Amount })
    .nullable(),
  discount_amount: Amount,
  /** Credit notes: fees less the manual adjustment of the refund (0 on invoices). */
  adjustment_amount: Amount,
  tax_summary: z.array(z.object({ tax_rate: Amount, net: Amount, tax: Amount, gross: Amount })),
  totals: z.object({ net: Amount, tax: Amount, gross: Amount }),
  payment: z.object({
    status: z.string(),
    method: z.string().nullable(),
    paid_at: z.string().nullable(),
  }),
  notes: z.string().nullable(),
});

export const OrderInvoiceSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  kind: z.enum(ORDER_INVOICE_KIND_VALUES),
  number: z.string().nullable(),
  status: z.enum(ORDER_INVOICE_STATUS_VALUES),
  provider: z.enum(ORDER_INVOICE_PROVIDER_VALUES),
  app_id: z.string().nullable(),
  refund_id: z.string().nullable(),
  corrects_invoice_id: z.string().nullable(),
  issued_on: IsoDate.nullable(),
  sale_date: IsoDate.nullable(),
  due_on: IsoDate.nullable(),
  currency: z.string(),
  total_net_amount: Amount.nullable(),
  total_tax_amount: Amount.nullable(),
  total_gross_amount: Amount.nullable(),
  content: InvoiceContentSchema.nullable(),
  /** A file is there to download (a private asset or the provider's URL). */
  has_document: z.boolean(),
  external_url: z.string().nullable(),
  external_id: z.string().nullable(),
  error_message: z.string().nullable(),
  sent_at: z.iso.datetime().nullable(),
  sent_to: z.string().nullable(),
  sent_count: z.number().int(),
  voided_at: z.iso.datetime().nullable(),
  void_reason: z.string().nullable(),
  available_actions: z.array(z.string()),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type OrderInvoice = z.infer<typeof OrderInvoiceSchema>;

export const orderInvoiceList = registry.define({
  name: 'order_invoice.list',
  surface: 'admin',
  kind: 'list',
  title: 'List invoices',
  summary:
    'Invoices, proformas and credit notes, newest first. Filter by order, kind and status; `search` matches the number.',
  input: listInput({
    order_id: Reference.optional(),
    kind: z.enum(ORDER_INVOICE_KIND_VALUES).optional(),
    status: z.enum(ORDER_INVOICE_STATUS_VALUES).optional(),
  }),
  output: listOutput(OrderInvoiceSchema),
  permissions: ['orders:read'],
});

export const orderInvoiceGet = registry.define({
  name: 'order_invoice.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an invoice',
  summary: 'An invoice or credit note with its content and the actions its status allows.',
  input: z.object({ id: Reference }),
  output: OrderInvoiceSchema,
  permissions: ['orders:read'],
});

export const orderInvoiceRequest = registry.define({
  name: 'order_invoice.request',
  surface: 'admin',
  kind: 'create',
  title: 'Request an invoice',
  summary:
    'Issues an invoice or proforma through the channel’s invoice provider (§8.16): the internal numbering issues it at once with the next number of the F05 format and draws its PDF; an invoice app answers through `invoice.generate` (or later with `order_invoice.update`); a failed attempt is `failed` and can be retried. INVOICE_PROVIDER_NOT_CONFIGURED without a provider; INVOICE_ALREADY_EXISTS when the order has an issued invoice (BR-F18-68).',
  input: z.object({
    order_id: Reference,
    kind: z.enum(['invoice', 'proforma']).default('invoice'),
  }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/order-invoice' },
});

export const orderInvoiceCreateCreditNote = registry.define({
  name: 'order_invoice.create_credit_note',
  surface: 'admin',
  kind: 'create',
  title: 'Create a credit note',
  summary:
    'A credit note for a succeeded refund, correcting the latest issued invoice with the refunded lines, shipping and adjustment as negative amounts (BR-F18-69). NO_INVOICE_TO_CORRECT without an issued invoice; CONFLICT when the refund has one.',
  input: z.object({ order_id: Reference, refund_id: Reference }),
  output: OrderInvoiceSchema,
  permissions: ['orders:refund'],
  http: { method: 'POST', path: '/order-invoice/credit-note' },
});

export const orderInvoiceUpload = registry.define({
  name: 'order_invoice.upload',
  surface: 'admin',
  kind: 'create',
  title: 'Upload an invoice',
  summary:
    'Records a document issued elsewhere: its number and the uploaded PDF (`asset_id`, a private F09 asset; INVALID `not_private` for a public one) or the provider’s `external_url`. Issued at once; the number is unique per kind (UNIQUE).',
  input: z.object({
    order_id: Reference,
    kind: z.enum(ORDER_INVOICE_KIND_VALUES).default('invoice'),
    number: z.string().min(1).max(64),
    asset_id: Reference.optional(),
    external_url: z.url().max(2000).optional(),
    issued_on: IsoDate,
    total_gross_amount: z
      .string()
      .regex(/^-?\d{1,15}(\.\d{1,4})?$/)
      .optional(),
  }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/order-invoice/upload' },
});

export const orderInvoiceUpdate = registry.define({
  name: 'order_invoice.update',
  surface: 'admin',
  kind: 'update',
  title: 'Complete an invoice',
  summary:
    'For invoice apps finishing an asynchronous `invoice.generate` (and staff fixing a failed one): sets the number, the document (`asset_id` or `external_url`) and `status` `issued`, or `failed` with `error_message`. STATE_TRANSITION unless `requested` or `failed`.',
  input: z.object({
    id: Reference,
    status: z.enum(['issued', 'failed']).optional(),
    number: z.string().min(1).max(64).optional(),
    asset_id: Reference.optional(),
    external_url: z.url().max(2000).optional(),
    external_id: z.string().min(1).max(200).optional(),
    error_message: z.string().min(1).max(2000).optional(),
  }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  http: { method: 'PATCH', path: '/order-invoice/{id}' },
});

export const orderInvoiceRetry = registry.define({
  name: 'order_invoice.retry',
  surface: 'admin',
  kind: 'action',
  title: 'Retry an invoice',
  summary:
    'Asks the provider again for a `failed` invoice or credit note (STATE_TRANSITION otherwise). The platform itself tries three more times, after 1, 5 and 30 minutes.',
  input: z.object({ id: Reference }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/order-invoice/{id}/retry' },
});

export const orderInvoiceSend = registry.define({
  name: 'order_invoice.send',
  surface: 'admin',
  kind: 'action',
  title: 'Send an invoice',
  summary:
    'E-mails the document with a download link to the order e-mail or `to_email` (F19 `order_invoice`). INVOICE_NOT_ISSUED unless issued.',
  input: z.object({ id: Reference, to_email: z.email().max(254).optional() }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  http: { method: 'POST', path: '/order-invoice/{id}/send' },
});

export const orderInvoiceVoid = registry.define({
  name: 'order_invoice.void',
  surface: 'admin',
  kind: 'action',
  title: 'Void an invoice',
  summary:
    'Marks an issued invoice void with a reason; it keeps its number (BR-F18-68) and a new invoice can be issued. STATE_TRANSITION unless issued.',
  input: z.object({ id: Reference, reason: z.string().min(1).max(500) }),
  output: OrderInvoiceSchema,
  permissions: ['orders:write'],
  destructive: true,
  http: { method: 'POST', path: '/order-invoice/{id}/void' },
});

export const orderInvoiceDownload = registry.define({
  name: 'order_invoice.download',
  surface: 'admin',
  kind: 'read_action',
  title: 'Download an invoice',
  summary:
    'A URL of the document: a signed URL of its private file (15 minutes) or the provider’s URL. NOT_FOUND while there is no document.',
  input: z.object({ id: Reference }),
  output: z.object({ url: z.string(), expires_at: z.iso.datetime().nullable() }),
  permissions: ['orders:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const SAMPLE_INVOICE: OrderInvoice = {
  id: 'oin_01JF000000000000000000000',
  order_id: 'ord_01JF000000000000000000000',
  kind: 'invoice',
  number: 'INV-2026-0001',
  status: 'issued',
  provider: 'internal',
  app_id: null,
  refund_id: null,
  corrects_invoice_id: null,
  issued_on: '2026-12-03',
  sale_date: '2026-12-03',
  due_on: null,
  currency: 'BAM',
  total_net_amount: '100.00',
  total_tax_amount: '17.00',
  total_gross_amount: '117.00',
  content: null,
  has_document: false,
  external_url: null,
  external_id: null,
  error_message: null,
  sent_at: null,
  sent_to: null,
  sent_count: 0,
  voided_at: null,
  void_reason: null,
  available_actions: ['send', 'void'],
  version: 1,
  created_at: '2026-12-03T09:00:00.000Z',
  updated_at: '2026-12-03T09:00:00.000Z',
};

const invoiceEvent = (suffix: string, description: string) =>
  eventRegistry.define({
    type: `order.invoice.${suffix}`,
    emitterModule: 'F18',
    subjectType: 'order_invoice',
    description,
    data: OrderInvoiceSchema,
    sample: SAMPLE_INVOICE,
    requiredPermission: 'orders:read',
  });

export const orderInvoiceRequested = invoiceEvent(
  'requested',
  'An invoice, proforma or credit note was requested from the invoice provider.',
);
export const orderInvoiceIssued = invoiceEvent(
  'issued',
  'An invoice, proforma or credit note was issued with its number.',
);
export const orderInvoiceFailed = invoiceEvent(
  'failed',
  'The invoice provider could not issue a document; staff can retry it.',
);
/** With what the e-mail needs of the order: a draft has no `order.get`. */
export const orderInvoiceSent = eventRegistry.define({
  type: 'order.invoice.sent',
  emitterModule: 'F18',
  subjectType: 'order_invoice',
  description: 'A document is to be e-mailed to `sent_to`.',
  data: OrderInvoiceSchema.extend({
    order: z.object({
      id: z.string(),
      /** The order number, or the draft number while it is a draft. */
      number: z.string().nullable(),
      customer_locale: z.string(),
    }),
  }),
  sample: {
    ...SAMPLE_INVOICE,
    sent_to: 'customer@example.com',
    sent_count: 1,
    order: { id: SAMPLE_INVOICE.order_id, number: '1042', customer_locale: 'bs' },
  },
  requiredPermission: 'orders:read',
});
export const orderInvoiceVoided = invoiceEvent('voided', 'An issued invoice was voided.');
