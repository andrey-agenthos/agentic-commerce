// F10 §5.14, §8.14, §9.4, §9.10 notify-me (slice F10.12): shoppers ask to be told when a variant is
// back in stock; when the channel's published state becomes purchasable a FIFO wave of requests is
// handed to F19 (`back_in_stock` transactional template). Handlers:
// apps/api/src/inventory/notifications.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { AVAILABILITY_STATE_VALUES } from './inventory-availability.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime({ offset: true });

export const STOCK_NOTIFICATION_STATUS_VALUES = [
  'pending',
  'queued',
  'notified',
  'cancelled',
  'expired',
  'failed',
] as const;
export const STOCK_NOTIFICATION_DELIVERY_VALUES = ['email', 'sms', 'push'] as const;

export const StockNotificationRequestSchema = z.object({
  id: z.string(),
  variant_id: z.string(),
  product_id: z.string(),
  product_name: z.string(),
  variant_name: z.string().nullable(),
  sku: z.string().nullable(),
  channel_id: z.string(),
  customer_id: z.string().nullable(),
  /** Null without `customers:read`. */
  customer_name: z.string().nullable(),
  /** Masked without `customers:read`. */
  email: z.string().nullable(),
  /** Masked without `customers:read`. */
  phone: z.string().nullable(),
  delivery_channel: z.enum(STOCK_NOTIFICATION_DELIVERY_VALUES),
  locale: z.string(),
  status: z.enum(STOCK_NOTIFICATION_STATUS_VALUES),
  source: z.string(),
  marketing_opt_in: z.boolean(),
  expires_at: Timestamp,
  queued_at: Timestamp.nullable(),
  notified_at: Timestamp.nullable(),
  /** The message in the F19 log. */
  message_id: z.string().nullable(),
  attempts: z.number().int(),
  last_error: z.string().nullable(),
  created_at: Timestamp,
});
export type StockNotificationRequest = z.infer<typeof StockNotificationRequestSchema>;

/** What a shopper sees of their own requests. */
const MineSchema = StockNotificationRequestSchema.pick({
  id: true,
  variant_id: true,
  product_id: true,
  product_name: true,
  variant_name: true,
  channel_id: true,
  delivery_channel: true,
  status: true,
  expires_at: true,
  notified_at: true,
  created_at: true,
}).extend({ product_slug: z.string(), image_url: z.string().nullable() });

const Recipient = {
  email: z.string().min(3).max(254).optional(),
  phone: z
    .string()
    .regex(/^\+[1-9]\d{6,14}$/)
    .optional(),
  delivery_channel: z.enum(STOCK_NOTIFICATION_DELIVERY_VALUES).default('email'),
  locale: z.string().min(2).max(35).optional(),
};

// ---------------------------------------------------------------------------------------------
// Storefront (§9.10)

export const stockNotificationSubscribe = registry.define({
  name: 'stock_notification.subscribe',
  surface: 'storefront',
  kind: 'action',
  title: 'Ask to be notified when back in stock',
  summary:
    'Registers a back-in-stock request for a variant that is out of stock in the channel (ALREADY_AVAILABLE otherwise). Signed in, the shopper is the recipient unless `email` is given. Subscribing again with a pending request answers the existing one (AC-F10-31). Limited to 5 requests per IP per hour and 50 per email per day.',
  input: z.object({
    variant_id: Reference,
    channel: Reference,
    ...Recipient,
    marketing_opt_in: z.boolean().default(false),
    consent_text_version: z.string().min(1).max(50),
  }),
  output: z.object({ id: z.string(), status: z.enum(STOCK_NOTIFICATION_STATUS_VALUES) }),
  permissions: [],
  http: { method: 'POST', path: '/stock-notification/subscribe', success: 200 },
});

export const stockNotificationUnsubscribe = registry.define({
  name: 'stock_notification.unsubscribe',
  surface: 'storefront',
  kind: 'action',
  title: 'Cancel a back-in-stock request',
  summary:
    'Cancels a request with the `token` from the unsubscribe link, or as the signed-in shopper who owns it. Idempotent.',
  input: z.object({ id: Reference, token: z.string().min(16).max(200).optional() }),
  output: z.object({ id: z.string(), status: z.enum(STOCK_NOTIFICATION_STATUS_VALUES) }),
  permissions: [],
  http: { method: 'POST', path: '/stock-notification/{id}/unsubscribe', success: 200 },
});

export const stockNotificationListMine = registry.define({
  name: 'stock_notification.list_mine',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List my back-in-stock requests',
  summary:
    "The signed-in shopper's back-in-stock requests, newest first, with the product in the language of the request.",
  input: z.object({}),
  output: z.object({ items: z.array(MineSchema) }),
  permissions: [],
  http: { method: 'GET', path: '/stock-notification' },
});

// ---------------------------------------------------------------------------------------------
// Admin (§9.4)

export const stockNotificationRequestList = registry.define({
  name: 'stock_notification_request.list',
  surface: 'admin',
  kind: 'list',
  title: 'List back-in-stock requests',
  summary:
    'Back-in-stock requests, newest first, with the product, the recipient and the sent message. Without `customers:read` the contact details are masked and the `customer_id` and `email` filters are refused. Narrow with `variant_id`, `product_id`, `channel_id`, `status`, `customer_id`, `email` and the `created_from` / `created_to` window.',
  input: listInput({
    variant_id: Reference.optional(),
    product_id: Reference.optional(),
    channel_id: Reference.optional(),
    status: z.enum(STOCK_NOTIFICATION_STATUS_VALUES).optional(),
    customer_id: Reference.optional(),
    email: z.string().min(1).max(254).optional(),
    created_from: Timestamp.optional(),
    created_to: Timestamp.optional(),
  }),
  output: listOutput(StockNotificationRequestSchema),
  permissions: ['inventory:read'],
});

export const stockNotificationRequestSummary = registry.define({
  name: 'stock_notification_request.summary',
  surface: 'admin',
  kind: 'read_action',
  title: 'Summarize back-in-stock demand',
  summary:
    'Pending requests per variant and channel, most wanted first: how many shoppers wait, since when and whether the variant can be bought now. `email_delivery` tells whether the back-in-stock email can go out. No personal data.',
  input: z.object({
    channel_id: Reference.optional(),
    limit: z.number().int().min(1).max(500).default(100),
  }),
  output: z.object({
    items: z.array(
      z.object({
        variant_id: z.string(),
        product_id: z.string(),
        product_name: z.string(),
        variant_name: z.string().nullable(),
        sku: z.string().nullable(),
        /** The product's thumbnail (`ast_…`). */
        thumbnail: z.string().nullable(),
        channel_id: z.string(),
        pending_count: z.number().int(),
        oldest_at: Timestamp,
        /** What the storefront shows now; null before the first availability computation. */
        state: z.enum(AVAILABILITY_STATE_VALUES).nullable(),
        quantity_sellable: z.number().int(),
      }),
    ),
    /**
     * `off`: the notification is disabled; `superseded`: an automation sends it instead;
     * `not_configured`: no template, active provider or verified sender.
     */
    email_delivery: z.enum(['ready', 'off', 'superseded', 'not_configured']),
  }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/stock-notification-request/summary', success: 200 },
});

export const stockNotificationRequestCreate = registry.define({
  name: 'stock_notification_request.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a back-in-stock request',
  summary:
    'Registers a request on behalf of a shopper (a phone call, a shop visit): for a customer (`customer_id`) or a bare email or phone, with where the consent came from. Answers the pending request when one exists.',
  input: z.object({
    variant_id: Reference,
    channel_id: Reference,
    customer_id: Reference.optional(),
    ...Recipient,
    consent: z.object({
      source: z.enum(['admin_phone', 'admin_email', 'admin_in_store', 'import']),
      proof: z.string().max(500).optional(),
    }),
  }),
  output: StockNotificationRequestSchema,
  permissions: ['inventory:write_notifications'],
});

export const stockNotificationRequestCancel = registry.define({
  name: 'stock_notification_request.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel back-in-stock requests',
  summary: 'Cancels up to 100 pending or queued requests; others are reported as not cancellable.',
  input: z.object({ ids: z.array(Reference).min(1).max(100) }),
  output: z.object({
    results: z.array(
      z.object({
        id: z.string(),
        status: z.enum(STOCK_NOTIFICATION_STATUS_VALUES).nullable(),
        error: z.string().nullable(),
      }),
    ),
  }),
  permissions: ['inventory:write_notifications'],
  http: { method: 'POST', path: '/stock-notification-request/cancel', success: 200 },
});

export const stockNotificationRequestDispatchNow = registry.define({
  name: 'stock_notification_request.dispatch_now',
  surface: 'admin',
  kind: 'action',
  title: 'Notify waiting shoppers now',
  summary:
    'Runs a dispatch wave for a variant in a channel now, ignoring the cooldown: up to `max` oldest pending requests (default: the §8.14 wave size). Refused with NOT_AVAILABLE while the variant is not purchasable in the channel.',
  input: z.object({
    variant_id: Reference,
    channel_id: Reference,
    max: z.number().int().min(1).max(10_000).optional(),
  }),
  output: z.object({
    wave_id: z.string().nullable(),
    queued: z.number().int(),
    failed: z.number().int(),
    pending: z.number().int(),
  }),
  permissions: ['inventory:write_notifications'],
  externalEffects: true,
  http: { method: 'POST', path: '/stock-notification-request/dispatch-now', success: 200 },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const stockNotificationRequested = eventRegistry.define({
  type: 'inventory.stock_notification.requested',
  emitterModule: 'F10',
  subjectType: 'stock_notification_request',
  description: 'A shopper asked to be notified when a variant is back in stock.',
  data: z.object({
    id: z.string(),
    variant_id: z.string(),
    product_id: z.string(),
    channel_id: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    delivery_channel: z.string(),
    locale: z.string(),
  }),
  sample: {
    id: 'snr_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    customer_id: null,
    email: 'shopper@example.com',
    delivery_channel: 'email',
    locale: 'bs',
  },
  requiredPermission: 'customers:read',
});

export const stockNotificationTriggered = eventRegistry.define({
  type: 'inventory.stock_notification.triggered',
  emitterModule: 'F10',
  subjectType: 'stock_notification_request',
  description: 'A back-in-stock request was handed to messaging in a dispatch wave.',
  data: z.object({
    id: z.string(),
    variant_id: z.string(),
    channel_id: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    wave_id: z.string(),
  }),
  sample: {
    id: 'snr_2KqX7mQ2nWc9RtYb1KzLpE',
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    customer_id: null,
    email: 'shopper@example.com',
    wave_id: '01939c5e-7a10-7000-8000-000000000001',
  },
  requiredPermission: 'customers:read',
});

export const stockNotificationDispatched = eventRegistry.define({
  type: 'inventory.stock_notification.dispatched',
  emitterModule: 'F10',
  subjectType: 'variant',
  description: 'A back-in-stock dispatch wave completed for a variant in a channel.',
  data: z.object({
    variant_id: z.string(),
    channel_id: z.string(),
    wave_id: z.string(),
    count: z.number().int(),
  }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    wave_id: '01939c5e-7a10-7000-8000-000000000001',
    count: 15,
  },
  requiredPermission: 'inventory:read',
});

export const stockNotificationCancelled = eventRegistry.define({
  type: 'inventory.stock_notification.cancelled',
  emitterModule: 'F10',
  subjectType: 'stock_notification_request',
  description: 'A back-in-stock request was cancelled (shopper, staff) or expired.',
  data: z.object({ id: z.string(), reason: z.enum(['unsubscribed', 'staff', 'expired']) }),
  sample: { id: 'snr_2KqX7mQ2nWc9RtYb1KzLpE', reason: 'unsubscribed' },
  requiredPermission: 'inventory:read',
});
