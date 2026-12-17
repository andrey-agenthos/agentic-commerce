import { randomUUID } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  automationError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type analyticsDeliverability,
  type analyticsMessagingOverview,
  type FrequencyCapPolicy,
  type frequencyCapPolicyCreate,
  type frequencyCapPolicyDelete,
  type frequencyCapPolicyList,
  type frequencyCapPolicyUpdate,
  type Message,
  type messageGet,
  type messageList,
  type messageResend,
  type messageSendTransactional,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { maskAddress } from './consent-tokens.js';
import { normalizeAddress } from './consent.js';
import { inOrder, pageIds } from './list.js';
import { openAddress } from './message-tokens.js';
import type { AutomationDependencies } from './ports.js';
import { enqueueMessage, messageId, type MessageDispatcher } from './sending.js';

// F19 §9.8 frequency caps and §9.9 messages & analytics (slice F19.11).

type MessageRow = schema.MessageRow;
type CapRow = schema.FrequencyCapPolicyRow;

const MAX_CAPS = 20;
const DAY_S = 24 * 3600;
/** §5.27 seeded caps, inactive until the onboarding checklist turns them on. */
const SEEDED_CAPS = [
  { name: 'Email: max 4 / 7 days', channel: 'email', max_messages: 4, window_seconds: 7 * DAY_S },
  { name: 'SMS: max 2 / 7 days', channel: 'sms', max_messages: 2, window_seconds: 7 * DAY_S },
  { name: 'Push: max 1 / day', channel: 'push', max_messages: 1, window_seconds: DAY_S },
] as const;

const iso = (value: Date | null) => value?.toISOString() ?? null;
const ref = (prefix: string, id: string | null) => (id ? encodePublicId(prefix, id) : null);

function decodeRef(prefix: string, value: string, field: string): string {
  const id = decodePublicId(prefix, value);
  if (!id) throw notFound(field);
  return id;
}

export function presentCap(row: CapRow): FrequencyCapPolicy {
  return {
    id: encodePublicId('fcp', row.id),
    name: row.name,
    channel: row.channel,
    applies_to: row.applies_to,
    max_messages: row.max_messages,
    window_seconds: row.window_seconds,
    on_exceed: row.on_exceed,
    exempt_journey_ids: row.exempt_journey_ids.map((id) => encodePublicId('jrn', id)),
    is_active: row.is_active,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** BR-F19-131: addresses masked without `customers:read`, subjects need `read_content`. */
export function presentMessage(
  tokenKey: string,
  row: MessageRow,
  context: OperationContext,
): Message {
  const permissions = context.principal.permissions;
  const address = openAddress(tokenKey, row.environment_id, row.to_address);
  return {
    id: messageId(row.id),
    channel: row.channel,
    message_class: row.message_class,
    audience: row.audience,
    customer_id: ref('cus', row.customer_id),
    to_address: address
      ? permissions.has('customers:read')
        ? address
        : maskAddress(row.channel, address)
      : null,
    source_type: row.source_type,
    journey_id: ref('jrn', row.journey_id),
    node_id: row.node_id,
    broadcast_id: ref('bct', row.broadcast_id),
    notification_key: row.notification_key,
    ab_variant_key: row.ab_variant_key,
    template_id: ref('tpl', row.template_id),
    locale: row.locale,
    sender_identity_id: ref('sid', row.sender_identity_id),
    channel_config_id: ref('mcc', row.channel_config_id),
    topic_id: ref('stp', row.topic_id),
    subject: permissions.has('messages:read_content') ? row.subject : null,
    status: row.status,
    drop_reason: row.drop_reason,
    scheduled_for: iso(row.scheduled_for),
    queued_at: row.queued_at.toISOString(),
    sent_at: iso(row.sent_at),
    delivered_at: iso(row.delivered_at),
    first_opened_at: iso(row.first_opened_at),
    first_human_opened_at: iso(row.first_human_opened_at),
    first_clicked_at: iso(row.first_clicked_at),
    open_count: row.open_count,
    click_count: row.click_count,
    unsubscribed_at: iso(row.unsubscribed_at),
    complained_at: iso(row.complained_at),
    bounced_at: iso(row.bounced_at),
    converted_at: iso(row.converted_at),
    provider_message_id: row.provider_message_id,
    sms_segments: row.sms_segments,
    attempts: row.attempts,
    error_code: row.error_code,
    error_message: row.error_message,
    is_test: row.is_test,
    created_at: row.created_at.toISOString(),
  };
}

export function messageHandlers(deps: AutomationDependencies, dispatcher: MessageDispatcher) {
  const present = (row: MessageRow, context: OperationContext): Message =>
    presentMessage(deps.messagingTokenKey, row, context);

  async function findMessage(id: string): Promise<MessageRow> {
    const raw = decodeRef('msg', id, 'id');
    const [row] = await db.select().from(schema.message).where(eq(schema.message.id, raw)).limit(1);
    if (!row) throw notFound('id');
    return row;
  }

  async function reload(id: string): Promise<MessageRow> {
    const [row] = await db.select().from(schema.message).where(eq(schema.message.id, id)).limit(1);
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    return row;
  }

  function dispatchEnvironment(context: OperationContext) {
    const environment = environmentOf(context);
    return {
      id: environment.id,
      organizationId: environment.organizationId,
      kind: environment.kind,
    };
  }

  async function ensureCaps(environmentId: string): Promise<void> {
    const [any] = await db
      .select({ id: schema.frequencyCapPolicy.id })
      .from(schema.frequencyCapPolicy)
      .limit(1);
    if (any) return;
    const [settings] = await db
      .select({ metadata: schema.automationSettings.metadata })
      .from(schema.automationSettings)
      .limit(1);
    if (settings?.metadata['frequency_caps_seeded']) return;
    await db.insert(schema.frequencyCapPolicy).values(
      SEEDED_CAPS.map((cap) => ({
        ...cap,
        environment_id: environmentId,
        is_active: false,
        created_by_type: 'system' as const,
      })),
    );
    await db
      .update(schema.automationSettings)
      .set({
        metadata: sql`${schema.automationSettings.metadata} || '{"frequency_caps_seeded": true}'::jsonb`,
      })
      .where(eq(schema.automationSettings.environment_id, environmentId));
  }

  async function findCap(id: string, lock = false): Promise<CapRow> {
    const raw = decodeRef('fcp', id, 'id');
    const query = db
      .select()
      .from(schema.frequencyCapPolicy)
      .where(eq(schema.frequencyCapPolicy.id, raw))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  const journeyIds = (ids: readonly string[] | undefined) =>
    ids?.map((id, index) => decodeRef('jrn', id, `exempt_journey_ids.${String(index)}`));

  async function auditCap(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    before: CapRow | null,
    after: CapRow | null,
  ) {
    const row = (after ?? before) as CapRow;
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'frequency_cap_policy', id: row.id, display: row.name },
      before,
      after,
    });
  }

  return {
    list: (async (input, context) => {
      environmentOf(context);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const customerId = input.customer_id
        ? decodeRef('cus', input.customer_id, 'customer_id')
        : null;
      const journeyId = input.journey_id ? decodeRef('jrn', input.journey_id, 'journey_id') : null;
      const broadcastId = input.broadcast_id
        ? decodeRef('bct', input.broadcast_id, 'broadcast_id')
        : null;
      const conditions = [
        customerId ? sql`customer_id = ${customerId}` : null,
        input.channel ? sql`channel = ${input.channel}` : null,
        input.status ? sql`status = ${input.status}` : null,
        input.drop_reason ? sql`drop_reason = ${input.drop_reason}` : null,
        input.source_type ? sql`source_type = ${input.source_type}` : null,
        journeyId ? sql`journey_id = ${journeyId}` : null,
        broadcastId ? sql`broadcast_id = ${broadcastId}` : null,
        input.notification_key ? sql`notification_key = ${input.notification_key}` : null,
        input.from ? sql`created_at >= ${input.from}::timestamptz` : null,
        input.to ? sql`created_at < ${input.to}::timestamptz` : null,
      ].filter((condition) => condition !== null);
      const page = await pageIds(context, {
        op: 'message.list',
        table: sql`message`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where: conditions.length > 0 ? sql.join(conditions, sql` and `) : sql`true`,
        filter: [
          customerId,
          input.channel ?? null,
          input.status ?? null,
          input.drop_reason ?? null,
          input.source_type ?? null,
          journeyId,
          broadcastId,
          input.notification_key ?? null,
          input.from ?? null,
          input.to ?? null,
        ],
      });
      const rows = page.ids.length
        ? await db.select().from(schema.message).where(inArray(schema.message.id, page.ids))
        : [];
      return {
        items: inOrder(page.ids, rows).map((row) => present(row, context)),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof messageList>,

    get: (async (input, context) => {
      environmentOf(context);
      const row = await findMessage(input.id);
      const events = await db
        .select()
        .from(schema.messageEvent)
        .where(eq(schema.messageEvent.message_id, row.id))
        .orderBy(asc(schema.messageEvent.occurred_at), asc(schema.messageEvent.received_at));
      const canRead = context.principal.permissions.has('messages:read_content');
      const [content] = canRead
        ? await db
            .select()
            .from(schema.messageContent)
            .where(eq(schema.messageContent.message_id, row.id))
            .limit(1)
        : [];
      return {
        ...present(row, context),
        events: events.map((event) => ({
          event_type: event.event_type,
          occurred_at: event.occurred_at.toISOString(),
          bounce_type: event.bounce_type,
          bounce_code: event.bounce_code,
          link_index: event.link_index,
          url: event.url,
          is_machine_open: event.is_machine_open,
          is_bot_click: event.is_bot_click,
          detail: event.detail,
        })),
        tracked_links: row.tracked_links.map((link) => ({
          i: link.i,
          url: link.url,
          label: link.label,
        })),
        body: content ? { html: content.html, text: content.text, content: content.content } : null,
      };
    }) satisfies OperationHandler<typeof messageGet>,

    resend: (async (input, context) => {
      const environment = environmentOf(context);
      const original = await findMessage(input.id);
      if (
        original.message_class !== 'transactional' ||
        (original.status !== 'failed' && original.status !== 'bounced') ||
        !original.template_id
      ) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { status: original.status, message_class: original.message_class },
        });
      }
      const { row } = await enqueueMessage(deps, context, environment.id, {
        channel: original.channel,
        messageClass: original.message_class,
        audience: original.audience,
        customerId: original.customer_id,
        staffUserId: original.staff_user_id,
        // The customer's current address; a bare-address message keeps its address.
        address: original.customer_id
          ? null
          : openAddress(deps.messagingTokenKey, environment.id, original.to_address),
        sourceType: original.source_type,
        notificationKey: original.notification_key,
        templateId: original.template_id,
        templateVersionId: original.template_version_id,
        locale: original.locale,
        topicId: original.topic_id,
        senderIdentityId: original.sender_identity_id,
        data: original.render_data,
        idempotencyKey: `resend:${original.id}:${randomUUID()}`,
        options: original.send_options,
      });
      await dispatcher.dispatchOne(dispatchEnvironment(context), row.id, context);
      const sent = await reload(row.id);
      await writeAudit(deps.audit, context, {
        operation: 'message.resend',
        action: 'execute',
        resource: { type: 'message', id: sent.id, display: messageId(sent.id) },
        before: null,
        after: null,
      });
      return present(sent, context);
    }) satisfies OperationHandler<typeof messageResend>,

    sendTransactional: (async (input, context) => {
      const environment = environmentOf(context);
      const [template] = await db
        .select()
        .from(schema.messageTemplate)
        .where(
          and(
            eq(schema.messageTemplate.key, input.template_key),
            eq(schema.messageTemplate.kind, 'message'),
          ),
        )
        .limit(1);
      if (!template || template.archived_at) throw notFound('template_key');
      if (!template.published_version_id) throw invalid('template_key', 'not_published');
      if (template.channel !== 'email' && template.channel !== 'sms') {
        throw automationError('CHANNEL_NOT_CONFIGURED', 'template_key');
      }
      const channel = template.channel;
      let customerId: string | null = null;
      let address: string | null = null;
      if (input.to.customer_id) {
        const customer = await deps.customers
          .find(environment.id, input.to.customer_id)
          .catch(() => {
            throw notFound('to.customer_id');
          });
        customerId = customer.id;
        if (!(channel === 'email' ? customer.email : customer.phone)) {
          throw automationError('RECIPIENT_NOT_REACHABLE', 'to.customer_id');
        }
      } else {
        const raw = channel === 'email' ? input.to.email : input.to.phone;
        if (!raw) throw automationError('RECIPIENT_NOT_REACHABLE', 'to');
        address = normalizeAddress(channel, raw, channel === 'email' ? 'to.email' : 'to.phone');
      }
      const { row, created } = await enqueueMessage(deps, context, environment.id, {
        channel,
        messageClass: 'transactional',
        customerId,
        address,
        sourceType: 'api',
        templateId: template.id,
        locale: input.locale ?? null,
        data: { trigger: input.data ?? {}, ...(input.data ?? {}) },
        idempotencyKey: `api:${input.idempotency_key ?? randomUUID()}`,
      });
      if (created) await dispatcher.dispatchOne(dispatchEnvironment(context), row.id, context);
      return present(await reload(row.id), context);
    }) satisfies OperationHandler<typeof messageSendTransactional>,

    capList: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureCaps(environment.id);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'asc' }],
      });
      const page = await pageIds(context, {
        op: 'frequency_cap_policy.list',
        table: sql`frequency_cap_policy`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where: sql`true`,
        filter: [],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.frequencyCapPolicy)
            .where(inArray(schema.frequencyCapPolicy.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(presentCap), page_info: page.page_info };
    }) satisfies OperationHandler<typeof frequencyCapPolicyList>,

    capCreate: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureCaps(environment.id);
      const [count] = (
        await db.execute<{ n: string }>(sql`select count(*) as n from frequency_cap_policy`)
      ).rows;
      if (Number(count?.n ?? 0) >= MAX_CAPS) {
        throw new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', details: { limit: MAX_CAPS } });
      }
      const [row] = await db
        .insert(schema.frequencyCapPolicy)
        .values({
          environment_id: environment.id,
          name: input.name,
          channel: input.channel,
          applies_to: input.applies_to ?? 'all_marketing',
          max_messages: input.max_messages,
          window_seconds: input.window_seconds,
          on_exceed: input.on_exceed ?? 'drop',
          exempt_journey_ids: journeyIds(input.exempt_journey_ids) ?? [],
          is_active: input.is_active ?? true,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const created = row as CapRow;
      await auditCap(context, 'frequency_cap_policy.create', 'create', null, created);
      return presentCap(created);
    }) satisfies OperationHandler<typeof frequencyCapPolicyCreate>,

    capUpdate: (async (input, context) => {
      environmentOf(context);
      const before = await findCap(input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      const exempt = journeyIds(input.exempt_journey_ids);
      const [row] = await db
        .update(schema.frequencyCapPolicy)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.channel === undefined ? {} : { channel: input.channel }),
          ...(input.applies_to === undefined ? {} : { applies_to: input.applies_to }),
          ...(input.max_messages === undefined ? {} : { max_messages: input.max_messages }),
          ...(input.window_seconds === undefined ? {} : { window_seconds: input.window_seconds }),
          ...(input.on_exceed === undefined ? {} : { on_exceed: input.on_exceed }),
          ...(exempt === undefined ? {} : { exempt_journey_ids: exempt }),
          ...(input.is_active === undefined ? {} : { is_active: input.is_active }),
          version: sql`${schema.frequencyCapPolicy.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.frequencyCapPolicy.id, before.id))
        .returning();
      const updated = row as CapRow;
      await auditCap(context, 'frequency_cap_policy.update', 'update', before, updated);
      return presentCap(updated);
    }) satisfies OperationHandler<typeof frequencyCapPolicyUpdate>,

    capDelete: (async (input, context) => {
      environmentOf(context);
      const row = await findCap(input.id, true);
      assertExpectedVersion(row.version, input.expected_version);
      await db.delete(schema.frequencyCapPolicy).where(eq(schema.frequencyCapPolicy.id, row.id));
      await auditCap(context, 'frequency_cap_policy.delete', 'delete', row, null);
      return { id: encodePublicId('fcp', row.id), deleted: true as const };
    }) satisfies OperationHandler<typeof frequencyCapPolicyDelete>,

    overview: (async (input, context) => {
      environmentOf(context);
      if (input.to < input.from) throw invalid('to', 'before_from');
      const found = await db.execute<Record<string, string>>(sql`
        select day::text as day, sum(queued) as queued, sum(sent) as sent,
               sum(delivered) as delivered, sum(dropped) as dropped,
               sum(bounced_hard + bounced_soft) as bounced, sum(failed) as failed,
               sum(opened_unique) as opened_unique, sum(opened_human_unique) as opened_human_unique,
               sum(clicked_unique) as clicked_unique, sum(complained) as complained,
               sum(unsubscribed) as unsubscribed
          from message_daily_stat
         where day between ${input.from}::date and ${input.to}::date
           ${input.channel ? sql`and channel = ${input.channel}` : sql``}
           ${input.source_type ? sql`and source_type = ${input.source_type}` : sql``}
         group by day order by day`);
      const keys = [
        'queued',
        'sent',
        'delivered',
        'dropped',
        'bounced',
        'failed',
        'opened_unique',
        'opened_human_unique',
        'clicked_unique',
        'complained',
        'unsubscribed',
      ] as const;
      type Counters = Record<(typeof keys)[number], number>;
      const zero = (): Counters =>
        Object.fromEntries(keys.map((key) => [key, 0])) as unknown as Counters;
      const totals = zero();
      const series = found.rows.map((raw) => {
        const counters = zero();
        for (const key of keys) {
          counters[key] = Number(raw[key] ?? 0);
          totals[key] += counters[key];
        }
        return { day: raw['day'] ?? '', ...counters };
      });
      const rate = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
      return {
        totals,
        rates: {
          delivery: rate(totals.delivered, totals.sent),
          open_human: rate(totals.opened_human_unique, totals.delivered),
          open_all: rate(totals.opened_unique, totals.delivered),
          click: rate(totals.clicked_unique, totals.delivered),
          bounce: rate(totals.bounced, totals.sent),
          complaint: rate(totals.complained, totals.delivered),
          unsubscribe: rate(totals.unsubscribed, totals.delivered),
        },
        series,
      };
    }) satisfies OperationHandler<typeof analyticsMessagingOverview>,

    deliverability: (async (input, context) => {
      environmentOf(context);
      if (input.to < input.from) throw invalid('to', 'before_from');
      const senderId = input.sender_identity_id
        ? decodeRef('sid', input.sender_identity_id, 'sender_identity_id')
        : null;
      const from = sql`${input.from}::date`;
      const to = sql`(${input.to}::date + 1)`;
      const groups = await db.execute<Record<string, string>>(sql`
        select coalesce(m.recipient_domain_group, 'other') as domain_group,
               count(*) filter (where m.sent_at is not null) as sent,
               count(*) filter (where m.delivered_at is not null) as delivered,
               count(*) filter (where m.bounced_at is not null) as bounced,
               count(*) filter (where m.complained_at is not null) as complained,
               count(*) filter (where exists (select 1 from message_event e
                 where e.message_id = m.id and e.event_type = 'deferred')) as deferred
          from message m
         where m.channel = 'email' and m.sent_at >= ${from} and m.sent_at < ${to}
           ${senderId ? sql`and m.sender_identity_id = ${senderId}` : sql``}
         group by 1 order by 1`);
      const codes = await db.execute<{ code: string; n: string }>(sql`
        select e.bounce_code as code, count(*) as n from message_event e
         where e.event_type = 'bounced' and e.bounce_code is not null
           and e.occurred_at >= ${from} and e.occurred_at < ${to}
         group by 1 order by 2 desc, 1 limit 10`);
      const suppressions = await db.execute<{ reason: string; n: string }>(sql`
        select reason, count(*) as n from suppression_entry
         where channel = 'email' and created_at >= ${from} and created_at < ${to}
         group by 1 order by 2 desc, 1`);
      const senders = await db
        .select()
        .from(schema.senderIdentity)
        .where(eq(schema.senderIdentity.channel, 'email'));
      const rate = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
      return {
        by_provider: groups.rows.map((row) => {
          const sent = Number(row['sent'] ?? 0);
          const delivered = Number(row['delivered'] ?? 0);
          const bounced = Number(row['bounced'] ?? 0);
          const complained = Number(row['complained'] ?? 0);
          return {
            domain_group: row['domain_group'] as 'gmail' | 'outlook' | 'yahoo' | 'other',
            sent,
            delivered,
            bounced,
            complained,
            deferred: Number(row['deferred'] ?? 0),
            bounce_rate: rate(bounced, sent),
            complaint_rate: rate(complained, delivered),
          };
        }),
        top_bounce_codes: codes.rows.map((row) => ({ code: row.code, count: Number(row.n) })),
        suppressions_added: suppressions.rows.map((row) => ({
          reason: row.reason,
          count: Number(row.n),
        })),
        senders: senders.map((row) => ({
          id: encodePublicId('sid', row.id),
          from_email: row.from_email,
          domain: row.domain,
          verification_status: row.verification_status,
          dmarc_policy: row.dmarc_policy,
        })),
      };
    }) satisfies OperationHandler<typeof analyticsDeliverability>,
  };
}
