import { createHash } from 'node:crypto';
import { decodePublicId } from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { FastifyInstance } from 'fastify';
import type { EventContext } from '../attributes/support.js';
import type { MessagingEvent } from '../integrations/messaging-contract.js';
import { addSuppression, handleSmsKeyword, setConsent } from './consent.js';
import { environmentKey } from './consent-tokens.js';
import { openAddress } from './message-tokens.js';
import type { AutomationDependencies } from './ports.js';
import { SEND_UNCONFIRMED, bumpStats, emitMessage, recordEvent, systemActor } from './sending.js';
import { findProfile } from './store.js';

// F19 delivery feedback (slice F19.11): provider webhooks (§9.11 `POST /hooks/messaging/{mcc}`,
// verified and parsed by the F24 connector), bounce and complaint handling (BR-F19-78), inbound
// SMS keywords (BR-F19-79), and the tracking host's opens (§8.12.3, machine opens BR-F19-86) and
// clicks (§8.12.4, bot clicks BR-F19-87).

type MessageRow = schema.MessageRow;

const SECOND = 1000;
const DAY = 24 * 3600 * SECOND;
/** BR-F19-78: three soft bounces within 7 days suppress the address for 7 days. */
const SOFT_BOUNCE_LIMIT = 3;
const SOFT_BOUNCE_WINDOW_MS = 7 * DAY;

export type DeliveryDependencies = Pick<
  AutomationDependencies,
  | 'now'
  | 'messagingTokenKey'
  | 'consentNotifications'
  | 'trackingHost'
  | 'customers'
  | 'providers'
  | 'confirmSubscription'
>;

export const hashOfDetail = (environmentId: string, master: string, value: string | null) =>
  value
    ? createHash('sha256')
        .update(environmentKey(master, environmentId, 'tracking-detail'))
        .update(value)
        .digest('hex')
        .slice(0, 32)
    : null;

async function messageOfEvent(event: MessagingEvent): Promise<MessageRow | undefined> {
  const id = event.message_id ? decodePublicId('msg', event.message_id) : undefined;
  if (id) {
    const [row] = await db.select().from(schema.message).where(eq(schema.message.id, id)).limit(1);
    if (row) return row;
  }
  if (!event.provider_message_id) return undefined;
  const [row] = await db
    .select()
    .from(schema.message)
    .where(eq(schema.message.provider_message_id, event.provider_message_id))
    .limit(1);
  return row;
}

async function lockMessage(id: string): Promise<MessageRow> {
  const [row] = await db
    .select()
    .from(schema.message)
    .where(eq(schema.message.id, id))
    .limit(1)
    .for('update');
  if (!row) throw new Error(`message ${id} vanished`);
  return row;
}

async function update(id: string, set: Partial<typeof schema.message.$inferInsert>) {
  const [row] = await db
    .update(schema.message)
    .set({ ...set, updated_at: new Date() })
    .where(eq(schema.message.id, id))
    .returning();
  return row as MessageRow;
}

/** A message given up on for want of an answer; a delivery report is that answer. */
const isUnconfirmed = (row: MessageRow) =>
  row.status === 'failed' && row.error_code === SEND_UNCONFIRMED;

/** It did leave: counted as sent, and no longer as failed on the day it was given up on. */
async function takeBackFailure(row: MessageRow, at: Date): Promise<void> {
  await bumpStats(row, row.updated_at, { failed: -1 });
  await bumpStats(row, at, { sent: 1 });
}

const occurredAt = (event: MessagingEvent, fallback: Date) => {
  const at = new Date(event.occurred_at);
  return Number.isNaN(at.getTime()) ? fallback : at;
};

// ---------------------------------------------------------------------------------------------
// Provider events

/** Applies one normalized provider event (F24 §16.2 `MessagingEventSchema`) in the current scope. */
export async function applyProviderEvent(
  deps: DeliveryDependencies,
  environmentId: string,
  event: MessagingEvent,
  actor: EventContext = systemActor(),
): Promise<'applied' | 'duplicate' | 'unknown'> {
  if (event.type === 'sms.inbound') {
    if (!event.from || !event.body) return 'unknown';
    await handleSmsKeyword(deps, environmentId, actor, deps.customers, {
      from: event.from,
      body: event.body,
    });
    return 'applied';
  }
  const found = await messageOfEvent(event);
  if (!found) return 'unknown';
  const row = await lockMessage(found.id);
  const now = deps.now();
  const at = occurredAt(event, now);
  const providerEventId = event.provider_event_id?.slice(0, 512) ?? null;
  const detail = {
    ...(event.code ? { code: event.code } : {}),
    ...(event.diagnostic ? { diagnostic: event.diagnostic.slice(0, 500) } : {}),
  };
  const address = openAddress(deps.messagingTokenKey, environmentId, row.to_address);

  switch (event.type) {
    case 'message.delivered': {
      if (!(await recordEvent(row, 'delivered', at, { provider_event_id: providerEventId }))) {
        return 'duplicate';
      }
      if (row.delivered_at) return 'applied';
      const unconfirmed = isUnconfirmed(row);
      const next = await update(row.id, {
        delivered_at: at,
        ...(row.status === 'sent' || row.status === 'sending' || unconfirmed
          ? { status: 'delivered' }
          : {}),
        ...(unconfirmed ? { sent_at: row.sent_at ?? at, error_code: null } : {}),
      });
      if (unconfirmed) await takeBackFailure(row, at);
      await bumpStats(next, at, { delivered: 1 });
      await emitMessage(actor, 'message.delivered', next, at);
      return 'applied';
    }
    case 'message.deferred': {
      const recorded = await recordEvent(row, 'deferred', at, {
        provider_event_id: providerEventId,
        detail,
      });
      return recorded ? 'applied' : 'duplicate';
    }
    case 'message.bounced': {
      const bounceType =
        event.bounce_type === 'provider_global' ? 'hard' : (event.bounce_type ?? 'undetermined');
      if (
        !(await recordEvent(row, 'bounced', at, {
          provider_event_id: providerEventId,
          bounce_type: bounceType,
          bounce_code: event.code?.slice(0, 64) ?? null,
          detail: { ...detail, ...(event.bounce_type ? { provider_type: event.bounce_type } : {}) },
        }))
      ) {
        return 'duplicate';
      }
      const unconfirmed = isUnconfirmed(row);
      const next = await update(row.id, {
        status: 'bounced',
        bounced_at: row.bounced_at ?? at,
        ...(unconfirmed ? { sent_at: row.sent_at ?? at, error_code: null } : {}),
      });
      if (unconfirmed) await takeBackFailure(row, at);
      await bumpStats(next, at, bounceType === 'soft' ? { bounced_soft: 1 } : { bounced_hard: 1 });
      await emitMessage(actor, 'message.bounced', next, at, { bounce_type: bounceType });
      await suppressAfterBounce(deps, environmentId, actor, next, event, address, now);
      return 'applied';
    }
    case 'message.complained': {
      if (!(await recordEvent(row, 'complained', at, { provider_event_id: providerEventId }))) {
        return 'duplicate';
      }
      const next = await update(row.id, { complained_at: row.complained_at ?? at });
      await bumpStats(next, at, { complained: 1 });
      await emitMessage(actor, 'message.complained', next, at);
      await handleComplaint(deps, environmentId, actor, next, address);
      return 'applied';
    }
    case 'message.failed':
    case 'message.undelivered':
    case 'message.dropped': {
      if (
        !(await recordEvent(row, 'failed', at, {
          provider_event_id: providerEventId,
          detail: { ...detail, provider_type: event.type },
        }))
      ) {
        return 'duplicate';
      }
      if (isUnconfirmed(row) && event.code) {
        // The provider says it failed: that is the answer, and no later report turns it around.
        await update(row.id, { error_code: event.code.slice(0, 64) });
      }
      if (row.status === 'failed' || row.status === 'bounced') return 'applied';
      const next = await update(row.id, {
        status: 'failed',
        error_code: event.code?.slice(0, 64) ?? 'provider_failure',
        error_message: event.diagnostic?.slice(0, 2000) ?? null,
      });
      await bumpStats(next, at, { failed: 1 });
      await emitMessage(actor, 'message.failed', next, at);
      return 'applied';
    }
    case 'message.opened':
      await recordOpen(deps, row, { at, userAgent: null, ip: null, providerEventId });
      return 'applied';
    case 'message.clicked':
      await recordClick(deps, row, {
        at,
        index: null,
        url: event.url ?? null,
        userAgent: null,
        ip: null,
        providerEventId,
      });
      return 'applied';
    default:
      return 'unknown';
  }
}

/** BR-F19-78: hard bounce ⇒ suppression `all`; 3 soft bounces in 7 days ⇒ 7-day suppression. */
async function suppressAfterBounce(
  deps: DeliveryDependencies,
  environmentId: string,
  actor: EventContext,
  row: MessageRow,
  event: MessagingEvent,
  address: string | null,
  now: Date,
): Promise<void> {
  const channel = row.channel;
  if (!address || (channel !== 'email' && channel !== 'sms')) return;
  if (event.bounce_type === 'hard' || event.bounce_type === 'provider_global') {
    await addSuppression(deps, environmentId, actor, {
      channel,
      address,
      reason: event.bounce_type === 'hard' ? 'hard_bounce' : 'provider_global',
      detail: { bounce_code: event.code ?? null },
      sourceMessageId: row.id,
    });
    return;
  }
  if (event.bounce_type !== 'soft' || !row.to_address_hash) return;
  const since = new Date(now.getTime() - SOFT_BOUNCE_WINDOW_MS);
  const [counted] = (
    await db.execute<{ n: string }>(sql`
      select count(*) as n from message_event e
        join message m on m.id = e.message_id
       where m.to_address_hash = ${row.to_address_hash} and m.channel = ${channel}
         and e.event_type = 'bounced' and e.bounce_type = 'soft' and e.occurred_at > ${since}`)
  ).rows;
  if (Number(counted?.n ?? 0) < SOFT_BOUNCE_LIMIT) return;
  await addSuppression(deps, environmentId, actor, {
    channel,
    address,
    reason: 'soft_bounce_repeated',
    expiresAt: new Date(now.getTime() + SOFT_BOUNCE_WINDOW_MS),
    sourceMessageId: row.id,
  });
}

/**
 * BR-F19-78 / AC-F19-42: a complaint suppresses the address for marketing and unsubscribes the
 * customer from email marketing: the channel level and every email topic (source `complaint`).
 */
async function handleComplaint(
  deps: DeliveryDependencies,
  environmentId: string,
  actor: EventContext,
  row: MessageRow,
  address: string | null,
): Promise<void> {
  if (row.channel !== 'email') return;
  if (address) {
    await addSuppression(deps, environmentId, actor, {
      channel: 'email',
      address,
      reason: 'complaint',
      sourceMessageId: row.id,
    });
  }
  if (!row.customer_id) return;
  const change = {
    status: 'unsubscribed' as const,
    source: 'complaint' as const,
    messageId: row.id,
  };
  await setConsent(deps, environmentId, actor, row.customer_id, 'email', null, change);
  const topics = await db
    .select()
    .from(schema.subscriptionTopic)
    .where(
      and(
        eq(schema.subscriptionTopic.status, 'active'),
        sql`'email' = any(${schema.subscriptionTopic.channels})`,
      ),
    );
  for (const topic of topics) {
    await setConsent(deps, environmentId, actor, row.customer_id, 'email', topic, change);
  }
}

// ---------------------------------------------------------------------------------------------
// Opens and clicks (§8.12.3, §8.12.4)

/** Apple Mail Privacy Protection fetches through Apple's network (17.0.0.0/8). */
const APPLE_PROXY = /^(::ffff:)?17\./;
const IMAGE_PROXY_UA = /GoogleImageProxy|YahooMailProxy|ggpht\.com/i;
const SCANNER_UA =
  /bot|crawl|spider|scanner|barracuda|proofpoint|mimecast|safelinks|urldefense|python-requests|curl\/|wget|headless/i;
const PREFETCH_MS = 2 * SECOND;

/** BR-F19-86: an open by a privacy proxy or image prefetcher, not by a person. */
export function isMachineOpen(input: {
  userAgent: string | null;
  ip: string | null;
  at: Date;
  deliveredAt: Date | null;
  sentAt: Date | null;
}): boolean {
  const ua = input.userAgent?.trim() ?? '';
  if (input.ip && APPLE_PROXY.test(input.ip)) return true;
  if (ua === 'Mozilla/5.0') return true;
  const reference = input.deliveredAt ?? input.sentAt;
  const early = reference !== null && input.at.getTime() - reference.getTime() < PREFETCH_MS;
  return early && (ua === '' || IMAGE_PROXY_UA.test(ua));
}

export async function recordOpen(
  deps: Pick<DeliveryDependencies, 'now' | 'messagingTokenKey'>,
  initial: MessageRow,
  input: { at: Date; userAgent: string | null; ip: string | null; providerEventId?: string | null },
  actor: EventContext = systemActor(),
): Promise<boolean> {
  const row = await lockMessage(initial.id);
  const machine = isMachineOpen({
    userAgent: input.userAgent,
    ip: input.ip,
    at: input.at,
    deliveredAt: row.delivered_at,
    sentAt: row.sent_at,
  });
  const recorded = await recordEvent(row, 'opened', input.at, {
    provider_event_id: input.providerEventId ?? null,
    is_machine_open: machine,
    user_agent_hash: hashOfDetail(row.environment_id, deps.messagingTokenKey, input.userAgent),
    ip_hash: hashOfDetail(row.environment_id, deps.messagingTokenKey, input.ip),
  });
  if (!recorded) return false;
  const firstOpen = row.first_opened_at === null;
  const firstHuman = !machine && row.first_human_opened_at === null;
  const next = await update(row.id, {
    open_count: row.open_count + 1,
    ...(firstOpen ? { first_opened_at: input.at } : {}),
    ...(firstHuman ? { first_human_opened_at: input.at } : {}),
  });
  await bumpStats(next, input.at, {
    opened: 1,
    opened_unique: firstOpen ? 1 : 0,
    opened_human_unique: firstHuman ? 1 : 0,
  });
  // BR-F19-86: machine opens never update the profile's engagement.
  if (!machine && next.customer_id && next.channel === 'email') {
    const profile = await findProfile(next.customer_id);
    if (profile) {
      await db
        .update(schema.customerProfile)
        .set({ last_email_open_at: input.at })
        .where(eq(schema.customerProfile.customer_id, next.customer_id));
    }
  }
  await emitMessage(actor, 'message.opened', next, input.at, { is_machine_open: machine });
  return true;
}

/** BR-F19-87: a security scanner's click, not a person's. */
export async function isBotClick(
  row: MessageRow,
  input: { userAgent: string | null; at: Date },
): Promise<boolean> {
  if (input.userAgent && SCANNER_UA.test(input.userAgent)) return true;
  const reference = row.delivered_at ?? row.sent_at;
  if (reference && input.at.getTime() - reference.getTime() < PREFETCH_MS) return true;
  // Every link clicked within one second: a scanner following each link.
  const links = row.tracked_links.length;
  if (links < 2) return false;
  const since = new Date(input.at.getTime() - SECOND);
  const [recent] = (
    await db.execute<{ n: string }>(sql`
      select count(distinct link_index) as n from message_event
       where message_id = ${row.id} and event_type = 'clicked' and occurred_at >= ${since}`)
  ).rows;
  return Number(recent?.n ?? 0) + 1 >= links;
}

export async function recordClick(
  deps: Pick<DeliveryDependencies, 'now' | 'messagingTokenKey'>,
  initial: MessageRow,
  input: {
    at: Date;
    index: number | null;
    url: string | null;
    userAgent: string | null;
    ip: string | null;
    providerEventId?: string | null;
  },
  actor: EventContext = systemActor(),
): Promise<boolean> {
  const row = await lockMessage(initial.id);
  const bot = await isBotClick(row, input);
  const recorded = await recordEvent(row, 'clicked', input.at, {
    provider_event_id: input.providerEventId ?? null,
    link_index: input.index,
    url: input.url?.slice(0, 2048) ?? null,
    is_bot_click: bot,
    user_agent_hash: hashOfDetail(row.environment_id, deps.messagingTokenKey, input.userAgent),
    ip_hash: hashOfDetail(row.environment_id, deps.messagingTokenKey, input.ip),
  });
  if (!recorded || bot) return recorded;
  const firstClick = row.first_clicked_at === null;
  const next = await update(row.id, {
    click_count: row.click_count + 1,
    ...(firstClick ? { first_clicked_at: input.at } : {}),
  });
  await bumpStats(next, input.at, { clicked: 1, clicked_unique: firstClick ? 1 : 0 });
  if (next.customer_id && next.channel === 'email') {
    await db
      .update(schema.customerProfile)
      .set({ last_email_click_at: input.at })
      .where(eq(schema.customerProfile.customer_id, next.customer_id));
  }
  await emitMessage(actor, 'message.clicked', next, input.at, { url: input.url });
  return true;
}

/** BR-F19-76: an unsubscribe through a message's link is recorded on the message. */
export async function recordUnsubscribe(
  deps: Pick<DeliveryDependencies, 'now'>,
  messageRowId: string,
  actor: EventContext,
): Promise<void> {
  const [found] = await db
    .select()
    .from(schema.message)
    .where(eq(schema.message.id, messageRowId))
    .limit(1);
  if (!found || found.unsubscribed_at) return;
  const row = await lockMessage(found.id);
  const at = deps.now();
  await recordEvent(row, 'unsubscribed', at);
  const next = await update(row.id, { unsubscribed_at: at });
  await bumpStats(next, at, { unsubscribed: 1 });
  await emitMessage(actor, 'message.unsubscribed', next, at);
}

// ---------------------------------------------------------------------------------------------
// §9.11 `POST /hooks/messaging/{mcc}`

export const MESSAGING_WEBHOOK_PATH = '/hooks/messaging/:config';

export type MessagingWebhookRequest = {
  config: string;
  url: string;
  headers: Record<string, string>;
  rawBody: Buffer;
};

/**
 * Verifies the request with the config's F24 connector (`verify_webhook`: SNS signature, Twilio
 * `X-Twilio-Signature`), parses it (`parse_webhook`) and applies each event in the config's
 * environment. Answers 404 for an unknown config and 401 for a bad signature; providers retry
 * anything but 2xx, so processing errors surface as 500.
 */
export async function receiveMessagingWebhook(
  deps: DeliveryDependencies,
  request: MessagingWebhookRequest,
): Promise<{ status: 200 | 401 | 404; applied: number }> {
  const id = decodePublicId('mcc', request.config);
  if (!id) return { status: 404, applied: 0 };
  const found = await runCrossEnv('messaging_webhook_lookup', async () => {
    const rows = await db.execute<{
      environment_id: string;
      organization_id: string;
      connection: string | null;
    }>(sql`select c.environment_id, e.organization_id, c.integration_connection_id as connection
        from messaging_channel_config c join environment e on e.id = c.environment_id
       where c.id = ${id}`);
    return rows.rows[0];
  });
  if (!found?.connection) return { status: 404, applied: 0 };
  const connection = found.connection;
  return runInScope(
    {
      kind: 'environment',
      organizationId: found.organization_id,
      environmentId: found.environment_id,
    },
    async () => {
      const body = {
        headers: request.headers,
        raw_body_base64: request.rawBody.toString('base64'),
        url: request.url,
      };
      const verified = await deps.providers.invoke(connection, 'verify_webhook', body);
      const valid = verified.ok && (verified.output as { valid?: unknown } | null)?.valid === true;
      if (!valid) return { status: 401 as const, applied: 0 };
      const parsed = await deps.providers.invoke(connection, 'parse_webhook', body);
      if (!parsed.ok) return { status: 200 as const, applied: 0 };
      const output = parsed.output as { events?: MessagingEvent[]; subscribe_url?: string | null };
      if (output.subscribe_url) await deps.confirmSubscription(output.subscribe_url);
      let applied = 0;
      for (const event of output.events ?? []) {
        const outcome = await applyProviderEvent(deps, found.environment_id, event);
        if (outcome === 'applied') applied += 1;
      }
      return { status: 200 as const, applied };
    },
  );
}

/** Registers the webhook route with a raw-body parser of its own (signatures need the bytes). */
export function registerMessagingWebhookRoute(
  fastify: FastifyInstance,
  deps: DeliveryDependencies,
): void {
  void fastify.register((scope, _options, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, next) => {
      next(null, body);
    });
    scope.post<{ Params: { config: string } }>(MESSAGING_WEBHOOK_PATH, async (request, reply) => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers[name.toLowerCase()] = value;
      }
      const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const host = headers['x-forwarded-host'] ?? headers['host'] ?? deps.trackingHost;
      const answer = await receiveMessagingWebhook(deps, {
        config: request.params.config,
        url: `https://${host}${request.url}`,
        headers,
        rawBody: raw,
      });
      return reply.status(answer.status).send({ received: answer.status === 200 });
    });
    done();
  });
}

/** The webhook endpoint as a Nest provider; `app.ts` registers its route on Fastify. */
export class MessagingDelivery {
  constructor(readonly deps: DeliveryDependencies) {}

  register(fastify: FastifyInstance): void {
    registerMessagingWebhookRoute(fastify, this.deps);
  }
}
