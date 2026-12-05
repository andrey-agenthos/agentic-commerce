// F05 §5.14.1 the staff alert catalog and §8.9 the recipient resolver. Pure code: the F25 router
// feeds it the members, their preferences and the event, and delivers what it returns.

export type AlertConfigKind = 'money' | 'int' | 'bool' | 'uuid_list';
export type AlertSeverity = 'info' | 'warning' | 'critical';
export const ALERT_GROUPS = [
  'orders',
  'payments',
  'inventory',
  'customers',
  'jobs',
  'developers',
  'marketing',
  'account',
] as const;
export type AlertGroup = (typeof ALERT_GROUPS)[number];

export type StaffAlertType = {
  key: string;
  group: AlertGroup;
  /** Permission a member needs to receive it; null when only the owner or addressee gets it. */
  permission: string | null;
  /** Only the person the event names (`event.ownerUserId`) receives it, besides the permission. */
  ownerOnly: boolean;
  defaults: { in_app: boolean; email: boolean };
  config: Record<string, AlertConfigKind>;
  severity: AlertSeverity;
  /** `store_settings.staff_alert_extra_recipients` also get this one, by email, immediately. */
  allowExtraRecipients: boolean;
};

const alert = (
  key: string,
  group: AlertGroup,
  permission: string | null,
  defaults: [boolean, boolean],
  severity: AlertSeverity,
  config: Record<string, AlertConfigKind> = {},
  extra: { ownerOnly?: boolean; allowExtraRecipients?: boolean } = {},
): StaffAlertType => ({
  key,
  group,
  permission,
  ownerOnly: extra.ownerOnly ?? false,
  defaults: { in_app: defaults[0], email: defaults[1] },
  config,
  severity,
  allowExtraRecipients: extra.allowExtraRecipients ?? false,
});

export const STAFF_ALERT_CATALOG: readonly StaffAlertType[] = [
  alert(
    'order.new',
    'orders',
    'orders:read',
    [true, false],
    'info',
    { min_total: 'money', only_first_order: 'bool' },
    { allowExtraRecipients: true },
  ),
  alert(
    'order.high_value',
    'orders',
    'orders:read',
    [true, true],
    'info',
    { min_total: 'money' },
    { allowExtraRecipients: true },
  ),
  alert('order.payment_failed', 'orders', 'orders:read', [true, false], 'warning'),
  alert('order.awaiting_fulfillment_overdue', 'orders', 'orders:fulfill', [true, true], 'warning', {
    hours: 'int',
  }),
  alert('order.cancelled_by_customer', 'orders', 'orders:read', [true, false], 'info'),
  alert(
    'order.return_requested',
    'orders',
    'returns:read',
    [true, true],
    'info',
    {},
    { allowExtraRecipients: true },
  ),
  alert('payment.dispute_opened', 'payments', 'payments:read', [true, true], 'critical'),
  alert(
    'stock.low',
    'inventory',
    'inventory:read',
    [true, false],
    'warning',
    { warehouse_ids: 'uuid_list' },
    { allowExtraRecipients: true },
  ),
  alert('variant.out_of_stock', 'inventory', 'inventory:read', [true, false], 'warning'),
  alert('review.submitted', 'customers', 'reviews:read', [true, false], 'info', {
    max_rating: 'int',
  }),
  alert('customer.gdpr_request', 'customers', 'customers:read', [true, true], 'warning'),
  alert('checkout.payment_stuck', 'payments', 'checkouts:read', [true, true], 'critical'),
  alert('import.finished', 'jobs', null, [true, true], 'info', {}, { ownerOnly: true }),
  alert('export.ready', 'jobs', null, [true, true], 'info', {}, { ownerOnly: true }),
  alert('bulk_operation.finished', 'jobs', null, [true, false], 'info', {}, { ownerOnly: true }),
  alert(
    'translation_job.finished',
    'jobs',
    'translations:write',
    [true, false],
    'info',
    {},
    { ownerOnly: true },
  ),
  alert('webhook.endpoint_failing', 'developers', 'webhooks:read', [true, true], 'critical'),
  alert('app.problem', 'developers', 'apps:read', [true, true], 'critical'),
  alert('integration.unhealthy', 'developers', 'integrations:read', [true, true], 'critical'),
  alert('tax.calculation_failed', 'payments', 'taxes:read', [true, true], 'critical'),
  alert('automation.error', 'marketing', 'automations:read', [true, false], 'warning'),
  alert('messaging.deliverability', 'marketing', 'messages:read', [true, true], 'warning'),
  alert('gift_card.large_issue', 'payments', 'gift_cards:read', [true, false], 'info', {
    min_amount: 'money',
  }),
  alert('price_rule.run_finished', 'orders', 'price_lists:read', [true, false], 'info'),
  alert('environment.operation_finished', 'account', 'settings:read', [true, true], 'info'),
  alert('plan.limit_approaching', 'account', 'settings:read', [true, true], 'warning', {
    percent: 'int',
  }),
  alert('mention', 'account', null, [true, true], 'info', {}, { ownerOnly: true }),
];

export const staffAlertType = (key: string): StaffAlertType | undefined =>
  STAFF_ALERT_CATALOG.find((entry) => entry.key === key);

export type SlackTarget = { connection_id: string; channel?: string; user?: string };
export type AlertDelivery = 'immediate' | 'hourly_digest' | 'daily_digest';

/** What a member gets for one alert type: the stored row or the catalog defaults. */
export type EffectivePreference = {
  in_app: boolean;
  email: boolean;
  slack: boolean;
  slack_target: SlackTarget | null;
  delivery: AlertDelivery;
  channel_ids: readonly string[] | null;
  config: Record<string, unknown>;
  muted_until: Date | null;
};

export const defaultPreference = (entry: StaffAlertType): EffectivePreference => ({
  in_app: entry.defaults.in_app,
  email: entry.defaults.email,
  slack: false,
  slack_target: null,
  delivery: 'immediate',
  channel_ids: null,
  config: {},
  muted_until: null,
});

export type AlertMember = {
  userId: string;
  permissions: ReadonlySet<string>;
  /** The channels a channel-restricted member may use; null when not restricted. */
  channelIds: readonly string[] | null;
};

export type AlertEvent = {
  /** The channel the event belongs to, when it has one. */
  channelId?: string | null;
  /** The person a job, export or mention belongs to. */
  ownerUserId?: string | null;
  data: Record<string, unknown>;
};

export type AlertRecipient = {
  userId: string | null;
  email: string | null;
  in_app: boolean;
  send_email: boolean;
  slack: SlackTarget | null;
  delivery: AlertDelivery;
};

/** Decimal strings compared without floating point. */
export function compareDecimal(a: string, b: string): number {
  const split = (value: string): [bigint, bigint, number] => {
    const [whole = '0', fraction = ''] = value.trim().split('.');
    return [
      BigInt(whole === '' ? '0' : whole),
      BigInt(fraction === '' ? '0' : fraction),
      fraction.length,
    ];
  };
  const scale = Math.max(split(a)[2], split(b)[2]);
  const scaled = (value: string): bigint => {
    const [whole, , digits] = split(value);
    const fraction = value.includes('.') ? (value.split('.')[1] ?? '') : '';
    const padded = fraction.padEnd(scale, '0').slice(0, Math.max(scale, digits));
    return whole * 10n ** BigInt(scale) + BigInt(padded === '' ? '0' : padded);
  };
  const [left, right] = [scaled(a), scaled(b)];
  return left === right ? 0 : left > right ? 1 : -1;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : null;

/** F05 §8.9: does the event pass the alert's own thresholds from the member's `config`? */
export function passesConfig(
  entry: StaffAlertType,
  config: Record<string, unknown>,
  event: AlertEvent,
): boolean {
  const data = event.data;
  const minTotal = text(config['min_total']);
  const total = text(data['total']);
  if ((entry.key === 'order.new' || entry.key === 'order.high_value') && minTotal && total) {
    if (compareDecimal(total, minTotal) < 0) return false;
  }
  if (
    entry.key === 'order.new' &&
    config['only_first_order'] === true &&
    data['is_first_order'] !== true
  ) {
    return false;
  }
  if (
    entry.key === 'stock.low' &&
    Array.isArray(config['warehouse_ids']) &&
    config['warehouse_ids'].length > 0
  ) {
    if (!config['warehouse_ids'].includes(data['warehouse_id'])) return false;
  }
  if (entry.key === 'review.submitted' && typeof config['max_rating'] === 'number') {
    if (typeof data['rating'] === 'number' && data['rating'] > config['max_rating']) return false;
  }
  const minAmount = text(config['min_amount']);
  const amount = text(data['amount']);
  if (entry.key === 'gift_card.large_issue' && minAmount && amount) {
    if (compareDecimal(amount, minAmount) < 0) return false;
  }
  if (entry.key === 'plan.limit_approaching' && typeof config['percent'] === 'number') {
    if (typeof data['percent'] === 'number' && data['percent'] < config['percent']) return false;
  }
  return true;
}

/** `has_permission(member, permission, env, channel_id)` of §8.9. */
export function mayReceive(member: AlertMember, entry: StaffAlertType, event: AlertEvent): boolean {
  if (entry.ownerOnly && event.ownerUserId !== member.userId) return false;
  if (entry.permission !== null && !member.permissions.has(entry.permission)) return false;
  const channelId = event.channelId ?? null;
  return channelId === null || member.channelIds === null || member.channelIds.includes(channelId);
}

/**
 * F05 §8.9 recipients of one alert. `preferences` holds only the rows that exist; a member without
 * a row gets the catalog defaults. `extraRecipients` (store settings) get the alert types that
 * allow it, by email and immediately.
 */
export function resolveRecipients(options: {
  alertType: string;
  event: AlertEvent;
  members: readonly AlertMember[];
  preferences: ReadonlyMap<string, EffectivePreference>;
  now?: Date;
  extraRecipients?: readonly string[];
}): AlertRecipient[] {
  const entry = staffAlertType(options.alertType);
  if (!entry) return [];
  const now = options.now ?? new Date();
  const out: AlertRecipient[] = [];
  for (const member of options.members) {
    if (!mayReceive(member, entry, options.event)) continue;
    const preference = options.preferences.get(member.userId) ?? defaultPreference(entry);
    if (preference.muted_until !== null && preference.muted_until > now) continue;
    const channelId = options.event.channelId ?? null;
    if (
      channelId !== null &&
      preference.channel_ids &&
      !preference.channel_ids.includes(channelId)
    ) {
      continue;
    }
    if (!passesConfig(entry, preference.config, options.event)) continue;
    out.push({
      userId: member.userId,
      email: null,
      in_app: preference.in_app,
      send_email: preference.email,
      slack: preference.slack ? preference.slack_target : null,
      delivery: preference.delivery,
    });
  }
  if (entry.allowExtraRecipients) {
    for (const email of options.extraRecipients ?? []) {
      out.push({
        userId: null,
        email,
        in_app: false,
        send_email: true,
        slack: null,
        delivery: 'immediate',
      });
    }
  }
  return out;
}
