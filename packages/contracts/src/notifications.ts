// F19 §8.16 the transactional notification catalog (slice F19.12). Code, not a table: the
// `notification_setting` rows only store what a merchant changed (§5.28). Each entry names the
// domain events that trigger it, its channels with their default on/off state, and, for staff
// notifications, the F05 staff alert type whose preferences decide the recipients (BR-F19-102).

export const NOTIFICATION_GROUPS = [
  'account',
  'orders',
  'payments',
  'shipping',
  'returns',
  'gift_cards',
  'stock',
  'reviews',
  'loyalty',
  'staff',
] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

export const NOTIFICATION_CHANNEL_VALUES = [
  'email',
  'sms',
  'push',
  'whatsapp',
  'viber',
  'in_app',
  'slack',
] as const;
export type NotificationChannelValue = (typeof NOTIFICATION_CHANNEL_VALUES)[number];

/** What the notification is about: decides `subject_id` of `notification.send_manual`. */
export type NotificationSubject =
  'customer' | 'order' | 'gift_card' | 'variant' | 'consent' | 'integration' | 'none';

export type NotificationCatalogEntry = {
  key: string;
  group: NotificationGroup;
  audience: 'customer' | 'staff';
  /** Domain events that fire it (§8.16 "Trigger"); empty when only called in-process. */
  triggers: readonly string[];
  /** Channels with their default state (§8.16 "On" / "Channels"). */
  channels: Partial<Record<NotificationChannelValue, boolean>>;
  /** (M) in §8.16: sent as marketing (consent applies). */
  messageClass: 'transactional' | 'marketing';
  subject: NotificationSubject;
  /** Default `delay_seconds` (e.g. review request 7 days after delivery). */
  defaultDelaySeconds?: number;
  /** F05 §5.14.1 alert type of a staff notification (recipients and preferences). */
  staffAlertType?: string | null;
  /** The Liquid object the seeded template renders (`fixture_key` of the preview). */
  fixture:
    'generic' | 'sample_order' | 'sample_fulfillment' | 'sample_gift_card' | 'sample_product';
  /** The notification can carry the order's invoice (`attach_invoice_pdf`). */
  invoiceAttachable?: boolean;
};

const customer = (
  key: string,
  group: NotificationGroup,
  triggers: readonly string[],
  channels: Partial<Record<NotificationChannelValue, boolean>>,
  subject: NotificationSubject,
  fixture: NotificationCatalogEntry['fixture'],
  extra: Partial<NotificationCatalogEntry> = {},
): NotificationCatalogEntry => ({
  key,
  group,
  audience: 'customer',
  triggers,
  channels,
  messageClass: 'transactional',
  subject,
  fixture,
  ...extra,
});

const staff = (
  key: string,
  triggers: readonly string[],
  channels: Partial<Record<NotificationChannelValue, boolean>>,
  staffAlertType: string | null,
  subject: NotificationSubject,
  fixture: NotificationCatalogEntry['fixture'] = 'generic',
): NotificationCatalogEntry => ({
  key,
  group: 'staff',
  audience: 'staff',
  triggers,
  channels,
  messageClass: 'transactional',
  subject,
  staffAlertType,
  fixture,
});

const DAY_S = 24 * 3600;

export const NOTIFICATION_CATALOG: readonly NotificationCatalogEntry[] = [
  // Account
  customer(
    'account.welcome',
    'account',
    ['customer.created'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.email_confirmation',
    'account',
    ['customer.confirmation_requested'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.password_reset',
    'account',
    ['customer.password_reset_requested'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.password_changed',
    'account',
    ['customer.password_changed', 'customer.password_reset'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.email_change_requested',
    'account',
    ['customer.email_change_requested'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.email_changed',
    'account',
    ['customer.email_changed'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.magic_link',
    'account',
    ['customer.magic_link_requested'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.otp_code',
    'account',
    ['customer.otp_requested'],
    { email: true, sms: true },
    'customer',
    'generic',
  ),
  customer(
    'account.data_export_ready',
    'account',
    ['customer.gdpr_export_completed'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'account.deletion_confirmed',
    'account',
    ['customer.erased'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'consent.double_opt_in_confirmation',
    'account',
    [],
    { email: true, sms: true },
    'consent',
    'generic',
  ),
  // Orders
  customer(
    'order.confirmation',
    'orders',
    ['order.created'],
    { email: true },
    'order',
    'sample_order',
    { invoiceAttachable: true },
  ),
  customer(
    'order.bank_transfer_instructions',
    'payments',
    ['order.created'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.bank_transfer_reminder',
    'payments',
    ['order.payment_reminder_due'],
    { email: false },
    'order',
    'sample_order',
  ),
  customer(
    'order.payment_received',
    'payments',
    ['order.paid'],
    { email: true },
    'order',
    'sample_order',
    {
      invoiceAttachable: true,
    },
  ),
  customer(
    'order.payment_failed',
    'payments',
    ['payment.transaction.failed'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.payment_link',
    'payments',
    ['order.payment_link_sent'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer('order.edited', 'orders', ['order.edited'], { email: true }, 'order', 'sample_order'),
  customer(
    'order.cancelled',
    'orders',
    ['order.cancelled'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.fulfillment_shipped',
    'shipping',
    ['order.fulfillment.shipped'],
    { email: true, sms: false, push: false },
    'order',
    'sample_fulfillment',
  ),
  customer(
    'order.out_for_delivery',
    'shipping',
    ['order.fulfillment.out_for_delivery'],
    { sms: false, push: false, email: false },
    'order',
    'sample_fulfillment',
  ),
  customer(
    'order.delivered',
    'shipping',
    ['order.fulfillment.delivered'],
    { email: false },
    'order',
    'sample_fulfillment',
  ),
  customer(
    'order.ready_for_pickup',
    'shipping',
    ['order.fulfillment.ready_for_pickup'],
    { email: true, sms: false },
    'order',
    'sample_fulfillment',
  ),
  customer(
    'order.digital_download',
    'shipping',
    ['order.digital_lines_fulfilled'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.refund_issued',
    'payments',
    ['order.refunded'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.return_requested',
    'returns',
    ['order.return.requested'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.return_approved',
    'returns',
    ['order.return.approved'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.return_deadline',
    'returns',
    ['order.return.deadline_approaching'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.return_received',
    'returns',
    ['order.return.received'],
    { email: true },
    'order',
    'sample_order',
  ),
  customer(
    'order.invoice_available',
    'orders',
    ['order.invoice.issued'],
    { email: true },
    'order',
    'sample_order',
    { invoiceAttachable: true },
  ),
  customer(
    'gift_card.delivery',
    'gift_cards',
    // `gift_card.issued` carries no code: F13 calls `notification.dispatch` in-process instead.
    [],
    { email: true },
    'gift_card',
    'sample_gift_card',
  ),
  customer(
    'gift_card.purchased',
    'gift_cards',
    [],
    { email: true },
    'gift_card',
    'sample_gift_card',
  ),
  customer(
    'stock.back_in_stock',
    'stock',
    ['variant.back_in_stock'],
    { email: true, sms: true, push: true },
    'variant',
    'sample_product',
  ),
  {
    ...customer(
      'review.request',
      'reviews',
      ['order.fulfillment.delivered'],
      { email: false },
      'order',
      'sample_order',
      { defaultDelaySeconds: 7 * DAY_S },
    ),
    messageClass: 'marketing',
  },
  customer(
    'loyalty.reward_redeemed',
    'loyalty',
    ['loyalty.points_redeemed'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'loyalty.points_earned',
    'loyalty',
    ['loyalty.points_available'],
    { email: false },
    'customer',
    'generic',
  ),
  customer(
    'referral.invitation',
    'loyalty',
    ['referral.invite_send'],
    { email: true },
    'customer',
    'generic',
  ),
  customer(
    'referral.reward_earned',
    'loyalty',
    ['referral.rewarded'],
    { email: true },
    'customer',
    'generic',
  ),
  // Staff (email / in_app / slack; recipients: staff_recipients ∪ F05 preferences)
  staff(
    'staff.new_order',
    ['order.created'],
    { in_app: true, email: false, slack: false },
    'order.new',
    'order',
    'sample_order',
  ),
  staff(
    'staff.high_value_order',
    ['order.created'],
    { in_app: true, email: true, slack: false },
    'order.high_value',
    'order',
    'sample_order',
  ),
  staff(
    'staff.low_stock',
    ['stock.low'],
    { in_app: true, email: true, slack: false },
    'stock.low',
    'none',
  ),
  staff(
    'staff.payment_failed',
    ['payment.transaction.failed'],
    { in_app: false, email: false, slack: false },
    'order.payment_failed',
    'order',
    'sample_order',
  ),
  staff(
    'staff.new_return',
    ['order.return.requested'],
    { in_app: true, email: true, slack: false },
    'order.return_requested',
    'order',
    'sample_order',
  ),
  staff(
    'staff.dispute_opened',
    ['payment.dispute.opened'],
    { in_app: true, email: true, slack: false },
    'payment.dispute_opened',
    'order',
  ),
  staff(
    'staff.integration_error',
    [],
    { in_app: true, email: true, slack: false },
    'integration.unhealthy',
    'integration',
  ),
  staff(
    'staff.review_submitted',
    ['review.submitted'],
    { in_app: false, email: false, slack: false },
    'review.submitted',
    'none',
  ),
  staff(
    'staff.automation_alert',
    [],
    { in_app: true, email: true, slack: false },
    'automation.error',
    'none',
  ),
  staff('staff.weekly_digest', [], { in_app: false, email: false, slack: false }, null, 'none'),
];

const BY_KEY = new Map(NOTIFICATION_CATALOG.map((entry) => [entry.key, entry]));

export const notificationEntry = (key: string): NotificationCatalogEntry | undefined =>
  BY_KEY.get(key);

/** Catalog entries one event type triggers. */
export function notificationsTriggeredBy(eventType: string): NotificationCatalogEntry[] {
  return NOTIFICATION_CATALOG.filter((entry) => entry.triggers.includes(eventType));
}

/** Every event type a notification listens to (the worker consumer's subscription). */
export const NOTIFICATION_TRIGGER_EVENTS: readonly string[] = [
  ...new Set(NOTIFICATION_CATALOG.flatMap((entry) => entry.triggers)),
].sort();

/** The key of the system template of a notification channel (`ntf-order-confirmation-email`). */
export const notificationTemplateKey = (key: string, channel: string): string =>
  `ntf-${key.replace(/[._]/g, '-')}-${channel}`;
