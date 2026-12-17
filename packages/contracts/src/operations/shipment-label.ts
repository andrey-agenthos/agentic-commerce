// F17 §9.6 shipment labels (slice F17.10): quote, purchase, void, read and download labels of F18
// fulfillments, bulk purchase, and the label events of §10.1. Handlers: apps/api/src/shipping/labels.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { CARRIER_LABEL_FORMATS, CARRIER_LABEL_SIZES } from './carrier-account.js';
import { registry } from './registry.js';

export const LABEL_STATUS_VALUES = [
  'pending',
  'purchased',
  'failed',
  'void_requested',
  'voided',
  'void_failed',
] as const;
export const LABEL_VOID_REFUND_VALUES = [
  'not_applicable',
  'pending',
  'refunded',
  'rejected',
] as const;
export const TRACKING_STATUS_VALUES = [
  'label_created',
  'in_transit',
  'out_for_delivery',
  'available_for_pickup',
  'delivered',
  'exception',
  'returned',
  'cancelled',
] as const;
/** §14 limits. */
export const MAX_LABELS_PER_FULFILLMENT = 20;
export const MAX_LABEL_PARCELS = 50;
export const MAX_BULK_LABELS = 100;

const Json = z.record(z.string(), z.unknown());
const Reference = z.string().min(1).max(300);
const Amount = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

/** §5.13.1 one parcel of a label. Sides and weights in mm and grams. */
export const LabelParcelSchema = z.object({
  index: z.number().int(),
  tracking_number: z.string().nullable(),
  package_id: z.string().nullable(),
  carrier_package_code: z.string().nullable(),
  length_mm: z.number().nullable(),
  width_mm: z.number().nullable(),
  height_mm: z.number().nullable(),
  weight_grams: z.number(),
  billable_weight_grams: z.number().nullable(),
  reference: z.string().nullable(),
  items: z.array(z.object({ order_line_id: z.string(), quantity: z.number().int() })),
  label_page: z.number().int().nullable(),
});
export type LabelParcel = z.infer<typeof LabelParcelSchema>;

/** A parcel staff enter or adjust in the label dialog (§12.8 step 1). */
export const LabelParcelInput = z.object({
  package_id: Nullable(Reference),
  length_mm: z.number().positive().max(10_000).optional(),
  width_mm: z.number().positive().max(10_000).optional(),
  height_mm: z.number().positive().max(10_000).optional(),
  weight_grams: z.number().positive().max(10_000_000),
  reference: z.string().min(1).max(100).optional(),
  items: z
    .array(z.object({ order_line_id: Reference, quantity: z.number().int().min(1) }))
    .max(500)
    .optional(),
});
export type LabelParcelInputValue = z.infer<typeof LabelParcelInput>;

const LabelAddressSchema = Json;

export const ShipmentLabelSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  fulfillment_id: z.string().nullable(),
  return_id: z.string().nullable(),
  is_return: z.boolean(),
  carrier_account: z.object({ id: z.string(), name: z.string().nullable() }),
  carrier: z.string(),
  service_code: z.string(),
  service_name: z.string(),
  status: z.enum(LABEL_STATUS_VALUES),
  tracking_number: z.string().nullable(),
  tracking_url: z.string().nullable(),
  parcels: z.array(LabelParcelSchema),
  label_format: z.enum(CARRIER_LABEL_FORMATS),
  label_size: z.enum(CARRIER_LABEL_SIZES),
  /** Whether a label file is stored (F09 private asset) and can be downloaded. */
  has_label_file: z.boolean(),
  return_code: z.string().nullable(),
  pickup_point: z.object({ provider: z.string(), external_id: z.string() }).nullable(),
  sender_address: LabelAddressSchema,
  recipient_address: LabelAddressSchema,
  recipient_email: z.string().nullable(),
  recipient_phone: z.string().nullable(),
  declared_value_amount: z.string().nullable(),
  insurance_amount: z.string().nullable(),
  cod_amount: z.string().nullable(),
  /** What the carrier charges the merchant. */
  cost: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  cost_breakdown: z.array(z.object({ code: z.string(), label: z.string(), amount: z.string() })),
  rate_reference: z.string().nullable(),
  external_shipment_id: z.string().nullable(),
  idempotency_key: z.string(),
  purchased_at: z.string().nullable(),
  voided_at: z.string().nullable(),
  void_refund_status: z.enum(LABEL_VOID_REFUND_VALUES),
  error: z
    .object({
      code: z.string(),
      message: z.string().nullable(),
    })
    .nullable(),
  tracking_status: z.enum(TRACKING_STATUS_VALUES).nullable(),
  tracking_status_at: z.string().nullable(),
  estimated_delivery_on: z.string().nullable(),
  delivered_at: z.string().nullable(),
  metadata: Json,
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ShipmentLabel = z.infer<typeof ShipmentLabelSchema>;

export const LabelQuoteSchema = z.object({
  carrier_account: z.object({ id: z.string(), name: z.string(), carrier: z.string() }),
  service_code: z.string(),
  service_name: z.string(),
  amount: z.string(),
  currency: z.string(),
  transit_days_min: z.number().int().nullable(),
  transit_days_max: z.number().int().nullable(),
  estimated_delivery_on: z.string().nullable(),
  rate_reference: z.string().nullable(),
});
export type LabelQuote = z.infer<typeof LabelQuoteSchema>;

const PurchaseOptions = {
  label_format: z.enum(CARRIER_LABEL_FORMATS).optional(),
  label_size: z.enum(CARRIER_LABEL_SIZES).optional(),
  insurance_amount: Amount.optional(),
  cod_amount: Amount.optional(),
  signature_required: z.boolean().optional(),
  /** Overrides the pickup point of the order's delivery (lockers). */
  pickup_point: z
    .object({
      provider: z
        .string()
        .regex(/^[a-z0-9_]{2,40}$/)
        .optional(),
      external_id: z.string().min(1).max(64),
    })
    .optional(),
  reference: z.string().min(1).max(100).optional(),
};

export const shipmentLabelQuote = registry.define({
  name: 'shipment_label.quote',
  surface: 'admin',
  kind: 'read_action',
  title: 'Quote shipping labels',
  summary:
    'Prices a label for a fulfillment across the active carrier accounts with labels and rates (or one `carrier_account_id`, optionally limited to `service_codes`). Parcels default to the packing of the fulfillment’s units (§8.7). Returns the quotes, the accounts that failed, the parcels used, the service mapped from the order’s shipping method (`suggested`) and what the customer paid for shipping. Read-only; nothing is bought.',
  input: z.object({
    fulfillment_id: Reference,
    carrier_account_id: Nullable(Reference),
    service_codes: z.array(z.string().min(1).max(100)).max(50).optional(),
    parcels: z.array(LabelParcelInput).min(1).max(MAX_LABEL_PARCELS).optional(),
  }),
  output: z.object({
    quotes: z.array(LabelQuoteSchema),
    failures: z.array(
      z.object({ carrier_account_id: z.string(), code: z.string(), message: z.string() }),
    ),
    parcels: z.array(LabelParcelSchema),
    suggested: z.object({ carrier_account_id: z.string(), service_code: z.string() }).nullable(),
    customer_paid: z.object({ amount: z.string(), currency: z.string() }),
  }),
  permissions: ['shipping:labels'],
  externalEffects: true,
});

export const shipmentLabelPurchase = registry.define({
  name: 'shipment_label.purchase',
  surface: 'admin',
  kind: 'action',
  title: 'Buy a shipping label',
  summary:
    'Buys a label for a fulfillment (pending, fulfilled or shipped) through a carrier account with labels (§8.14). Parcels default to the packing of the fulfillment’s units; the recipient is the order’s shipping address (or its pickup point), the sender the fulfillment warehouse (or the account’s custom sender). Idempotent by `idempotency_key`: a repeated key returns the same label without calling the carrier again. A second label for a fulfillment that has one needs `allow_additional` (LABEL_ALREADY_EXISTS otherwise). On success the tracking number is set on the fulfillment, which is marked shipped when `mark_as_shipped` (default: the channel’s `mark_shipped_on_label_purchase`). A refused purchase records a failed label and answers LABEL_PURCHASE_FAILED or CARRIER_VALIDATION. Costs money at the carrier.',
  input: z.object({
    fulfillment_id: Reference,
    carrier_account_id: Reference,
    service_code: z.string().min(1).max(100),
    parcels: z.array(LabelParcelInput).min(1).max(MAX_LABEL_PARCELS).optional(),
    ...PurchaseOptions,
    rate_reference: z.string().min(1).max(500).optional(),
    idempotency_key: z.string().min(1).max(200).optional(),
    allow_additional: z.boolean().optional(),
    mark_as_shipped: z.boolean().optional(),
    notify_customer: z.boolean().optional(),
  }),
  output: ShipmentLabelSchema,
  permissions: ['shipping:labels', 'orders:fulfill'],
  destructive: true,
  externalEffects: true,
  moneyMoving: true,
  mcp: {
    dryRun: false,
    notes: 'Costs money at the carrier. Quote first with shipment_label_quote.',
  },
});

export const shipmentLabelBulkPurchase = registry.define({
  name: 'shipment_label.bulk_purchase',
  surface: 'admin',
  kind: 'action',
  title: 'Buy shipping labels in bulk',
  summary:
    'Buys labels for up to 100 fulfillments, each independently. Without `carrier_account_id`/`service_code` an item uses its shipping method’s carrier account and service (`use_method_defaults`). `dry_run: true` quotes every item and returns the total estimated cost and the items needing attention without buying anything. Each item reports its label or its error.',
  input: z.object({
    items: z
      .array(
        z.object({
          fulfillment_id: Reference,
          carrier_account_id: Nullable(Reference),
          service_code: z.string().min(1).max(100).optional(),
          use_method_defaults: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(MAX_BULK_LABELS),
    dry_run: z.boolean().optional(),
    label_format: z.enum(CARRIER_LABEL_FORMATS).optional(),
  }),
  output: z.object({
    dry_run: z.boolean(),
    items: z.array(
      z.object({
        fulfillment_id: z.string(),
        carrier_account_id: z.string().nullable(),
        service_code: z.string().nullable(),
        quote: z.object({ amount: z.string(), currency: z.string() }).nullable(),
        label: ShipmentLabelSchema.nullable(),
        error: z
          .object({ code: z.string(), message: z.string(), details: Json.nullable() })
          .nullable(),
      }),
    ),
    /** Estimated (dry run) or charged cost per currency. */
    totals: z.array(z.object({ amount: z.string(), currency: z.string() })),
    succeeded: z.number().int(),
    failed: z.number().int(),
  }),
  permissions: ['shipping:labels', 'orders:fulfill'],
  destructive: true,
  externalEffects: true,
  moneyMoving: true,
  bulk: true,
  mcp: { dryRun: false, notes: 'Costs money at the carrier. Run with dry_run: true first.' },
});

export const shipmentLabelVoid = registry.define({
  name: 'shipment_label.void',
  surface: 'admin',
  kind: 'action',
  title: 'Void a shipping label',
  summary:
    'Voids a purchased label at the carrier while it has not moved (tracking status none or label created) and the carrier supports voiding (BR-F17-38): VOID_NOT_ALLOWED otherwise. The label becomes voided (with the carrier’s refund status) or void_failed; a voided label’s tracking number is cleared from the fulfillment.',
  input: z.object({ id: Reference, reason: z.string().max(500).optional() }),
  output: ShipmentLabelSchema,
  permissions: ['shipping:labels'],
  destructive: true,
  externalEffects: true,
  mcp: { dryRun: false },
});

export const shipmentLabelGet = registry.define({
  name: 'shipment_label.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a shipping label',
  summary: 'One label with its parcels, cost and tracking state.',
  input: z.object({ id: Reference }),
  output: ShipmentLabelSchema,
  permissions: ['orders:read'],
});

export const shipmentLabelList = registry.define({
  name: 'shipment_label.list',
  surface: 'admin',
  kind: 'list',
  title: 'List shipping labels',
  summary:
    'Labels, newest first. Filter by order_id, fulfillment_id, return_id, carrier_account_id, carrier, status, tracking_status, is_return and created_at; `search` matches the tracking number.',
  input: listInput(),
  output: listOutput(ShipmentLabelSchema),
  permissions: ['orders:read'],
});

export const shipmentLabelDownload = registry.define({
  name: 'shipment_label.download',
  surface: 'admin',
  kind: 'read_action',
  title: 'Download a shipping label',
  summary:
    'A signed URL of the label file, valid 15 minutes (BR-F17-40). LABEL_FILE_UNAVAILABLE when the label has no stored file.',
  input: z.object({ id: Reference }),
  output: z.object({ url: z.string(), expires_at: z.string().nullable(), format: z.string() }),
  permissions: ['orders:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const shipmentLabelPurchased = eventRegistry.define({
  type: 'shipment.label.purchased',
  emitterModule: 'F17',
  subjectType: 'shipment_label',
  description: 'A shipping label was bought; the fulfillment has its tracking number.',
  data: z.object({
    label_id: z.string(),
    order_id: z.string(),
    fulfillment_id: z.string().nullable(),
    return_id: z.string().nullable(),
    is_return: z.boolean(),
    carrier: z.string(),
    service_code: z.string(),
    tracking_number: z.string().nullable(),
    tracking_url: z.string().nullable(),
    parcels_count: z.number().int(),
    cost: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  }),
  sample: {
    label_id: 'lbl_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    fulfillment_id: 'ful_2KqX7mQ2nWc9RtYb1KzLpE',
    return_id: null,
    is_return: false,
    carrier: 'inpost',
    service_code: 'inpost_courier_standard',
    tracking_number: '6200123456789012345678',
    tracking_url: 'https://inpost.pl/sledzenie-przesylek?number=6200123456789012345678',
    parcels_count: 1,
    cost: { amount: '14.5000', currency: 'PLN' },
  },
  requiredPermission: 'orders:read',
});

export const shipmentLabelFailed = eventRegistry.define({
  type: 'shipment.label.failed',
  emitterModule: 'F17',
  subjectType: 'shipment_label',
  description: 'The carrier refused or failed a label purchase.',
  data: z.object({
    label_id: z.string(),
    order_id: z.string(),
    fulfillment_id: z.string().nullable(),
    error_code: z.string(),
    error_message: z.string().nullable(),
  }),
  sample: {
    label_id: 'lbl_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    fulfillment_id: 'ful_2KqX7mQ2nWc9RtYb1KzLpE',
    error_code: 'CARRIER_VALIDATION',
    error_message: 'recipient.phone is required',
  },
  requiredPermission: 'orders:read',
});

export const shipmentLabelVoided = eventRegistry.define({
  type: 'shipment.label.voided',
  emitterModule: 'F17',
  subjectType: 'shipment_label',
  description: 'A shipping label was voided at the carrier.',
  data: z.object({
    label_id: z.string(),
    order_id: z.string(),
    void_refund_status: z.enum(LABEL_VOID_REFUND_VALUES),
  }),
  sample: {
    label_id: 'lbl_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    void_refund_status: 'pending',
  },
  requiredPermission: 'orders:read',
});
