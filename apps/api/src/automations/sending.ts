import { randomUUID } from 'node:crypto';
import { encodePublicId, type MessageEventData } from '@commerce/contracts';
import { and, db, eq, inArray, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { EnvironmentKind } from '../gateway/ports.js';
import {
  activeSuppression,
  addSuppression,
  customerAddress,
  hashOf,
  marketingConsentGiven,
  normalizeAddress,
} from './consent.js';
import { PREFERENCE_TOKEN_TTL_S, signConsentToken } from './consent-tokens.js';
import { renderLiquid } from './liquid.js';
import { configId, resolveSender } from './messaging.js';
import { openAddress, sealAddress, signMessageToken } from './message-tokens.js';
import type { AutomationDependencies, CustomerSummary } from './ports.js';
import { ensureSettings, findProfile } from './store.js';
import { baseScope, type RenderScope, type StoreObject } from './template-context.js';
import {
  publishedVersionOf,
  renderVersion,
  snippetResolver,
  TemplateRenderFailure,
  type TemplateRow,
  type VersionRow,
} from './templates.js';

// F19 §8.13 the send pipeline (slice F19.11): a message is queued once per idempotency key,
// and the dispatcher checks eligibility immediately before sending (BR-F19-70: sandbox →
// marketing pause → person → address → suppression → consent → sunset → frequency caps → quiet
// hours → provider and sender → render), renders the template with tracked links (§8.12.3–4),
// routes it to the provider (§8.12.5) under its rate limit, and retries transient provider
// errors (BR-F19-89). Every step runs inside the caller's environment scope.

type MessageRow = schema.MessageRow;
type ConfigRow = schema.MessagingChannelConfigRow;
type SettingsRow = schema.AutomationSettingsRow;

export const messageId = (id: string) => encodePublicId('msg', id);

/** The error code of a message whose provider call left no result (a crash in between). */
export const SEND_UNCONFIRMED = 'send_unconfirmed';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** §8.13: a message still queued 24 h after it became due expires. */
const EXPIRE_AFTER_MS = 24 * HOUR;
/** BR-F19-81 / §5.27: quiet hours and cap delays defer at most 24 h. */
const MAX_DEFER_MS = 24 * HOUR;
/** BR-F19-89: transient provider errors retry after 30 s, 2 min, 10 min, 1 h, 4 h. */
export const RETRY_DELAYS_MS = [30 * SECOND, 2 * MINUTE, 10 * MINUTE, HOUR, 4 * HOUR];
/** Far longer than any provider call takes. */
const UNCONFIRMED_AFTER_MS = 15 * MINUTE;
/** BR-F19-80: the statuses a frequency cap counts. */
export const CAP_COUNTED = ['queued', 'scheduled', 'sending', 'sent', 'delivered'] as const;
/** Channels the pipeline can deliver until F19.23 adds push, in-app, WhatsApp and Viber. */
const DELIVERABLE = new Set(['email', 'sms']);
const CONSENT_CHANNELS = new Set(['email', 'sms', 'push', 'whatsapp', 'viber']);

export type SendRequest = {
  channel: schema.MessageChannel;
  messageClass: schema.MessageClass;
  audience?: 'customer' | 'staff';
  /** Raw customer uuid. */
  customerId?: string | null;
  staffUserId?: string | null;
  /** An explicit address (no customer, or an override of the customer's current one). */
  address?: string | null;
  sourceType: schema.MessageSourceType;
  journeyId?: string | null;
  journeyVersionId?: string | null;
  enrollmentId?: string | null;
  nodeId?: string | null;
  broadcastId?: string | null;
  notificationKey?: string | null;
  abVariantKey?: string | null;
  /** Raw template uuid; the published version is rendered unless `templateVersionId` pins one. */
  templateId: string;
  templateVersionId?: string | null;
  locale?: string | null;
  topicId?: string | null;
  senderIdentityId?: string | null;
  /** The trigger payload the template is rendered with (`order`, `checkout`, `trigger` …). */
  data?: Record<string, unknown>;
  idempotencyKey: string;
  scheduledFor?: Date | null;
  isTest?: boolean;
  options?: schema.MessageSendOptions;
};

export type SendingDependencies = Pick<
  AutomationDependencies,
  | 'now'
  | 'messagingTokenKey'
  | 'consentNotifications'
  | 'trackingHost'
  | 'customers'
  | 'providers'
  | 'recommendations'
  | 'storeInfo'
>;

/** The environment a dispatch runs in (its kind decides the sandbox rule, BR-F19-130). */
export type DispatchEnvironment = { id: string; organizationId: string; kind: EnvironmentKind };

export const systemActor = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

// ---------------------------------------------------------------------------------------------
// Events, history and daily stats

export function messageEventData(
  row: MessageRow,
  at: Date,
  extra: Partial<Pick<MessageEventData, 'bounce_type' | 'is_machine_open' | 'url'>> = {},
): MessageEventData {
  return {
    message_id: messageId(row.id),
    channel: row.channel,
    message_class: row.message_class,
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    source_type: row.source_type,
    journey_id: row.journey_id ? encodePublicId('jrn', row.journey_id) : null,
    node_id: row.node_id,
    broadcast_id: row.broadcast_id ? encodePublicId('bct', row.broadcast_id) : null,
    notification_key: row.notification_key,
    template_id: row.template_id ? encodePublicId('tpl', row.template_id) : null,
    ab_variant_key: row.ab_variant_key,
    status: row.status,
    drop_reason: row.drop_reason,
    bounce_type: extra.bounce_type ?? null,
    is_machine_open: extra.is_machine_open ?? null,
    url: extra.url ?? null,
    occurred_at: at.toISOString(),
  };
}

export async function emitMessage(
  actor: EventContext,
  type: string,
  row: MessageRow,
  at: Date,
  extra: Parameters<typeof messageEventData>[2] = {},
): Promise<void> {
  await emit(actor, type, row.id, messageEventData(row, at, extra));
}

/** Appends one `message_event`; false when its provider event id was already recorded. */
export async function recordEvent(
  row: MessageRow,
  type: schema.MessageEventType,
  at: Date,
  fields: Partial<
    Pick<
      schema.MessageEventRow,
      | 'provider_event_id'
      | 'bounce_type'
      | 'bounce_code'
      | 'link_index'
      | 'url'
      | 'is_machine_open'
      | 'is_bot_click'
      | 'user_agent_hash'
      | 'ip_hash'
      | 'detail'
    >
  > = {},
): Promise<boolean> {
  const inserted = await db
    .insert(schema.messageEvent)
    .values({
      environment_id: row.environment_id,
      message_id: row.id,
      customer_id: row.customer_id,
      event_type: type,
      occurred_at: at,
      ...fields,
    })
    .onConflictDoNothing()
    .returning({ id: schema.messageEvent.id });
  return inserted.length > 0;
}

/** §5.30 day boundaries: `default_timezone_fallback`, else UTC (recorded in §16.1). */
function statDay(at: Date, timezone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone ?? 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** Adds to the §5.30 counters of the message's source on the day of `at`. */
export async function bumpStats(
  row: MessageRow,
  at: Date,
  counters: Partial<Record<schema.MessageStatCounter, number>>,
): Promise<void> {
  const entries = Object.entries(counters).filter(([, value]) => value !== 0);
  if (entries.length === 0) return;
  const [settings] = await db
    .select({ tz: schema.automationSettings.default_timezone_fallback })
    .from(schema.automationSettings)
    .limit(1);
  const columns = entries.map(([name]) => sql.identifier(name));
  const values = entries.map(([, value]) => sql`${value}`);
  const updates = entries.map(
    ([name]) =>
      sql`${sql.identifier(name)} = message_daily_stat.${sql.identifier(name)} + excluded.${sql.identifier(name)}`,
  );
  const sourceId = row.journey_id ?? row.broadcast_id;
  await db.execute(sql`
    insert into message_daily_stat (id, environment_id, day, source_type, source_id, node_id,
      notification_key, template_id, channel, ab_variant_key, ${sql.join(columns, sql`, `)})
    values (${randomUUID()}, ${row.environment_id}, ${statDay(at, settings?.tz ?? null)}::date,
      ${row.source_type}, ${sourceId}, ${row.node_id}, ${row.notification_key}, ${row.template_id},
      ${row.channel}, ${row.ab_variant_key}, ${sql.join(values, sql`, `)})
    on conflict (environment_id, day, source_type,
      COALESCE(source_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(node_id, ''),
      COALESCE(notification_key, ''),
      COALESCE(template_id, '00000000-0000-0000-0000-000000000000'::uuid), channel,
      COALESCE(ab_variant_key, ''))
    do update set ${sql.join(updates, sql`, `)}`);
}

async function updateMessage(
  id: string,
  set: Partial<typeof schema.message.$inferInsert>,
): Promise<MessageRow> {
  const [row] = await db
    .update(schema.message)
    .set({ updated_at: new Date(), ...set })
    .where(eq(schema.message.id, id))
    .returning();
  if (!row) throw new Error(`message ${id} vanished`);
  return row;
}

// ---------------------------------------------------------------------------------------------
// §8.13 send(request): queue once per idempotency key

/** Queues a message; the same idempotency key answers the existing message (§5.21). */
export async function enqueueMessage(
  deps: SendingDependencies,
  actor: EventContext,
  environmentId: string,
  request: SendRequest,
): Promise<{ row: MessageRow; created: boolean }> {
  const now = deps.now();
  const scheduled = request.scheduledFor && request.scheduledFor.getTime() > now.getTime();
  const inserted = await db
    .insert(schema.message)
    .values({
      environment_id: environmentId,
      channel: request.channel,
      message_class: request.messageClass,
      audience: request.audience ?? 'customer',
      customer_id: request.customerId ?? null,
      staff_user_id: request.staffUserId ?? null,
      to_address: request.address
        ? sealAddress(deps.messagingTokenKey, environmentId, request.address)
        : null,
      source_type: request.sourceType,
      journey_id: request.journeyId ?? null,
      journey_version_id: request.journeyVersionId ?? null,
      enrollment_id: request.enrollmentId ?? null,
      node_id: request.nodeId ?? null,
      broadcast_id: request.broadcastId ?? null,
      notification_key: request.notificationKey ?? null,
      ab_variant_key: request.abVariantKey ?? null,
      template_id: request.templateId,
      template_version_id: request.templateVersionId ?? null,
      locale: request.locale ?? null,
      topic_id: request.topicId ?? null,
      sender_identity_id: request.senderIdentityId ?? null,
      status: scheduled ? 'scheduled' : 'queued',
      scheduled_for: scheduled ? request.scheduledFor : null,
      queued_at: now,
      idempotency_key: request.idempotencyKey,
      is_test: request.isTest ?? false,
      render_data: request.data ?? {},
      send_options: request.options ?? {},
      created_at: now,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) {
    const [existing] = await db
      .select()
      .from(schema.message)
      .where(eq(schema.message.idempotency_key, request.idempotencyKey))
      .limit(1);
    if (!existing) throw new Error('message idempotency conflict without a row');
    return { row: existing, created: false };
  }
  await recordEvent(row, scheduled ? 'scheduled' : 'queued', now);
  await bumpStats(row, now, { queued: 1 });
  await emitMessage(actor, 'message.queued', row, now);
  return { row, created: true };
}

// ---------------------------------------------------------------------------------------------
// Time zones (quiet hours, BR-F19-81)

type LocalParts = { y: number; m: number; d: number; minutes: number; weekday: number };

function localParts(at: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return {
    y: Number(part('year')),
    m: Number(part('month')),
    d: Number(part('day')),
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
    weekday: weekdays.indexOf(part('weekday')) + 1,
  };
}

/** The UTC instant of a wall-clock time in `timeZone`. */
export function zonedTime(
  y: number,
  m: number,
  d: number,
  minutes: number,
  timeZone: string,
): Date {
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  let guess = wall;
  for (let i = 0; i < 2; i += 1) {
    const local = localParts(new Date(guess), timeZone);
    const shown = Date.UTC(
      local.y,
      local.m - 1,
      local.d,
      Math.floor(local.minutes / 60),
      local.minutes % 60,
    );
    guess += wall - shown;
  }
  return new Date(guess);
}

const minutesOf = (hhmm: string) => {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

/** BR-F19-81: when the quiet window that contains `at` ends (recipient local time), or null. */
export function quietWindowEnd(
  at: Date,
  timeZone: string,
  rule: { enabled?: boolean; start?: string; end?: string; days?: number[] } | undefined,
): Date | null {
  if (!rule?.enabled || !rule.start || !rule.end) return null;
  const start = minutesOf(rule.start);
  const end = minutesOf(rule.end);
  if (start === end) return null;
  const local = localParts(at, timeZone);
  const overnight = start > end;
  let inWindow: boolean;
  let startedYesterday = false;
  if (overnight) {
    if (local.minutes >= start) inWindow = true;
    else if (local.minutes < end) {
      inWindow = true;
      startedYesterday = true;
    } else inWindow = false;
  } else inWindow = local.minutes >= start && local.minutes < end;
  if (!inWindow) return null;
  const startWeekday = startedYesterday ? ((local.weekday + 5) % 7) + 1 : local.weekday;
  if (rule.days && rule.days.length > 0 && !rule.days.includes(startWeekday)) return null;
  const endsTomorrow = overnight && !startedYesterday;
  const base = new Date(Date.UTC(local.y, local.m - 1, local.d + (endsTomorrow ? 1 : 0)));
  return zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), end, timeZone);
}

// ---------------------------------------------------------------------------------------------
// Addresses

export function domainGroup(email: string): schema.RecipientDomainGroup {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain)) return 'outlook';
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(domain)) return 'yahoo';
  return 'other';
}

export function allowlisted(settings: SettingsRow, channel: string, address: string): boolean {
  const allow = settings.sandbox_allowlist as {
    emails?: string[];
    domains?: string[];
    phones?: string[];
  };
  if (channel === 'email') {
    const lower = address.toLowerCase();
    return (
      (allow.emails ?? []).some((e) => e.toLowerCase() === lower) ||
      (allow.domains ?? []).some((d) => lower.endsWith(`@${d.toLowerCase().replace(/^@/, '')}`))
    );
  }
  return (allow.phones ?? []).includes(address);
}

// ---------------------------------------------------------------------------------------------
// Rendering with tracked links (§8.12.1, §8.12.3, §8.12.4)

const HREF = /<a\b([^>]*?)\bhref\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi;

function addMissingParams(url: string, params: Record<string, string>): string {
  try {
    const parsed = new URL(url);
    for (const [key, value] of Object.entries(params)) {
      if (value !== '' && !parsed.searchParams.has(key)) parsed.searchParams.set(key, value);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/** BR-F19-85: rewrites http(s) links (never unsubscribe/preference links or `data-notrack`). */
export function rewriteLinks(
  html: string,
  options: {
    trackingBase: string;
    track: boolean;
    utm: Record<string, string>;
    clickToken: (index: number) => string;
  },
): { html: string; links: schema.TrackedLink[] } {
  const links: schema.TrackedLink[] = [];
  const out = html.replace(
    HREF,
    (whole, before: string, quote: string, href: string, after: string, inner: string) => {
      const attributes = `${before} ${after}`;
      if (!/^https?:\/\//i.test(href) || /\bdata-notrack\b/i.test(attributes)) return whole;
      if (href.startsWith(`${options.trackingBase}/`)) return whole;
      if (links.length >= 200) return whole;
      const url = addMissingParams(href.replace(/&amp;/g, '&'), options.utm);
      const index = links.length;
      const label = inner
        .replace(/<[^>]+>/g, '')
        .trim()
        .slice(0, 200);
      const blockId = /\bdata-block-id\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] ?? null;
      links.push({ i: index, url, label: label === '' ? null : label, block_id: blockId });
      const target = options.track
        ? `${options.trackingBase}/c/${options.clickToken(index)}`
        : url.replace(/&/g, '&amp;');
      return `<a${before}href=${quote}${target}${quote}${after}>${inner}</a>`;
    },
  );
  return { html: out, links };
}

function customerObject(
  customer: CustomerSummary,
  profile: schema.CustomerProfileRow | null,
  accountUrl: string | null,
): RenderScope {
  const fullName = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
  return {
    id: encodePublicId('cus', customer.id),
    email: customer.email,
    first_name: customer.first_name,
    last_name: customer.last_name,
    full_name: fullName === '' ? null : fullName,
    phone: customer.phone,
    locale: profile?.locale ?? customer.locale,
    timezone: profile?.timezone ?? null,
    created_at: customer.created_at.toISOString(),
    is_guest: customer.is_guest_profile,
    attributes: profile?.attributes ?? {},
    traits: profile?.traits ?? {},
    account_url: accountUrl,
  };
}

export type RenderedMessage = {
  locale: string;
  subject: string | null;
  html: string | null;
  text: string | null;
  content: Record<string, unknown> | null;
  smsSegments: number | null;
  links: schema.TrackedLink[];
  headers: Record<string, string>;
};

type RenderInput = {
  row: MessageRow;
  template: TemplateRow;
  version: VersionRow;
  store: StoreObject;
  settings: SettingsRow;
  customer: CustomerSummary | null;
  profile: schema.CustomerProfileRow | null;
  timezone: string;
  trackingHost: string;
};

async function renderMessage(
  deps: SendingDependencies,
  input: RenderInput,
): Promise<RenderedMessage> {
  const { row, template, version, store, settings, customer, profile } = input;
  const now = deps.now();
  const env = row.environment_id;
  const base = `https://${input.trackingHost}`;
  // BR-F19-82: the profile's locale, the customer's, the channel default, the template default.
  const requested =
    row.locale ??
    profile?.locale ??
    customer?.locale ??
    store.default_locale ??
    version.default_locale;
  const scope: RenderScope = {
    ...baseScope({
      store,
      trackingHost: input.trackingHost,
      channel: row.channel,
      now,
      locale: requested,
    }),
    ...row.render_data,
  };
  const links = scope['links'] as Record<string, unknown>;
  const headers: Record<string, string> = {};
  if (customer && CONSENT_CHANNELS.has(row.channel)) {
    const unsubscribe = signConsentToken(deps.messagingTokenKey, {
      k: 'u',
      e: env,
      c: customer.id,
      ch: row.channel,
      ...(row.topic_id ? { t: row.topic_id } : {}),
      m: row.id,
    });
    const preferences = signConsentToken(deps.messagingTokenKey, {
      k: 'p',
      e: env,
      c: customer.id,
      ch: row.channel,
      m: row.id,
      x: Math.floor(now.getTime() / 1000) + PREFERENCE_TOKEN_TTL_S,
    });
    links['unsubscribe_url'] = `${base}/u/${unsubscribe}`;
    links['preferences_url'] = `${base}/preferences/${preferences}`;
    if (row.message_class === 'marketing' && row.channel === 'email') {
      // RFC 8058 one-click (BR-F19-76).
      headers['List-Unsubscribe'] = `<${base}/u/${unsubscribe}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }
    scope['customer'] = customerObject(
      customer,
      profile,
      (links['account_url'] as string | undefined) ?? null,
    );
  } else {
    links['unsubscribe_url'] = null;
    links['preferences_url'] = null;
  }
  links['view_in_browser_url'] = `${base}/v/${signMessageToken(deps.messagingTokenKey, {
    kind: 'v',
    environmentId: env,
    messageId: row.id,
    index: 0,
  })}`;
  scope['message'] = { id: messageId(row.id), channel: row.channel, subject: null };
  const currency =
    ((scope['order'] ?? scope['checkout']) as { currency?: string } | undefined)?.currency ??
    store.currency;
  const layoutRow = template.layout_template_id
    ? (
        await db
          .select()
          .from(schema.messageTemplate)
          .where(eq(schema.messageTemplate.id, template.layout_template_id))
          .limit(1)
      )[0]
    : undefined;
  const layout = layoutRow ? await publishedVersionOf(layoutRow) : null;
  const rendered = await renderVersion({
    template,
    version,
    locale: requested,
    scope,
    layout,
    env: {
      timezone: input.timezone,
      currency,
      now,
      recommendations: deps.recommendations,
      snippet: snippetResolver(requested),
    },
  });
  let html = rendered.html;
  let tracked: schema.TrackedLink[] = [];
  if (html !== null) {
    const options = row.send_options;
    const trackClicks = options.track_clicks ?? settings.link_tracking_default;
    const trackOpens = options.track_opens ?? settings.open_tracking_default;
    const utm: Record<string, string> = {};
    const utmScope = {
      store,
      message: { channel: row.channel },
      campaign: {},
      source: { slug: row.notification_key ?? row.source_type, node_key: row.node_id },
    };
    for (const [key, source] of Object.entries(settings.utm_defaults as Record<string, string>)) {
      try {
        utm[key] = (
          await renderLiquid(source, utmScope, {
            locale: rendered.locale,
            timezone: input.timezone,
            currency,
            now,
            recommendations: deps.recommendations,
            snippet: () => Promise.resolve(null),
          })
        ).trim();
      } catch {
        utm[key] = '';
      }
    }
    const rewritten = rewriteLinks(html, {
      trackingBase: base,
      track: trackClicks,
      utm,
      clickToken: (index) =>
        signMessageToken(deps.messagingTokenKey, {
          kind: 'c',
          environmentId: env,
          messageId: row.id,
          index,
        }),
    });
    html = rewritten.html;
    tracked = rewritten.links;
    if (trackOpens) {
      const pixel = `<img src="${base}/o/${signMessageToken(deps.messagingTokenKey, {
        kind: 'o',
        environmentId: env,
        messageId: row.id,
        index: 0,
      })}.gif" width="1" height="1" alt="" style="display:none">`;
      html = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, `${pixel}</body>`)
        : `${html}${pixel}`;
    }
  }
  return {
    locale: rendered.locale,
    subject: rendered.subject,
    html,
    text: rendered.text,
    content: rendered.content,
    smsSegments: rendered.sms_segments?.segments ?? null,
    links: tracked,
    headers,
  };
}

// ---------------------------------------------------------------------------------------------
// The dispatcher (§8.13)

export type DispatchOutcome =
  'sending' | 'sent' | 'dropped' | 'deferred' | 'retry' | 'failed' | 'expired' | 'skipped';

type Bucket = { tokens: number; at: number };

/** What a message's source still says about it right before it leaves. */
export type SendGuard = (
  row: MessageRow,
  environment: DispatchEnvironment,
) => Promise<
  | { drop: schema.MessageDropReason; detail?: Record<string, unknown> }
  | { defer: Date; why: string }
  | null
>;

type RouteRequest = Pick<MessageRow, 'channel' | 'message_class' | 'sender_identity_id'>;
type MessageRoute = {
  config: ConfigRow | undefined;
  sender: schema.SenderIdentityRow | undefined;
  reason?: schema.MessageDropReason;
};

/** The active provider and the usable sender of a message (BR-F19-156). */
export async function messageRoute(row: RouteRequest): Promise<MessageRoute> {
  if (!DELIVERABLE.has(row.channel)) return { config: undefined, sender: undefined };
  const resolved = await resolveSender(
    row.channel as schema.SenderChannel,
    row.message_class,
    row.sender_identity_id,
  );
  const configs = await db
    .select()
    .from(schema.messagingChannelConfig)
    .where(
      and(
        eq(schema.messagingChannelConfig.channel, row.channel as schema.MessagingChannel),
        eq(schema.messagingChannelConfig.status, 'active'),
      ),
    );
  const identityConfig = resolved.ok ? resolved.identity.channel_config_id : null;
  const byPurpose = (purpose: string) =>
    configs.find((c) => c.purpose === purpose && c.is_default) ??
    configs.find((c) => c.purpose === purpose);
  const config =
    (identityConfig ? configs.find((c) => c.id === identityConfig) : undefined) ??
    byPurpose(row.message_class) ??
    byPurpose('all');
  if (!config) return { config: undefined, sender: undefined };
  if (!resolved.ok) return { config, sender: undefined, reason: resolved.reason };
  return { config, sender: resolved.identity };
}

export class MessageDispatcher {
  readonly #guards = new Map<schema.MessageSourceType, SendGuard>();

  readonly #buckets = new Map<string, Bucket>();

  constructor(private readonly deps: SendingDependencies) {}

  /** A module that owns a source of messages checks them again at dispatch. */
  guard(source: schema.MessageSourceType, guard: SendGuard): void {
    this.#guards.set(source, guard);
  }

  /** §8.12.5 token bucket per provider config (`rate_limit_per_second`). */
  #take(config: ConfigRow, now: number): boolean {
    const rate = Number(config.rate_limit_per_second);
    const capacity = Math.max(1, rate);
    const bucket = this.#buckets.get(config.id) ?? { tokens: capacity, at: now };
    bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / 1000) * rate);
    bucket.at = now;
    this.#buckets.set(config.id, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Dispatches the due messages of the current environment; answers how many it handled. */
  async dispatchDue(environment: DispatchEnvironment, limit = 100): Promise<number> {
    let handled = 0;
    for (const id of await this.due(limit)) {
      const outcome = await this.dispatchOne(environment, id);
      if (outcome !== 'skipped') handled += 1;
    }
    return handled;
  }

  /** The ids of the current environment's due messages, oldest first. */
  async due(limit = 100): Promise<string[]> {
    const now = this.deps.now();
    const due = await db
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(
        and(
          inArray(schema.message.status, ['queued', 'scheduled']),
          sql`coalesce(${schema.message.scheduled_for}, ${schema.message.queued_at}) <= ${now}`,
          // F19.19: the emails of a paused one-time email wait until it is resumed.
          sql`not exists (select 1 from broadcast b
                           where b.id = ${schema.message.broadcast_id} and b.status = 'paused')`,
        ),
      )
      .orderBy(sql`coalesce(${schema.message.scheduled_for}, ${schema.message.queued_at})`)
      .limit(limit);
    return due.map((message) => message.id);
  }

  /**
   * Gives up on messages left `sending`: the provider may or may not have them, so they are marked
   * failed and never sent again. A later delivery report corrects them.
   */
  async failUnconfirmed(actor: EventContext = systemActor(), limit = 100): Promise<number> {
    const now = this.deps.now();
    const stale = await db
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(
        and(
          eq(schema.message.status, 'sending'),
          sql`${schema.message.updated_at} <= ${new Date(now.getTime() - UNCONFIRMED_AFTER_MS)}`,
        ),
      )
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const { id } of stale) {
      const row = await updateMessage(id, {
        status: 'failed',
        error_code: SEND_UNCONFIRMED,
        error_message: null,
        updated_at: now,
      });
      await recordEvent(row, 'failed', now, { detail: { code: SEND_UNCONFIRMED } });
      await bumpStats(row, now, { failed: 1 });
      await emitMessage(actor, 'message.failed', row, now);
    }
    return stale.length;
  }

  /**
   * One message through eligibility, render and the provider. With `handOver`, the message is left
   * `sending` and the provider call is given back to be run after this transaction has committed,
   * so that a crash can never send it a second time.
   */
  async dispatchOne(
    environment: DispatchEnvironment,
    id: string,
    actor: EventContext = systemActor(),
    handOver?: (send: () => Promise<DispatchOutcome>) => void,
  ): Promise<DispatchOutcome> {
    const deps = this.deps;
    const now = deps.now();
    const [locked] = await db
      .select()
      .from(schema.message)
      .where(eq(schema.message.id, id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!locked || (locked.status !== 'queued' && locked.status !== 'scheduled')) return 'skipped';
    const dueAt = locked.scheduled_for ?? locked.queued_at;
    if (dueAt.getTime() > now.getTime()) return 'skipped';
    let row = locked;

    if (now.getTime() - dueAt.getTime() > EXPIRE_AFTER_MS) {
      row = await updateMessage(row.id, { status: 'expired' });
      await recordEvent(row, 'expired', now);
      return 'expired';
    }

    const drop = async (reason: schema.MessageDropReason, detail: Record<string, unknown> = {}) => {
      row = await updateMessage(row.id, { status: 'dropped', drop_reason: reason });
      await recordEvent(row, 'dropped', now, { detail: { reason, ...detail } });
      await bumpStats(row, now, { dropped: 1 });
      await emitMessage(actor, 'message.dropped', row, now);
      return 'dropped' as const;
    };
    const defer = async (until: Date, why: string) => {
      row = await updateMessage(row.id, { status: 'scheduled', scheduled_for: until });
      await recordEvent(row, 'scheduled', now, { detail: { reason: why } });
      return 'deferred' as const;
    };

    const settings = await ensureSettings(row.environment_id);
    const store = await deps.storeInfo.get(systemOperationContext(environment));
    const marketing = row.message_class === 'marketing';
    const channel = row.channel;
    const isProduction = environment.kind === 'production';

    // Person (BR-F19-70 order; the address is needed by the sandbox rule).
    const customer = row.customer_id
      ? await deps.customers.byId(row.environment_id, row.customer_id)
      : null;
    const profile = customer ? await findProfile(customer.id) : null;
    let address = openAddress(deps.messagingTokenKey, row.environment_id, row.to_address);
    if (!address && customer && CONSENT_CHANNELS.has(channel)) {
      address = customerAddress(customer, channel as schema.ConsentChannel);
    }
    let normalized: string | null = null;
    let invalidAddress = false;
    if (address) {
      try {
        normalized =
          channel === 'email' || channel === 'sms' ? normalizeAddress(channel, address) : address;
      } catch {
        invalidAddress = true;
      }
    }
    if (normalized) {
      row = await updateMessage(row.id, {
        to_address: sealAddress(deps.messagingTokenKey, row.environment_id, normalized),
        to_address_hash: hashOf(deps, row.environment_id, normalized),
        recipient_domain_group: channel === 'email' ? domainGroup(normalized) : null,
      });
    }

    const timezone = profile?.timezone ?? settings.default_timezone_fallback ?? store.timezone;

    // Template (needed to keep a preview of a sandbox-blocked message, BR-F19-130).
    const [template] = row.template_id
      ? await db
          .select()
          .from(schema.messageTemplate)
          .where(eq(schema.messageTemplate.id, row.template_id))
          .limit(1)
      : [];
    const version = template
      ? row.template_version_id
        ? (
            await db
              .select()
              .from(schema.messageTemplateVersion)
              .where(eq(schema.messageTemplateVersion.id, row.template_version_id))
              .limit(1)
          )[0]
        : await publishedVersionOf(template)
      : undefined;

    // Sender and provider routing (§8.12.5), resolved before the checks that need the tracking host.
    const route = await this.route(row);
    const trackingHost =
      route.config?.tracking_domain && route.config.tracking_domain_status === 'verified'
        ? route.config.tracking_domain
        : deps.trackingHost;
    const renderNow = async () => {
      if (!template || !version) return null;
      return renderMessage(deps, {
        row,
        template,
        version,
        store,
        settings,
        customer,
        profile,
        timezone,
        trackingHost,
      });
    };
    const storeBody = async (rendered: RenderedMessage) => {
      await db
        .insert(schema.messageContent)
        .values({
          message_id: row.id,
          environment_id: row.environment_id,
          html: rendered.html,
          text: rendered.text,
          content: rendered.content,
        })
        .onConflictDoUpdate({
          target: schema.messageContent.message_id,
          set: { html: rendered.html, text: rendered.text, content: rendered.content },
        });
      row = await updateMessage(row.id, {
        subject: rendered.subject?.slice(0, 998) ?? null,
        locale: rendered.locale,
        tracked_links: rendered.links,
        sms_segments: rendered.smsSegments,
      });
    };

    // 1. Sandbox (BR-F19-130): the rendered body is kept for the preview.
    if (
      !isProduction &&
      channel !== 'webhook' &&
      (!normalized || !allowlisted(settings, channel, normalized))
    ) {
      try {
        const rendered = await renderNow();
        if (rendered) await storeBody(rendered);
      } catch {
        // A render error of a blocked message changes nothing: it is not sent either way.
      }
      return drop('sandbox_blocked');
    }
    // 2. Marketing pause.
    if (marketing && settings.is_marketing_paused) return drop('marketing_paused');
    // 3. Person.
    if (
      row.customer_id &&
      (!customer || ['deleted', 'erased', 'merged'].includes(customer.status))
    ) {
      return drop('person_deleted');
    }
    const check = await this.#guards.get(row.source_type)?.(row, environment);
    if (check && 'drop' in check) return drop(check.drop, check.detail);
    if (check) return defer(check.defer, check.why);
    // 4. Address.
    if (invalidAddress) return drop('invalid_address');
    if (!normalized) return drop('no_address');
    // 5. Suppression (BR-F19-71: transactional respects scope `all` only).
    if (CONSENT_CHANNELS.has(channel) && row.to_address_hash) {
      const suppression = await activeSuppression(
        deps,
        channel as schema.ConsentChannel,
        row.to_address_hash,
      );
      if (suppression && (suppression.scope === 'all' || marketing)) {
        return drop('suppressed', { suppression_reason: suppression.reason });
      }
    }
    // 6. Consent (BR-F19-72/73; WhatsApp always needs it, BR-F19-90).
    if (marketing || channel === 'whatsapp') {
      const given =
        customer !== null &&
        (await marketingConsentGiven(
          customer.id,
          channel as schema.ConsentChannel,
          channel === 'whatsapp' && !marketing ? null : row.topic_id,
        ));
      if (!given) return drop('no_consent');
    }
    if (marketing) {
      // 7. Sunset.
      const sunset = settings.sunset_policy as { enabled?: boolean };
      if (sunset.enabled && profile?.engagement_status === 'sunset') return drop('sunset');
      // 8. Frequency caps (BR-F19-80).
      if (!row.send_options.bypass_frequency_caps && row.customer_id) {
        const capped = await this.#capCheck(row, now);
        if (capped === 'drop') return drop('frequency_cap');
        if (capped) return defer(capped, 'frequency_cap');
      }
    }
    // 9. Quiet hours (BR-F19-71/81): marketing always, transactional only when asked.
    if (marketing || row.send_options.ignore_quiet_hours === false) {
      const rules = settings.quiet_hours as Record<string, Parameters<typeof quietWindowEnd>[2]>;
      const end = quietWindowEnd(now, timezone, rules[channel]);
      if (end) {
        const until = new Date(end.getTime() + Math.floor(Math.random() * 15 * MINUTE));
        if (until.getTime() - now.getTime() > MAX_DEFER_MS) return drop('quiet_hours_expired');
        return defer(until, 'quiet_hours');
      }
    }
    // 10. Provider and sender (BR-F19-156, AC-F19-52).
    if (!DELIVERABLE.has(channel) || !route.config) return drop('channel_not_configured');
    if (!route.sender) return drop(route.reason ?? 'channel_not_configured');
    // 11. Render (BR-F19-83).
    let rendered: RenderedMessage | null;
    try {
      rendered = await renderNow();
    } catch (error) {
      if (error instanceof TemplateRenderFailure) {
        return drop(
          error.failure.reason === 'aborted_by_template' ? 'aborted_by_template' : 'render_error',
          { message: error.failure.message.slice(0, 500), field: error.failure.field },
        );
      }
      throw error;
    }
    if (!rendered) return drop('render_error', { message: 'template_not_published' });
    if (!this.#take(route.config, now.getTime())) {
      await updateMessage(row.id, { scheduled_for: new Date(now.getTime() + SECOND) });
      return 'retry';
    }
    await storeBody(rendered);
    row = await updateMessage(row.id, {
      status: 'sending',
      // When this attempt started, for `failUnconfirmed`.
      updated_at: now,
      sender_identity_id: route.sender.id,
      channel_config_id: route.config.id,
      attempts: row.attempts + 1,
    });
    const { config } = route;
    const { sender } = route;
    const sending = row;
    const send = () =>
      this.#send(actor, sending, config, sender, rendered, normalized, trackingHost);
    if (!handOver) return send();
    handOver(send);
    return 'sending';
  }

  /** The provider and sender a message would leave through (§8.12.5). */
  route(row: RouteRequest): Promise<MessageRoute> {
    return messageRoute(row);
  }

  /** BR-F19-80: 'drop', a time to defer to, or null when every active cap passes. */
  async #capCheck(row: MessageRow, now: Date): Promise<'drop' | Date | null> {
    const policies = await db
      .select()
      .from(schema.frequencyCapPolicy)
      .where(eq(schema.frequencyCapPolicy.is_active, true));
    let deferTo: Date | null = null;
    for (const policy of policies) {
      if (policy.channel !== 'any' && policy.channel !== row.channel) continue;
      if (policy.applies_to === 'journeys' && row.source_type !== 'journey') continue;
      if (policy.applies_to === 'broadcasts' && row.source_type !== 'broadcast') continue;
      if (row.journey_id && policy.exempt_journey_ids.includes(row.journey_id)) continue;
      const since = new Date(now.getTime() - policy.window_seconds * 1000);
      // Messages already sent count, and queued ones that were queued before this one (so two
      // queued messages never both block each other).
      const [counted] = (
        await db.execute<{ n: string; oldest: string | Date | null }>(sql`
          select count(*) as n, min(coalesce(sent_at, queued_at)) as oldest from message
           where customer_id = ${row.customer_id} and message_class = 'marketing' and id <> ${row.id}
             and is_test = false
             and status in (${sql.join(
               CAP_COUNTED.map((s) => sql`${s}`),
               sql`, `,
             )})
             and (status in ('sending','sent','delivered') or (queued_at, id) < (${row.queued_at}, ${row.id}))
             and coalesce(sent_at, queued_at) > ${since}
             ${policy.channel === 'any' ? sql`` : sql`and channel = ${policy.channel}`}
             ${
               policy.applies_to === 'journeys'
                 ? sql`and source_type = 'journey'`
                 : policy.applies_to === 'broadcasts'
                   ? sql`and source_type = 'broadcast'`
                   : sql``
             }`)
      ).rows;
      if (Number(counted?.n ?? 0) < policy.max_messages) continue;
      if (policy.on_exceed === 'delay' && counted?.oldest) {
        const frees = new Date(new Date(counted.oldest).getTime() + policy.window_seconds * 1000);
        if (frees.getTime() - now.getTime() <= MAX_DEFER_MS) {
          if (!deferTo || frees > deferTo) deferTo = frees;
          continue;
        }
      }
      return 'drop';
    }
    return deferTo;
  }

  async #send(
    actor: EventContext,
    initial: MessageRow,
    config: ConfigRow,
    sender: schema.SenderIdentityRow,
    rendered: RenderedMessage,
    address: string,
    trackingHost: string,
  ): Promise<DispatchOutcome> {
    const deps = this.deps;
    const now = deps.now();
    let row = initial;
    const connection = config.integration_connection_id;
    const result = !connection
      ? ({
          ok: false,
          error: { code: 'UNSUPPORTED', message: 'No connection.', retryable: false },
        } as const)
      : row.channel === 'email'
        ? await deps.providers.invoke(connection, 'send_email', {
            message_id: messageId(row.id),
            from: {
              email: sender.from_email ?? '',
              ...(sender.from_name ? { name: sender.from_name } : {}),
            },
            ...((row.send_options.reply_to ?? sender.reply_to_email)
              ? { reply_to: row.send_options.reply_to ?? sender.reply_to_email }
              : {}),
            to: [{ email: address }],
            ...(row.send_options.bcc?.length
              ? { bcc: row.send_options.bcc.map((email) => ({ email })) }
              : {}),
            subject: rendered.subject ?? '',
            html: rendered.html ?? '',
            text: rendered.text ?? '',
            ...(Object.keys(rendered.headers).length > 0 ? { headers: rendered.headers } : {}),
            tags: [row.message_class, row.source_type],
          })
        : await deps.providers.invoke(connection, 'send_sms', {
            message_id: messageId(row.id),
            from: sender.sms_sender?.startsWith('+')
              ? { number: sender.sms_sender }
              : { sender_id: sender.sms_sender ?? '' },
            to: address,
            body: rendered.text ?? '',
            status_callback_url: `https://${trackingHost}/hooks/messaging/${configId(config.id)}`,
          });
    if (result.ok) {
      const output = (result.output ?? {}) as { provider_message_id?: string; segments?: number };
      row = await updateMessage(row.id, {
        status: 'sent',
        sent_at: now,
        provider_message_id: output.provider_message_id?.slice(0, 256) ?? null,
        ...(typeof output.segments === 'number' && output.segments > 0
          ? { sms_segments: output.segments }
          : {}),
        error_code: null,
        error_message: null,
      });
      await recordEvent(row, 'sent', now);
      await bumpStats(row, now, { sent: 1 });
      await emitMessage(actor, 'message.sent', row, now);
      return 'sent';
    }
    const error = result.error;
    const delay = RETRY_DELAYS_MS[row.attempts - 1];
    if (error.retryable && delay !== undefined && row.attempts < RETRY_DELAYS_MS.length) {
      row = await updateMessage(row.id, {
        status: 'queued',
        scheduled_for: new Date(now.getTime() + Math.max(delay, (error.retry_after_s ?? 0) * 1000)),
        error_code: error.code.slice(0, 64),
        error_message: error.message.slice(0, 2000),
      });
      await recordEvent(row, 'deferred', now, {
        detail: { code: error.code, attempt: row.attempts },
      });
      return 'retry';
    }
    row = await updateMessage(row.id, {
      status: 'failed',
      error_code: error.code.slice(0, 64),
      error_message: error.message.slice(0, 2000),
    });
    await recordEvent(row, 'failed', now, { detail: { code: error.code } });
    await bumpStats(row, now, { failed: 1 });
    await emitMessage(actor, 'message.failed', row, now);
    // BR-F19-89: a permanent recipient error suppresses the address.
    if (
      CONSENT_CHANNELS.has(row.channel) &&
      (error.code === 'RECIPIENT_INVALID' || error.code === 'OPTED_OUT')
    ) {
      await addSuppression(deps, row.environment_id, actor, {
        channel: row.channel as schema.ConsentChannel,
        address,
        reason: error.code === 'OPTED_OUT' ? 'stop_keyword' : 'invalid_address',
        detail: { provider_code: error.provider_code ?? error.code },
        sourceMessageId: row.id,
      });
    }
    return 'failed';
  }
}

/** A minimal operation context of the system, for in-process reads (F05 store settings). */
export function systemOperationContext(environment: DispatchEnvironment): OperationContext {
  return {
    requestId: `req_${randomUUID()}`,
    operation: 'automations.dispatch',
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: environment.organizationId,
      environmentId: environment.id,
      environmentAccess: 'all',
      permissions: new Set<string>(),
    },
    scope: {
      kind: 'environment',
      organizationId: environment.organizationId,
      environmentId: environment.id,
    },
    environment: {
      id: environment.id,
      organizationId: environment.organizationId,
      storeId: '',
      kind: environment.kind,
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: { headers: {} },
  } as unknown as OperationContext;
}

// ---------------------------------------------------------------------------------------------
// Jobs

export const DISPATCH_JOB = 'automations.message_dispatch';
export const CONTENT_PURGE_JOB = 'automations.message_content_purge';

/** Every environment with due messages, dispatched in its own scope. */
export async function dispatchTick(dispatcher: MessageDispatcher, now: Date): Promise<number> {
  const environments = await runCrossEnv('message_dispatch', async () => {
    const found = await db.execute<{ id: string; organization_id: string; type: string }>(sql`
      select distinct e.id, e.organization_id, e.type from message m
        join environment e on e.id = m.environment_id
       where (m.status in ('queued','scheduled')
              and coalesce(m.scheduled_for, m.queued_at) <= ${now})
          or (m.status = 'sending'
              and m.updated_at <= ${new Date(now.getTime() - UNCONFIRMED_AFTER_MS)})
       limit 500`);
    return found.rows;
  });
  let handled = 0;
  for (const environment of environments) {
    const scope = {
      kind: 'environment' as const,
      organizationId: environment.organization_id,
      environmentId: environment.id,
    };
    const target = {
      id: environment.id,
      organizationId: environment.organization_id,
      kind: environment.type as EnvironmentKind,
    };
    handled += await runInScope(scope, () => dispatcher.failUnconfirmed());
    const due = await runInScope(scope, () => dispatcher.due());
    for (const id of due) {
      let send: (() => Promise<DispatchOutcome>) | undefined;
      const outcome = await runInScope(scope, () =>
        dispatcher.dispatchOne(target, id, systemActor(), (next) => {
          send = next;
        }),
      );
      const provider = send;
      if (provider) await runInScope(scope, provider);
      if (outcome !== 'skipped') handled += 1;
    }
  }
  return handled;
}

/** §5.1 `message_body_retention_days`: rendered bodies past the retention are deleted. */
export async function contentPurgeTick(now: Date): Promise<number> {
  const environments = await runCrossEnv('message_content_purge', async () => {
    const found = await db.execute<{ id: string; organization_id: string }>(sql`
      select distinct e.id, e.organization_id from message_content c
        join environment e on e.id = c.environment_id
       where c.created_at < ${now}::timestamptz - interval '7 days'
       limit 1000`);
    return found.rows;
  });
  let deleted = 0;
  for (const environment of environments) {
    deleted += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.id,
      },
      async () => {
        const settings = await ensureSettings(environment.id);
        const cutoff = new Date(now.getTime() - settings.message_body_retention_days * 24 * HOUR);
        const removed = await db
          .delete(schema.messageContent)
          .where(sql`${schema.messageContent.created_at} < ${cutoff}`)
          .returning({ id: schema.messageContent.message_id });
        return removed.length;
      },
    );
  }
  return deleted;
}
