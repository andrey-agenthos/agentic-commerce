import { createHash, randomUUID } from 'node:crypto';
import {
  ApiError,
  automationError,
  decodePublicId,
  encodePublicId,
  NOTIFICATION_CATALOG,
  notificationEntry,
  type NotificationCatalogEntry,
  type NotificationChannelSetting,
  type NotificationChannelValue,
  type NotificationSetting,
  type notificationSendManual,
  type notificationSettingList,
  type notificationSettingUpdate,
  type templateResetToDefault,
} from '@commerce/contracts';
import { and, db, eq, isNull, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { EnvironmentKind } from '../gateway/ports.js';
import type { SenderAlert, SenderAlertSink } from './messaging-ports.js';
import {
  defaultSetting,
  dispatchNotification,
  ensureSystemTemplates,
  fromRow,
  orderObject,
  resetSystemTemplate,
  type EffectiveSetting,
  type NotificationDependencies,
  type NotificationEnvironment,
  type NotificationRecipient,
} from './notifications.js';
import type {
  AutomationDependencies,
  ConsentConfirmationRequest,
  ConsentNotifications,
} from './ports.js';
import { presentMessage } from './message.handlers.js';
import type { MessageDispatcher } from './sending.js';
import { findTemplate, nextVersionNumber, presentVersion } from './templates.js';

// F19 §9.6 `notification_setting.list/update`, `notification.send_manual`,
// `template.reset_to_default` (slice F19.12), and the two ports earlier slices left for the
// notifications: the double opt-in confirmation (F19.8) and the sender alerts (F19.7).

type SettingRow = schema.NotificationSettingRow;

const DELIVERABLE = new Set(['email', 'sms']);
const ref = (prefix: string, id: string | null) => (id ? encodePublicId(prefix, id) : null);

function notificationEnvironment(context: OperationContext): NotificationEnvironment {
  const environment = environmentOf(context);
  return {
    id: environment.id,
    organizationId: environment.organizationId,
    storeId: environment.storeId,
    kind: environment.kind,
  };
}

/** The environment row of the current scope, for callers without an operation context. */
async function environmentById(id: string): Promise<NotificationEnvironment | null> {
  const found = await db.execute<{ organization_id: string; store_id: string; type: string }>(
    sql`select organization_id, store_id, type from environment where id = ${id}`,
  );
  const row = found.rows[0];
  return row
    ? {
        id,
        organizationId: row.organization_id,
        storeId: row.store_id,
        kind: row.type as EnvironmentKind,
      }
    : null;
}

function presentChannel(
  setting: EffectiveSetting,
  salesChannelId: string | null,
  templates: Map<string, { id: string; key: string }>,
  systemTemplates: Map<string, { id: string; key: string }>,
  deliverable: boolean,
  entry: NotificationCatalogEntry,
): NotificationChannelSetting {
  const templateChannel = entry.audience === 'staff' ? 'email' : setting.channel;
  const template = setting.templateId
    ? templates.get(setting.templateId)
    : systemTemplates.get(`${entry.key}|${templateChannel}`);
  const recipients = setting.staffRecipients;
  return {
    channel: setting.channel,
    sales_channel_id: ref('chn', setting.row?.sales_channel_id ?? salesChannelId),
    is_enabled: setting.isEnabled,
    is_default: setting.row === null,
    template_id: ref('tpl', template?.id ?? null),
    template_key: template?.key ?? null,
    sender_identity_id: ref('sid', setting.senderIdentityId),
    delay_seconds: setting.delaySeconds,
    conditions: setting.conditions,
    staff_recipients: recipients
      ? {
          user_ids: (recipients.user_ids ?? []).map((id) => encodePublicId('usr', id)),
          role_ids: (recipients.role_ids ?? []).map((id) => encodePublicId('rol', id)),
          emails: recipients.emails ?? [],
          slack_channel: recipients.slack_channel ?? null,
        }
      : null,
    bcc_emails: setting.bccEmails,
    attach_invoice_pdf: setting.attachInvoicePdf,
    superseded_by_journey_id: ref('jrn', setting.supersededByJourneyId),
    deliverable,
    version: setting.row?.version ?? 0,
  };
}

async function presentAll(
  salesChannelId: string | null,
  only?: string,
): Promise<{ items: NotificationSetting[]; email_provider_missing: boolean }> {
  const rows = await db.select().from(schema.notificationSetting);
  const templates = await db
    .select({
      id: schema.messageTemplate.id,
      key: schema.messageTemplate.key,
      is_system: schema.messageTemplate.is_system,
      system_key: schema.messageTemplate.system_key,
      channel: schema.messageTemplate.channel,
    })
    .from(schema.messageTemplate)
    .where(eq(schema.messageTemplate.kind, 'message'));
  const byId = new Map(templates.map((t) => [t.id, { id: t.id, key: t.key }]));
  const system = new Map(
    templates
      .filter((t) => t.is_system && t.system_key)
      .map((t) => [`${t.system_key ?? ''}|${t.channel}`, { id: t.id, key: t.key }]),
  );
  const configs = await db
    .select({ channel: schema.messagingChannelConfig.channel })
    .from(schema.messagingChannelConfig)
    .where(eq(schema.messagingChannelConfig.status, 'active'));
  const active = new Set<string>(configs.map((c) => c.channel));
  const items: NotificationSetting[] = [];
  for (const entry of NOTIFICATION_CATALOG) {
    if (only && entry.key !== only) continue;
    const own = rows.filter((r) => r.notification_key === entry.key);
    const channels = (Object.keys(entry.channels) as NotificationChannelValue[]).map((channel) => {
      const base = own.find((r) => r.channel === channel && r.sales_channel_id === null);
      const override = salesChannelId
        ? own.find((r) => r.channel === channel && r.sales_channel_id === salesChannelId)
        : undefined;
      const row = override ?? base;
      const setting = row ? fromRow(row) : defaultSetting(entry, channel);
      // Staff email, and customer email/SMS, need an active provider; the rest is not built.
      const deliverable = DELIVERABLE.has(channel) && active.has(channel);
      return presentChannel(setting, salesChannelId, byId, system, deliverable, entry);
    });
    items.push({
      notification_key: entry.key,
      group: entry.group,
      audience: entry.audience,
      message_class: entry.messageClass,
      triggers: [...entry.triggers],
      staff_alert_type: entry.staffAlertType ?? null,
      invoice_attachable: entry.invoiceAttachable ?? false,
      channels,
      overridden_sales_channel_ids: [
        ...new Set(own.flatMap((r) => (r.sales_channel_id ? [r.sales_channel_id] : []))),
      ].map((id) => encodePublicId('chn', id)),
    });
  }
  return { items, email_provider_missing: !active.has('email') };
}

function decodeOrThrow(prefix: string, value: string, field: string): string {
  const id = decodePublicId(prefix, value);
  if (!id) throw notFound(field);
  return id;
}

export function notificationHandlers(
  deps: NotificationDependencies & Pick<AutomationDependencies, 'audit'>,
  dispatcher: MessageDispatcher,
) {
  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSystemTemplates(environment.id);
      const salesChannelId = input.sales_channel_id
        ? decodeOrThrow('chn', input.sales_channel_id, 'sales_channel_id')
        : null;
      return presentAll(salesChannelId);
    }) satisfies OperationHandler<typeof notificationSettingList>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const entry = notificationEntry(input.notification_key);
      if (!entry) throw notFound('notification_key');
      if (!(input.channel in entry.channels)) throw invalid('channel', 'not_in_catalog');
      await ensureSystemTemplates(environment.id);
      const salesChannelId = input.sales_channel_id
        ? decodeOrThrow('chn', input.sales_channel_id, 'sales_channel_id')
        : null;
      if (salesChannelId) {
        const [channel] = await db
          .select({ id: schema.channel.id })
          .from(schema.channel)
          .where(eq(schema.channel.id, salesChannelId))
          .limit(1);
        if (!channel) throw notFound('sales_channel_id');
      }
      const where = and(
        eq(schema.notificationSetting.notification_key, entry.key),
        eq(schema.notificationSetting.channel, input.channel),
        salesChannelId
          ? eq(schema.notificationSetting.sales_channel_id, salesChannelId)
          : isNull(schema.notificationSetting.sales_channel_id),
      );
      const [before] = await db
        .select()
        .from(schema.notificationSetting)
        .where(where)
        .limit(1)
        .for('update');
      if (
        input.expected_version !== undefined &&
        (before?.version ?? 0) !== input.expected_version
      ) {
        throw new ApiError({
          code: 'CONFLICT',
          field: 'expected_version',
          details: { current_version: before?.version ?? 0 },
        });
      }
      const audit = async (after: SettingRow | null) => {
        await writeAudit(deps.audit, context, {
          operation: 'notification_setting.update',
          action: before ? (after ? 'update' : 'delete') : 'create',
          resource: {
            type: 'notification_setting',
            id: (after ?? before)?.id ?? randomUUID(),
            display: `${entry.key} (${input.channel})`,
          },
          before: before ?? null,
          after,
        });
      };
      if (input.reset) {
        if (before) {
          await db.delete(schema.notificationSetting).where(where);
          await audit(null);
        }
        const [item] = (await presentAll(salesChannelId, entry.key)).items;
        if (!item) throw new ApiError({ code: 'INTERNAL' });
        return item;
      }
      const current = before ? fromRow(before) : defaultSetting(entry, input.channel);
      const enabled = input.is_enabled ?? current.isEnabled;
      // BR-F19-103: switching off the order confirmation needs an explicit confirmation.
      if (
        entry.key === 'order.confirmation' &&
        current.isEnabled &&
        !enabled &&
        input.confirm_disable !== true
      ) {
        throw invalid('confirm_disable', 'order_confirmation_disable_requires_confirmation');
      }
      const staff = entry.audience === 'staff';
      if (staff && (input.bcc_emails?.length || input.attach_invoice_pdf)) {
        throw invalid(
          input.bcc_emails?.length ? 'bcc_emails' : 'attach_invoice_pdf',
          'customer_only',
        );
      }
      if (!staff && input.staff_recipients) throw invalid('staff_recipients', 'staff_only');
      if (input.attach_invoice_pdf && !entry.invoiceAttachable) {
        throw invalid('attach_invoice_pdf', 'not_an_order_notification');
      }
      let templateId = current.templateId;
      if (input.template_id !== undefined) {
        if (input.template_id === null) templateId = null;
        else {
          const template = await findTemplate(input.template_id, { field: 'template_id' });
          const wanted = staff ? 'email' : input.channel;
          if (template.kind !== 'message' || template.channel !== wanted || template.archived_at) {
            throw invalid('template_id', 'channel_mismatch');
          }
          templateId = template.id;
        }
      }
      let senderId = current.senderIdentityId;
      if (input.sender_identity_id !== undefined) {
        if (input.sender_identity_id === null) senderId = null;
        else {
          const id = decodeOrThrow('sid', input.sender_identity_id, 'sender_identity_id');
          const [sender] = await db
            .select()
            .from(schema.senderIdentity)
            .where(eq(schema.senderIdentity.id, id))
            .limit(1);
          if (!sender) throw notFound('sender_identity_id');
          if (sender.channel !== (staff ? 'email' : input.channel)) {
            throw invalid('sender_identity_id', 'channel_mismatch');
          }
          senderId = sender.id;
        }
      }
      const recipients =
        input.staff_recipients === undefined
          ? current.staffRecipients
          : input.staff_recipients === null
            ? null
            : {
                user_ids: (input.staff_recipients.user_ids ?? []).map((id) =>
                  decodeOrThrow('usr', id, 'staff_recipients.user_ids'),
                ),
                role_ids: (input.staff_recipients.role_ids ?? []).map((id) =>
                  decodeOrThrow('rol', id, 'staff_recipients.role_ids'),
                ),
                emails: input.staff_recipients.emails ?? [],
                slack_channel: input.staff_recipients.slack_channel ?? null,
              };
      const values = {
        is_enabled: enabled,
        template_id: templateId,
        sender_identity_id: senderId,
        delay_seconds: input.delay_seconds ?? current.delaySeconds,
        conditions: input.conditions ?? current.conditions,
        staff_recipients: recipients,
        bcc_emails: input.bcc_emails ?? current.bccEmails,
        attach_invoice_pdf: input.attach_invoice_pdf ?? current.attachInvoicePdf,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      };
      let after: SettingRow | undefined;
      if (before) {
        [after] = await db
          .update(schema.notificationSetting)
          .set({ ...values, version: sql`${schema.notificationSetting.version} + 1` })
          .where(eq(schema.notificationSetting.id, before.id))
          .returning();
      } else {
        [after] = await db
          .insert(schema.notificationSetting)
          .values({
            environment_id: environment.id,
            notification_key: entry.key,
            audience: entry.audience,
            channel: input.channel,
            sales_channel_id: salesChannelId,
            ...values,
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
          })
          .returning();
      }
      if (!after) throw new ApiError({ code: 'INTERNAL' });
      await audit(after);
      const [item] = (await presentAll(salesChannelId, entry.key)).items;
      if (!item) throw new ApiError({ code: 'INTERNAL' });
      return item;
    }) satisfies OperationHandler<typeof notificationSettingUpdate>,

    sendManual: (async (input, context) => {
      const environment = notificationEnvironment(context);
      const entry = notificationEntry(input.notification_key);
      if (!entry) throw notFound('notification_key');
      if (entry.audience !== 'customer') throw invalid('notification_key', 'staff_notification');
      const channel = input.channel ?? 'email';
      if (!(channel in entry.channels)) throw invalid('channel', 'not_in_catalog');
      let data: Record<string, unknown> = { trigger: {} };
      let recipient: NotificationRecipient | null;
      let locale: string | null;
      let salesChannelId: string | null = null;
      let subjectId: string | null;
      if (input.subject_id.startsWith('cus_')) {
        const customer = await deps.customers.find(environment.id, input.subject_id).catch(() => {
          throw notFound('subject_id');
        });
        recipient = { customerId: customer.id };
        locale = customer.locale;
        subjectId = customer.id;
        if (!(channel === 'email' ? customer.email : customer.phone) && !input.recipient_override) {
          throw automationError('RECIPIENT_NOT_REACHABLE', 'subject_id');
        }
      } else {
        if (entry.subject !== 'order') throw invalid('subject_id', 'customer_expected');
        const order = await deps.orders.get(context, input.subject_id);
        if (!order) throw notFound('subject_id');
        data = { order: orderObject(order), trigger: {} };
        const customerId = order.customer?.id
          ? decodePublicId('cus', order.customer.id)
          : undefined;
        const email = order.customer_email ?? order.customer?.email ?? null;
        recipient = customerId ? { customerId } : email && channel === 'email' ? { email } : null;
        if (!recipient && order.customer_phone && channel === 'sms') {
          recipient = { phone: order.customer_phone };
        }
        locale = order.customer_locale;
        salesChannelId = decodePublicId('chn', order.channel.id) ?? null;
        subjectId = decodePublicId('ord', order.id) ?? null;
      }
      if (input.recipient_override) {
        const override =
          channel === 'email' ? input.recipient_override.email : input.recipient_override.phone;
        if (!override) throw automationError('RECIPIENT_NOT_REACHABLE', 'recipient_override');
        recipient = channel === 'email' ? { email: override } : { phone: override };
      }
      if (!recipient) throw automationError('RECIPIENT_NOT_REACHABLE', 'subject_id');
      const result = await dispatchNotification(
        deps,
        dispatcher,
        environment,
        {
          key: entry.key,
          eventId: randomUUID(),
          recipient,
          data,
          locale,
          salesChannelId,
          subjectId,
          manual: true,
          channel,
        },
        context,
      );
      const message = result.messages[0];
      if (!message) throw automationError('RECIPIENT_NOT_REACHABLE', 'subject_id');
      await writeAudit(deps.audit, context, {
        operation: 'notification.send_manual',
        action: 'execute',
        resource: { type: 'message', id: message.id, display: entry.key },
        before: null,
        after: null,
        context: { notification_key: entry.key, subject_id: input.subject_id },
      });
      const [fresh] = await db
        .select()
        .from(schema.message)
        .where(eq(schema.message.id, message.id))
        .limit(1);
      return presentMessage(deps.messagingTokenKey, fresh ?? message, context);
    }) satisfies OperationHandler<typeof notificationSendManual>,

    resetToDefault: (async (input, context) => {
      environmentOf(context);
      const row = await findTemplate(input.id, { lock: true });
      if (!row.is_system || !row.system_key) throw invalid('id', 'not_system');
      const version = await resetSystemTemplate(row, await nextVersionNumber(row.id));
      if (!version) throw invalid('id', 'not_system');
      await writeAudit(deps.audit, context, {
        operation: 'template.reset_to_default',
        action: 'update',
        resource: { type: 'message_template', id: row.id, display: row.key },
        before: null,
        after: { version_number: version.version_number },
      });
      return presentVersion(version);
    }) satisfies OperationHandler<typeof templateResetToDefault>,
  };
}

/** F19.8 port: the double opt-in confirmation as notification `consent.double_opt_in_confirmation`. */
export class NotificationConsentSender implements ConsentNotifications {
  constructor(
    private readonly deps: () => NotificationDependencies,
    private readonly dispatcher: () => MessageDispatcher,
  ) {}

  async sendConfirmation(request: ConsentConfirmationRequest): Promise<void> {
    if (request.channel !== 'email' && request.channel !== 'sms') return;
    const environment = await environmentById(request.environmentId);
    if (!environment) return;
    const recipient: NotificationRecipient =
      request.channel === 'email' ? { email: request.address } : { phone: request.address };
    await dispatchNotification(this.deps(), this.dispatcher(), environment, {
      key: 'consent.double_opt_in_confirmation',
      eventId: createHash('sha256').update(request.token).digest('hex').slice(0, 32),
      recipient,
      channel: request.channel,
      data: {
        trigger: {
          confirm_url: request.confirmUrl,
          topic_keys: request.topicKeys,
          channel: request.channel,
        },
      },
      locale: request.locale,
      subjectId: request.customerId,
    });
  }
}

/** F19.7 port: `staff.integration_error` for a degraded sender identity. */
export class NotificationSenderAlerts implements SenderAlertSink {
  constructor(
    private readonly deps: () => NotificationDependencies,
    private readonly dispatcher: () => MessageDispatcher,
  ) {}

  async send(alert: SenderAlert): Promise<void> {
    const environment = await environmentById(alert.environmentId);
    if (!environment) return;
    const day = this.deps().now().toISOString().slice(0, 10);
    await dispatchNotification(this.deps(), this.dispatcher(), environment, {
      key: alert.type,
      // At most one alert per identity, status and day.
      eventId: `${alert.senderIdentityId}:${alert.status}:${day}`,
      recipient: { staff: true },
      data: {
        trigger: {
          integration: alert.senderIdentityId,
          error: alert.failingRecords.map((r) => `${r.type} ${r.host}`).join(', '),
          status: alert.status,
          failing_records: alert.failingRecords,
        },
      },
      subjectId: null,
    });
  }
}
