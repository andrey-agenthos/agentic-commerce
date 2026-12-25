import {
  compareDecimal,
  decodePublicId,
  newRequestId,
  encodePublicId,
  NOTIFICATION_CATALOG,
  notificationEntry,
  notificationsTriggeredBy,
  notificationTemplateKey,
  resolveRecipients,
  type AlertMember,
  type NotificationCatalogEntry,
  type NotificationChannelValue,
  type Order,
} from '@commerce/contracts';
import { and, db, eq, isNull, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { resetChangedAddresses } from './consent.js';
import type { EventContext } from '../attributes/support.js';
import type { EnvironmentKind } from '../gateway/ports.js';
import { eraseCustomerData } from './erasure.js';
import { seededChannels, seededContents, seededName } from './notification-templates.js';
import type { StaffMember } from './notification-ports.js';
import type { AutomationDependencies } from './ports.js';
import {
  enqueueMessage,
  systemActor,
  systemOperationContext,
  type DispatchEnvironment,
  type MessageDispatcher,
} from './sending.js';
import { ensureSettings } from './store.js';
import {
  contentIn,
  lintContents,
  publishedVersionOf,
  renderVersion,
  snippetResolver,
} from './templates.js';
import { baseScope, type RenderScope } from './template-context.js';

// F19 §8.16 transactional notifications (slice F19.12): system templates seeded per notification
// and channel, the effective settings (§5.28: stored row, else catalog default), the dispatch of
// one notification to its customer or staff recipients through the send pipeline (§8.13), and
// the job that turns the domain events stored by the worker's automation consumer into
// notifications (BR-F19-101 idempotency `ntf:{key}:{event id}:{recipient}`).

type SettingRow = schema.NotificationSettingRow;
type TemplateRow = schema.MessageTemplateRow;

export type NotificationDependencies = Pick<
  AutomationDependencies,
  | 'now'
  | 'messagingTokenKey'
  | 'consentNotifications'
  | 'trackingHost'
  | 'customers'
  | 'providers'
  | 'recommendations'
  | 'storeInfo'
  | 'orders'
  | 'staffMembers'
  | 'staffInbox'
>;

export type NotificationEnvironment = DispatchEnvironment & { storeId: string };

const DELIVERABLE = new Set<string>(['email', 'sms']);
const TEMPLATE_CHANNELS = new Set<string>(['email', 'sms', 'push']);

// ---------------------------------------------------------------------------------------------
// System templates (§8.16, BR-F19-100)

/** Seeds the missing system templates of the environment (idempotent; one query when complete). */
export async function ensureSystemTemplates(environmentId: string): Promise<void> {
  const existing = await db
    .select({
      system_key: schema.messageTemplate.system_key,
      channel: schema.messageTemplate.channel,
    })
    .from(schema.messageTemplate)
    .where(eq(schema.messageTemplate.is_system, true));
  const have = new Set(existing.map((row) => `${row.system_key ?? ''}|${row.channel}`));
  for (const entry of NOTIFICATION_CATALOG) {
    for (const channel of seededChannels(entry)) {
      if (have.has(`${entry.key}|${channel}`)) continue;
      await seedTemplate(environmentId, entry, channel);
    }
  }
}

async function seedTemplate(
  environmentId: string,
  entry: NotificationCatalogEntry,
  channel: 'email' | 'sms' | 'push',
): Promise<void> {
  const inserted = await db
    .insert(schema.messageTemplate)
    .values({
      environment_id: environmentId,
      key: notificationTemplateKey(entry.key, channel),
      name: seededName(entry.key).slice(0, 120),
      kind: 'message',
      channel,
      category: entry.messageClass,
      editor: 'code',
      is_system: true,
      system_key: entry.key,
      description: entry.key,
      folder: 'notifications',
      created_by_type: 'system',
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) return;
  await publishSeeded(row, 1);
}

/** Inserts the seeded contents as a published version `number` of a system template. */
async function publishSeeded(row: TemplateRow, number: number) {
  const entry = notificationEntry(row.system_key ?? '');
  if (!entry || !TEMPLATE_CHANNELS.has(row.channel)) return null;
  const contents = seededContents(entry, row.channel as 'email' | 'sms' | 'push');
  const linted = lintContents({
    template: row,
    defaultLocale: 'en',
    contents,
    layoutHtml: null,
    publishedSnippets: new Set(),
  });
  const now = new Date();
  const [version] = await db
    .insert(schema.messageTemplateVersion)
    .values({
      environment_id: row.environment_id,
      template_id: row.id,
      version_number: number,
      status: 'published',
      default_locale: 'en',
      contents,
      ...linted,
      change_note: number === 1 ? 'Seeded' : 'Reset to default',
      published_at: now,
      published_by_type: 'system',
      created_by_type: 'system',
    })
    .returning();
  if (!version) return null;
  if (row.published_version_id) {
    await db
      .update(schema.messageTemplateVersion)
      .set({ status: 'archived' })
      .where(eq(schema.messageTemplateVersion.id, row.published_version_id));
  }
  await db
    .update(schema.messageTemplate)
    .set({ published_version_id: version.id, updated_at: now })
    .where(eq(schema.messageTemplate.id, row.id));
  return version;
}

/** BR-F19-100 "Reset to default": the seeded version as a new published version. */
export async function resetSystemTemplate(row: TemplateRow, nextNumber: number) {
  return publishSeeded(row, nextNumber);
}

async function systemTemplate(key: string, channel: string): Promise<TemplateRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.messageTemplate)
    .where(
      and(
        eq(schema.messageTemplate.is_system, true),
        eq(schema.messageTemplate.system_key, key),
        eq(schema.messageTemplate.channel, channel as schema.TemplateChannel),
      ),
    )
    .limit(1);
  return row;
}

// ---------------------------------------------------------------------------------------------
// Effective settings (§5.28)

export type EffectiveSetting = {
  row: SettingRow | null;
  channel: NotificationChannelValue;
  isEnabled: boolean;
  templateId: string | null;
  senderIdentityId: string | null;
  delaySeconds: number;
  conditions: schema.NotificationConditions;
  staffRecipients: schema.NotificationStaffRecipients | null;
  bccEmails: string[];
  attachInvoicePdf: boolean;
  supersededByJourneyId: string | null;
};

export function defaultSetting(
  entry: NotificationCatalogEntry,
  channel: NotificationChannelValue,
): EffectiveSetting {
  return {
    row: null,
    channel,
    isEnabled: entry.channels[channel] ?? false,
    templateId: null,
    senderIdentityId: null,
    delaySeconds: entry.defaultDelaySeconds ?? 0,
    conditions: {},
    staffRecipients: null,
    bccEmails: [],
    attachInvoicePdf: false,
    supersededByJourneyId: null,
  };
}

export function fromRow(row: SettingRow): EffectiveSetting {
  return {
    row,
    channel: row.channel,
    isEnabled: row.is_enabled,
    templateId: row.template_id,
    senderIdentityId: row.sender_identity_id,
    delaySeconds: row.delay_seconds,
    conditions: row.conditions,
    staffRecipients: row.staff_recipients,
    bccEmails: row.bcc_emails,
    attachInvoicePdf: row.attach_invoice_pdf,
    supersededByJourneyId: row.superseded_by_journey_id,
  };
}

/** The setting of one channel: the sales-channel override, else the store-wide row, else defaults. */
export async function effectiveSetting(
  entry: NotificationCatalogEntry,
  channel: NotificationChannelValue,
  salesChannelId: string | null,
): Promise<EffectiveSetting> {
  const rows = await db
    .select()
    .from(schema.notificationSetting)
    .where(
      and(
        eq(schema.notificationSetting.notification_key, entry.key),
        eq(schema.notificationSetting.channel, channel),
        salesChannelId
          ? sql`(${schema.notificationSetting.sales_channel_id} is null or ${schema.notificationSetting.sales_channel_id} = ${salesChannelId})`
          : isNull(schema.notificationSetting.sales_channel_id),
      ),
    );
  const override = salesChannelId
    ? rows.find((r) => r.sales_channel_id === salesChannelId)
    : undefined;
  const base = rows.find((r) => r.sales_channel_id === null);
  const row = override ?? base;
  return row ? fromRow(row) : defaultSetting(entry, channel);
}

// ---------------------------------------------------------------------------------------------
// Render objects (§8.12.1) from F18 order representations

const money = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function orderObject(
  order: Partial<Order> & { id: string },
  extra: Record<string, unknown> = {},
): RenderScope {
  const address = (a: Order['shipping_address'] | undefined) =>
    a
      ? {
          name: [a.first_name, a.last_name].filter(Boolean).join(' ') || a.company_name,
          company: a.company_name,
          line1: a.street_address_1,
          line2: a.street_address_2,
          city: a.city,
          postal_code: a.postal_code,
          country: a.country,
          phone: a.phone,
        }
      : null;
  const totals = order.totals;
  const payment = order.payment;
  return {
    id: order.id,
    number: order.number ?? null,
    created_at: order.placed_at ?? order.created_at ?? null,
    status: order.status ?? null,
    channel: order.channel?.code ?? null,
    currency: order.currency ?? order.channel?.currency ?? null,
    locale: order.customer_locale ?? null,
    customer_email: order.customer_email ?? null,
    lines: (order.lines ?? []).map((line) => ({
      product_name: line.translated_product_name ?? line.product_name,
      variant_name: line.translated_variant_name ?? line.variant_name,
      sku: line.sku,
      quantity: line.quantity - line.quantity_cancelled,
      unit_price: line.unit_price.gross,
      total: line.total_price.gross,
      fulfilled_quantity: line.quantity_fulfilled,
      product_id: line.product_id,
    })),
    subtotal: money(totals?.subtotal.gross),
    discounts: (order.discounts ?? []).map((d) => ({
      name: d.translated_name ?? d.name,
      amount: d.amount,
      code: d.voucher_code,
    })),
    shipping_total: money(totals?.shipping.gross),
    tax_total: money(totals?.tax),
    total: money(totals?.total.gross),
    paid_total: money(payment?.total_charged),
    balance_due: money(payment?.amount_due),
    payment_method: payment?.payment_method_summary
      ? { summary: payment.payment_method_summary }
      : null,
    bank_transfer: null,
    shipping_address: address(order.shipping_address),
    billing_address: address(order.billing_address),
    delivery_method: order.delivery?.method ? { name: order.delivery.method.name } : null,
    customer_note: order.customer_note ?? null,
    status_url: null,
    payment_url: null,
    invoice_url: null,
    ...extra,
  };
}

function fulfillmentObject(f: Record<string, unknown>): RenderScope {
  const warehouse = f['warehouse'] as { name?: string } | null | undefined;
  return {
    id: f['id'] ?? null,
    number: f['number'] ?? null,
    status: f['status'] ?? null,
    carrier: f['carrier'] ?? null,
    tracking_number: f['tracking_number'] ?? null,
    tracking_url: f['tracking_url'] ?? null,
    shipped_at: f['shipped_at'] ?? null,
    delivered_at: f['delivered_at'] ?? null,
    lines: f['lines'] ?? [],
    pickup:
      f['delivery_type'] === 'pickup' || f['ready_for_pickup_at']
        ? { location: warehouse?.name ?? null, code: f['pickup_code_hint'] ?? null }
        : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Dispatch (§9.12 `notification.dispatch`)

export type NotificationRecipient =
  { customerId: string } | { email: string } | { phone: string } | { staff: true };

export type DispatchRequest = {
  key: string;
  /** Source event id (BR-F19-101), or a fresh id for manual sends. */
  eventId: string;
  recipient: NotificationRecipient;
  /** Render objects: `order`, `fulfillment`, `refund`, `trigger` … */
  data: RenderScope;
  /** Raw sales channel uuid (overrides, staff channel restrictions). */
  salesChannelId?: string | null;
  locale?: string | null;
  /** `notification.send_manual`: ignores the enabled flag, the conditions and the delay. */
  manual?: boolean;
  /** Only this channel (manual sends, double opt-in). */
  channel?: NotificationChannelValue;
  /** Raw id of what it is about (inbox links). */
  subjectId?: string | null;
};

export type DispatchResult = {
  messages: schema.MessageRow[];
  inbox: number;
  skipped: { channel: string; reason: string }[];
};

/** §5.28 conditions: min order total per currency, payment method types. */
export function conditionsPass(
  conditions: schema.NotificationConditions,
  data: RenderScope,
): boolean {
  const order = data['order'] as Record<string, unknown> | undefined;
  if (conditions.min_order_total?.length) {
    const currency = order?.['currency'];
    const total = order?.['total'];
    const threshold = conditions.min_order_total.find((t) => t.currency === currency);
    if (!threshold || typeof total !== 'string') return false;
    if (compareDecimal(total, threshold.amount) < 0) return false;
  }
  if (conditions.payment_method_types?.length) {
    const trigger = data['trigger'] as Record<string, unknown> | undefined;
    const type = trigger?.['payment_method_type'];
    if (typeof type !== 'string' || !conditions.payment_method_types.includes(type)) return false;
  }
  return true;
}

function recipientTag(recipient: NotificationRecipient): string {
  if ('customerId' in recipient) return `cus:${recipient.customerId}`;
  if ('email' in recipient) return `email:${recipient.email.toLowerCase()}`;
  if ('phone' in recipient) return `phone:${recipient.phone}`;
  return 'staff';
}

/** Sends one notification on its enabled channels; answers the queued messages. */
export async function dispatchNotification(
  deps: NotificationDependencies,
  dispatcher: MessageDispatcher | null,
  environment: NotificationEnvironment,
  request: DispatchRequest,
  actor: EventContext = systemActor(),
): Promise<DispatchResult> {
  const entry = notificationEntry(request.key);
  const result: DispatchResult = { messages: [], inbox: 0, skipped: [] };
  if (!entry) return result;
  await ensureSystemTemplates(environment.id);
  const channels = (Object.keys(entry.channels) as NotificationChannelValue[]).filter(
    (channel) => request.channel === undefined || channel === request.channel,
  );
  const now = deps.now();
  for (const channel of channels) {
    const setting = await effectiveSetting(entry, channel, request.salesChannelId ?? null);
    if (!request.manual) {
      if (setting.supersededByJourneyId) {
        result.skipped.push({ channel, reason: 'superseded' });
        continue;
      }
      if (!setting.isEnabled) {
        result.skipped.push({ channel, reason: 'disabled' });
        continue;
      }
      if (!conditionsPass(setting.conditions, request.data)) {
        result.skipped.push({ channel, reason: 'conditions' });
        continue;
      }
    }
    const templateChannel = entry.audience === 'staff' ? 'email' : channel;
    const template = setting.templateId
      ? (
          await db
            .select()
            .from(schema.messageTemplate)
            .where(eq(schema.messageTemplate.id, setting.templateId))
            .limit(1)
        )[0]
      : await systemTemplate(entry.key, templateChannel);
    if (!template) {
      result.skipped.push({ channel, reason: 'no_template' });
      continue;
    }
    const scheduledFor =
      !request.manual && setting.delaySeconds > 0
        ? new Date(now.getTime() + setting.delaySeconds * 1000)
        : null;
    if (entry.audience === 'customer') {
      if (!TEMPLATE_CHANNELS.has(channel)) continue;
      const recipient = request.recipient;
      const isCustomer = 'customerId' in recipient;
      const address =
        'email' in recipient ? recipient.email : 'phone' in recipient ? recipient.phone : null;
      if (!isCustomer && address === null) continue;
      if ('email' in recipient && channel !== 'email') continue;
      if ('phone' in recipient && channel === 'email') continue;
      const idempotencyKey = request.manual
        ? `ntf:${entry.key}:manual:${request.eventId}:${channel}`
        : `ntf:${entry.key}:${request.eventId}:${recipientTag(recipient)}:${channel}`;
      const { row, created } = await enqueueMessage(deps, actor, environment.id, {
        channel,
        messageClass: entry.messageClass,
        customerId: isCustomer ? recipient.customerId : null,
        address,
        sourceType: 'notification',
        notificationKey: entry.key,
        templateId: template.id,
        senderIdentityId: setting.senderIdentityId,
        locale: request.locale ?? null,
        data: request.data,
        idempotencyKey,
        scheduledFor,
        options:
          setting.bccEmails.length > 0 && channel === 'email' ? { bcc: setting.bccEmails } : {},
      });
      result.messages.push(row);
      if (created && !scheduledFor && dispatcher && DELIVERABLE.has(channel)) {
        await dispatcher.dispatchOne(environment, row.id, actor);
      }
      continue;
    }
    // Staff (BR-F19-102): F05 preferences and channel restrictions, ∩ staff_recipients.
    const recipients = await staffRecipients(deps, environment, entry, setting, request);
    if (channel === 'email') {
      for (const target of recipients.email) {
        const tag = target.userId ? `usr:${target.userId}` : `email:${target.email.toLowerCase()}`;
        const { row, created } = await enqueueMessage(deps, actor, environment.id, {
          channel: 'email',
          messageClass: 'transactional',
          audience: 'staff',
          staffUserId: target.userId,
          address: target.email,
          sourceType: 'notification',
          notificationKey: entry.key,
          templateId: template.id,
          senderIdentityId: setting.senderIdentityId,
          locale: target.locale,
          data: request.data,
          idempotencyKey: `ntf:${entry.key}:${request.eventId}:${tag}:email`,
          scheduledFor,
        });
        result.messages.push(row);
        if (created && !scheduledFor && dispatcher) {
          await dispatcher.dispatchOne(environment, row.id, actor);
        }
      }
      continue;
    }
    const targets = channel === 'in_app' ? recipients.inApp : recipients.slack;
    if (targets.length === 0) continue;
    const rendered = await renderInbox(deps, environment, template, request.data);
    if (!rendered) {
      result.skipped.push({ channel, reason: 'render_error' });
      continue;
    }
    for (const target of targets) {
      const delivered = await deps.staffInbox.deliver({
        environmentId: environment.id,
        notificationKey: entry.key,
        delivery: channel === 'in_app' ? 'in_app' : 'slack',
        userId: target.userId,
        slack: target.slack,
        title: rendered.title,
        body: rendered.body,
        subjectId: request.subjectId ?? null,
        idempotencyKey: `ntf:${entry.key}:${request.eventId}:${target.userId ?? 'slack'}:${channel}`,
      });
      if (delivered) result.inbox += 1;
      else result.skipped.push({ channel, reason: 'inbox_not_available' });
    }
  }
  return result;
}

type StaffTargets = {
  email: { userId: string | null; email: string; locale: string | null }[];
  inApp: { userId: string; slack: null }[];
  slack: { userId: string | null; slack: { channel: string } | schema.StaffSlackTarget }[];
};

async function staffRecipients(
  deps: NotificationDependencies,
  environment: NotificationEnvironment,
  entry: NotificationCatalogEntry,
  setting: EffectiveSetting,
  request: DispatchRequest,
): Promise<StaffTargets> {
  const out: StaffTargets = { email: [], inApp: [], slack: [] };
  const members = await deps.staffMembers.members({
    id: environment.id,
    storeId: environment.storeId,
    kind: environment.kind,
  });
  const byId = new Map(members.map((m) => [m.userId, m]));
  const chosen = setting.staffRecipients;
  const pickedUsers = new Set<string>(chosen?.user_ids ?? []);
  const pickedRoles = new Set<string>(chosen?.role_ids ?? []);
  const restricted = pickedUsers.size > 0 || pickedRoles.size > 0;
  const picked = (member: StaffMember) =>
    !restricted ||
    pickedUsers.has(member.userId) ||
    member.roleIds.some((role) => pickedRoles.has(role));
  const order = request.data['order'] as Record<string, unknown> | undefined;
  const trigger = (request.data['trigger'] ?? {}) as Record<string, unknown>;
  const event = {
    channelId: request.salesChannelId ?? null,
    data: { ...trigger, total: order?.['total'] ?? trigger['total'] },
  };
  if (entry.staffAlertType) {
    const alertMembers: AlertMember[] = members.filter(picked).map((m) => ({
      userId: m.userId,
      permissions: m.permissions,
      channelIds: m.channelIds,
    }));
    const recipients = resolveRecipients({
      alertType: entry.staffAlertType,
      event,
      members: alertMembers,
      preferences: await deps.staffMembers.preferences(entry.staffAlertType),
      now: deps.now(),
    });
    for (const recipient of recipients) {
      const member = recipient.userId ? byId.get(recipient.userId) : undefined;
      if (!member) continue;
      if (recipient.send_email) {
        out.email.push({ userId: member.userId, email: member.email, locale: member.locale });
      }
      if (recipient.in_app) out.inApp.push({ userId: member.userId, slack: null });
      if (recipient.slack) out.slack.push({ userId: member.userId, slack: recipient.slack });
    }
  } else if (restricted) {
    // No alert type (weekly digest): the chosen members, channel restrictions still apply.
    for (const member of members.filter(picked)) {
      const channelId = event.channelId;
      if (channelId && member.channelIds && !member.channelIds.includes(channelId)) continue;
      out.email.push({ userId: member.userId, email: member.email, locale: member.locale });
      out.inApp.push({ userId: member.userId, slack: null });
    }
  }
  for (const email of chosen?.emails ?? []) {
    if (!out.email.some((target) => target.email.toLowerCase() === email.toLowerCase())) {
      out.email.push({ userId: null, email, locale: null });
    }
  }
  if (chosen?.slack_channel)
    out.slack.push({ userId: null, slack: { channel: chosen.slack_channel } });
  return out;
}

/** Title and text of a staff inbox or Slack item, from the notification's email template. */
async function renderInbox(
  deps: NotificationDependencies,
  environment: NotificationEnvironment,
  template: TemplateRow,
  data: RenderScope,
): Promise<{ title: string; body: string } | null> {
  const version = await publishedVersionOf(template);
  if (!version) return null;
  const store = await deps.storeInfo.get(systemOperationContext(environment));
  const settings = await ensureSettings(environment.id);
  const locale = store.default_locale ?? version.default_locale;
  const scope: RenderScope = {
    ...baseScope({
      store,
      trackingHost: deps.trackingHost,
      channel: 'in_app',
      now: deps.now(),
      locale,
    }),
    ...data,
  };
  try {
    const rendered = await renderVersion({
      template,
      version,
      locale: contentIn(version, locale).locale,
      scope,
      layout: null,
      env: {
        timezone: settings.default_timezone_fallback ?? store.timezone,
        currency: store.currency,
        now: deps.now(),
        recommendations: deps.recommendations,
        snippet: snippetResolver(locale),
      },
    });
    return {
      title: rendered.subject ?? template.name,
      body: (rendered.text ?? '').trim().slice(0, 4000),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Domain events → notifications (§8.16 triggers)

const rawId = (prefix: string, value: unknown): string | null => {
  if (typeof value !== 'string' || value === '') return null;
  if (/^[0-9a-f-]{36}$/i.test(value)) return value;
  return decodePublicId(prefix, value) ?? null;
};

type Trigger = schema.NotificationTriggerRow;

/** The dispatch requests one stored event produces (one per catalog entry it triggers). */
export async function requestsFor(
  deps: NotificationDependencies,
  environment: NotificationEnvironment,
  trigger: Trigger,
): Promise<DispatchRequest[]> {
  const entries = notificationsTriggeredBy(trigger.event_type);
  if (entries.length === 0) return [];
  const data = trigger.data;
  const out: DispatchRequest[] = [];
  const base = { eventId: trigger.event_id, salesChannelId: trigger.channel_id };

  if (trigger.event_type.startsWith('customer.')) {
    const customerId = rawId('cus', data['customer_id'] ?? data['id'] ?? trigger.subject_id);
    const tokenUrl =
      data['confirm_url'] ?? data['reset_url'] ?? data['magic_url'] ?? data['token_url'] ?? null;
    const triggerData = { ...data, token_url: tokenUrl };
    for (const entry of entries) {
      if (entry.key === 'account.welcome') {
        const source = data['source'];
        if (data['is_guest_profile'] === true) continue;
        if (source !== 'storefront_signup' && source !== 'social') continue;
      }
      let recipient: NotificationRecipient | null = customerId ? { customerId } : null;
      if (entry.key === 'account.email_change_requested' && typeof data['new_email'] === 'string') {
        recipient = { email: data['new_email'] };
      }
      if (entry.key === 'account.email_changed' && typeof data['previous_email'] === 'string') {
        recipient = { email: data['previous_email'] };
      }
      if (!recipient) continue;
      out.push({
        ...base,
        key: entry.key,
        recipient,
        data: { trigger: triggerData },
        locale: typeof data['locale'] === 'string' ? data['locale'] : null,
        salesChannelId: rawId('chn', data['channel_id']) ?? trigger.channel_id,
        subjectId: customerId,
      });
    }
    return out;
  }

  if (trigger.event_type.startsWith('order.') || trigger.event_type.startsWith('payment.')) {
    const embedded = data['order'] as (Partial<Order> & { id?: string }) | null | undefined;
    const orderRef =
      (typeof data['id'] === 'string' && trigger.event_type.split('.').length === 2
        ? data['id']
        : null) ??
      embedded?.id ??
      (typeof data['order_id'] === 'string' ? data['order_id'] : null) ??
      trigger.subject_id;
    // Order events carry the order snapshot; the others only a reference: read the order.
    let order: (Partial<Order> & { id: string }) | null =
      typeof data['id'] === 'string' && 'lines' in data ? (data as unknown as Order) : null;
    if (!order && orderRef) {
      const ref = /^[0-9a-f-]{36}$/i.test(orderRef) ? encodePublicId('ord', orderRef) : orderRef;
      order = await deps.orders.get(systemOperationContext(environment), ref);
      order ??= embedded?.id ? { ...embedded, id: embedded.id } : null;
    }
    if (!order) return [];
    const fulfillment = data['fulfillment'] as Record<string, unknown> | undefined;
    const refund = data['refund'] as Record<string, unknown> | undefined;
    const notifyCustomer =
      (fulfillment?.['notify_customer'] ??
        refund?.['notify_customer'] ??
        data['notify_customer']) !== false;
    const objects: RenderScope = {
      order: orderObject(order),
      trigger: {
        ...data,
        payment_method_type: data['payment_method_type'] ?? null,
      },
    };
    if (fulfillment) objects['fulfillment'] = fulfillmentObject(fulfillment);
    if (refund) {
      objects['refund'] = {
        amount: data['amount'] ?? refund['amount'] ?? null,
        is_full: data['is_full'] ?? null,
        method: data['method'] ?? null,
        lines: refund['lines'] ?? [],
      };
    }
    const customerId = rawId('cus', order.customer?.id ?? null);
    const email = order.customer_email ?? order.customer?.email ?? null;
    const recipient: NotificationRecipient | null = customerId
      ? { customerId }
      : email
        ? { email }
        : null;
    const salesChannelId = rawId('chn', order.channel?.id ?? null) ?? trigger.channel_id;
    const orderId = rawId('ord', order.id);
    for (const entry of entries) {
      if (entry.key === 'order.bank_transfer_instructions') {
        if (data['payment_method_type'] !== 'bank_transfer' && !data['bank_transfer']) continue;
      }
      if (entry.key === 'order.payment_received') {
        // Only when the payment completed after the order was placed (async methods).
        const placed = order.placed_at ? Date.parse(order.placed_at) : NaN;
        const paid = order.paid_at ? Date.parse(order.paid_at) : NaN;
        if (!(paid - placed > 60_000)) continue;
      }
      if (entry.audience === 'customer') {
        // F18 §8.16: an invoice goes where it was sent, which may be another address.
        const to =
          entry.key === 'order.invoice_available' && typeof data['sent_to'] === 'string'
            ? { email: data['sent_to'] }
            : recipient;
        if (!notifyCustomer || !to) continue;
        out.push({
          ...base,
          key: entry.key,
          recipient: to,
          data: objects,
          // BR-F19-105: the order's language.
          locale: order.customer_locale ?? null,
          salesChannelId,
          subjectId: orderId,
        });
      } else {
        out.push({
          ...base,
          key: entry.key,
          recipient: { staff: true },
          data: objects,
          salesChannelId,
          subjectId: orderId,
        });
      }
    }
    return out;
  }

  // F20: the member's reward code, points that became available and the referrer's reward.
  if (trigger.event_type.startsWith('loyalty.') || trigger.event_type === 'referral.rewarded') {
    const customerId = rawId('cus', data['customer_id']);
    if (!customerId) return [];
    if (trigger.event_type === 'referral.rewarded' && data['party'] !== 'referrer') return [];
    const code = data['voucher_code'];
    if (trigger.event_type === 'loyalty.points_redeemed' && typeof code !== 'string') return [];
    return entries
      .filter((entry) => entry.audience === 'customer')
      .map((entry) => ({
        ...base,
        key: entry.key,
        recipient: { customerId },
        data: { trigger: { ...data, code: code ?? null } },
        subjectId: customerId,
      }));
  }

  // Staff alerts on other events (stock.low, review.submitted, payment.dispute.opened, …).
  for (const entry of entries) {
    if (entry.audience !== 'staff') continue;
    out.push({
      ...base,
      key: entry.key,
      recipient: { staff: true },
      data: { trigger: data },
      subjectId: null,
    });
  }
  return out;
}

const MAX_TRIGGER_ATTEMPTS = 5;

/** Handles the pending triggers of the current environment; answers how many it processed. */
function customerOfTrigger(trigger: schema.NotificationTriggerRow): string | null {
  const raw = trigger.subject_id;
  if (!raw) return null;
  return raw.startsWith('cus_') ? (decodePublicId('cus', raw) ?? null) : raw;
}

async function resetConsentOfTrigger(
  deps: NotificationDependencies,
  environment: NotificationEnvironment,
  trigger: schema.NotificationTriggerRow,
): Promise<void> {
  const customerId = customerOfTrigger(trigger);
  if (!customerId) return;
  await resetChangedAddresses(
    deps,
    environment.id,
    { requestId: newRequestId(), principal: { actor: { type: 'system', id: null } } },
    customerId,
  );
}

export async function processTriggers(
  deps: NotificationDependencies,
  dispatcher: MessageDispatcher | null,
  environment: NotificationEnvironment,
  limit = 100,
): Promise<number> {
  const pending = await db
    .select()
    .from(schema.notificationTrigger)
    .where(eq(schema.notificationTrigger.status, 'pending'))
    .orderBy(schema.notificationTrigger.occurred_at)
    .limit(limit)
    .for('update', { skipLocked: true });
  for (const trigger of pending) {
    const where = and(
      eq(schema.notificationTrigger.environment_id, trigger.environment_id),
      eq(schema.notificationTrigger.event_id, trigger.event_id),
    );
    try {
      if (trigger.event_type === 'customer.updated') {
        await resetConsentOfTrigger(deps, environment, trigger);
      }
      if (trigger.event_type === 'customer.deleted' && trigger.data['erased'] === true) {
        const customerId = customerOfTrigger(trigger);
        if (customerId) await eraseCustomerData(customerId);
      }
      for (const request of await requestsFor(deps, environment, trigger)) {
        await dispatchNotification(deps, dispatcher, environment, request);
      }
      await db
        .update(schema.notificationTrigger)
        .set({ status: 'processed', processed_at: deps.now(), attempts: trigger.attempts + 1 })
        .where(where);
    } catch (error) {
      const attempts = trigger.attempts + 1;
      await db
        .update(schema.notificationTrigger)
        .set({
          attempts,
          status: attempts >= MAX_TRIGGER_ATTEMPTS ? 'failed' : 'pending',
          last_error: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
        })
        .where(where);
    }
  }
  return pending.length;
}

export const NOTIFICATION_JOB = 'automations.notification_dispatch';

/** Every environment with pending triggers, processed in its own scope. */
export async function notificationTick(
  deps: NotificationDependencies,
  dispatcher: MessageDispatcher,
): Promise<number> {
  const environments = await runCrossEnv('notification_dispatch', async () => {
    const found = await db.execute<{
      id: string;
      organization_id: string;
      store_id: string;
      type: string;
    }>(sql`
      select distinct e.id, e.organization_id, e.store_id, e.type from notification_trigger t
        join environment e on e.id = t.environment_id
       where t.status = 'pending'
       limit 500`);
    return found.rows;
  });
  let handled = 0;
  for (const environment of environments) {
    handled += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.id,
      },
      () =>
        processTriggers(deps, dispatcher, {
          id: environment.id,
          organizationId: environment.organization_id,
          storeId: environment.store_id,
          kind: environment.type as EnvironmentKind,
        }),
    );
  }
  return handled;
}
