// F19 transactional notifications (slice F19.12): §5.28 settings, §8.16 catalog, §9.6
// `notification_setting.list/update`, `notification.send_manual`, and `template.reset_to_default`
// (BR-F19-100). Handlers: apps/api/src/automations/notification*.ts.
import { z } from 'zod';
import { NOTIFICATION_CHANNEL_VALUES, NOTIFICATION_GROUPS } from '../notifications.js';
import { TemplateVersionSchema } from './message-templates.js';
import { MessageSchema } from './messages.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(128);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Channel = z.enum(NOTIFICATION_CHANNEL_VALUES);

export const NotificationConditionsSchema = z.object({
  /** High-value threshold per currency (`staff.high_value_order`). */
  min_order_total: z
    .array(z.object({ amount: Money, currency: z.string().length(3) }))
    .max(20)
    .optional(),
  /** Only orders paid with one of these payment method types. */
  payment_method_types: z.array(z.string().min(1).max(50)).max(20).optional(),
});

export const NotificationStaffRecipientsSchema = z.object({
  user_ids: z.array(Ref).max(100).optional(),
  role_ids: z.array(Ref).max(50).optional(),
  emails: z.array(z.email().max(254)).max(20).optional(),
  slack_channel: z.string().max(80).nullable().optional(),
});

export const NotificationChannelSettingSchema = z.object({
  channel: Channel,
  /** The sales channel of an override row; null for the store-wide setting. */
  sales_channel_id: z.string().nullable(),
  is_enabled: z.boolean(),
  /** No row stored: the catalog defaults apply. */
  is_default: z.boolean(),
  /** The template used; the seeded system template unless a merchant chose another. */
  template_id: z.string().nullable(),
  template_key: z.string().nullable(),
  sender_identity_id: z.string().nullable(),
  delay_seconds: z.number().int(),
  conditions: NotificationConditionsSchema,
  staff_recipients: NotificationStaffRecipientsSchema.nullable(),
  bcc_emails: z.array(z.string()),
  attach_invoice_pdf: z.boolean(),
  superseded_by_journey_id: z.string().nullable(),
  /** Whether the pipeline can deliver this channel now (provider set up, channel built). */
  deliverable: z.boolean(),
  version: z.number().int(),
});
export type NotificationChannelSetting = z.infer<typeof NotificationChannelSettingSchema>;

export const NotificationSettingSchema = z.object({
  notification_key: z.string(),
  group: z.enum(NOTIFICATION_GROUPS),
  audience: z.enum(['customer', 'staff']),
  message_class: z.enum(['transactional', 'marketing']),
  /** Domain events that fire it. */
  triggers: z.array(z.string()),
  /** The F05 alert type whose preferences pick staff recipients. */
  staff_alert_type: z.string().nullable(),
  invoice_attachable: z.boolean(),
  channels: z.array(NotificationChannelSettingSchema),
  /** Sales channels with an override row. */
  overridden_sales_channel_ids: z.array(z.string()),
});
export type NotificationSetting = z.infer<typeof NotificationSettingSchema>;

export const NotificationSettingsSchema = z.object({
  items: z.array(NotificationSettingSchema),
  /** BR-F19-156 (b): no active email provider, so customer emails are dropped. */
  email_provider_missing: z.boolean(),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

export const notificationSettingList = registry.define({
  name: 'notification_setting.list',
  surface: 'admin',
  kind: 'get',
  title: 'List notification settings',
  summary:
    'Every transactional notification of the catalog (F19 §8.16) with its channels: the stored setting or the catalog default (`is_default`), the template, sender, delay, conditions, staff recipients and BCC. With `sales_channel_id` the override rows of that sales channel are shown where they exist. `email_provider_missing` is true when no active email provider exists, so customer emails are dropped (BR-F19-156).',
  input: z.object({ sales_channel_id: Ref.optional() }),
  output: NotificationSettingsSchema,
  permissions: ['messages:read'],
  http: { method: 'GET', path: '/notification-setting' },
});

export const notificationSettingUpdate = registry.define({
  name: 'notification_setting.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change a notification setting',
  summary:
    'Changes one channel of one notification, store-wide or (with `sales_channel_id`) for one sales channel. Disabling `order.confirmation` needs `confirm_disable: true` (BR-F19-103). `template_id` must be a message template of the same channel; `null` goes back to the system template. Staff recipients are only for staff notifications, BCC and invoice attachments only for customer ones. `reset: true` deletes the stored row (catalog defaults again).',
  input: z.object({
    notification_key: z.string().min(1).max(100),
    channel: Channel,
    sales_channel_id: Ref.nullable().optional(),
    is_enabled: z.boolean().optional(),
    template_id: Ref.nullable().optional(),
    sender_identity_id: Ref.nullable().optional(),
    delay_seconds: z.number().int().min(0).max(604_800).optional(),
    conditions: NotificationConditionsSchema.optional(),
    staff_recipients: NotificationStaffRecipientsSchema.nullable().optional(),
    bcc_emails: z.array(z.email().max(254)).max(5).optional(),
    attach_invoice_pdf: z.boolean().optional(),
    confirm_disable: z.boolean().optional(),
    reset: z.boolean().optional(),
  }),
  output: NotificationSettingSchema,
  permissions: ['messages:configure'],
  http: { method: 'PATCH', path: '/notification-setting' },
});

export const notificationSendManual = registry.define({
  name: 'notification.send_manual',
  surface: 'admin',
  kind: 'action',
  title: 'Send a notification again',
  summary:
    'Sends a customer notification now for an order or customer (`subject_id`: `ord_…` or `cus_…`), e.g. resends the order confirmation, even when the notification is disabled. `recipient_override` sends it to another address instead. Each call sends again (no idempotency across calls). Fails with `RECIPIENT_NOT_REACHABLE` when there is no address on the channel.',
  input: z.object({
    notification_key: z.string().min(1).max(100),
    subject_id: Ref,
    channel: z.enum(['email', 'sms']).optional(),
    recipient_override: z
      .object({ email: z.email().max(254).optional(), phone: z.string().min(5).max(20).optional() })
      .optional(),
  }),
  output: MessageSchema,
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const templateResetToDefault = registry.define({
  name: 'template.reset_to_default',
  surface: 'admin',
  kind: 'action',
  title: 'Reset a system template',
  summary:
    'Restores the seeded content of a system template (a notification template) as a new published version (BR-F19-100). Other templates answer INVALID `id` (`not_system`).',
  input: z.object({ id: Ref }),
  output: TemplateVersionSchema,
  permissions: ['templates:write'],
});
