import {
  automationError,
  decodePublicId,
  encodePublicId,
  newRequestId,
  type Consent,
  type Preferences,
  type SubscriptionTopic,
  type Suppression,
} from '@commerce/contracts';
import {
  and,
  asc,
  db,
  eq,
  inArray,
  isNull,
  runCrossEnv,
  runInScope,
  schema,
  sql,
  type SQL,
} from '@commerce/db';
import { emit, invalid, notFound, type EventContext } from '../attributes/support.js';
import { normalizeEmail, normalizePhone } from '../customers/rules.js';
import {
  addressHash,
  CONFIRM_TOKEN_TTL_S,
  maskAddress,
  signConsentToken,
} from './consent-tokens.js';
import type { AutomationDependencies, CustomerSummary } from './ports.js';
import { ensureSettings } from './store.js';

// F19 §5.23–5.26, §7.7, §8.11: subscription topics, consent records and their history, double
// opt-in, unsubscribe, the preference center and suppression (slice F19.8). Every function runs
// inside the caller's environment scope.

type TopicRow = schema.SubscriptionTopicRow;
type ConsentRow = schema.MessagingConsentRow;
type SuppressionRow = schema.SuppressionEntryRow;
type Channel = schema.ConsentChannel;
type Status = schema.ConsentStatus;
type Source = schema.ConsentSource;

export type ConsentDependencies = Pick<
  AutomationDependencies,
  'now' | 'messagingTokenKey' | 'consentNotifications' | 'trackingHost'
>;

/** Who causes a consent change, with the proof of the request (§5.25). */
export type ConsentActor = EventContext & {
  ip?: string | null;
  userAgent?: string | null;
};

export const topicId = (id: string) => encodePublicId('stp', id);

const DAY_MS = 24 * 3600 * 1000;
/** BR-F19-74: an unconfirmed double opt-in goes back to `not_set` after 7 days. */
export const DOUBLE_OPT_IN_TTL_MS = 7 * DAY_MS;
/** §8.11.1: one confirmation message per address and 24 h. */
const CONFIRMATION_INTERVAL_MS = DAY_MS;
export const CONSENT_EXPIRY_JOB = 'automations.consent_expiry';

/** BR-F19-73: channels where marketing needs an explicit subscription (no opted-in topics). */
const EXPLICIT_CHANNELS = new Set<Channel>(['sms', 'whatsapp', 'viber']);

// ---------------------------------------------------------------------------------------------
// Addresses

/** The normalised address of a channel: lower-case email or E.164 phone; INVALID otherwise. */
export function normalizeAddress(channel: Channel, raw: string, field = 'address'): string {
  try {
    return channel === 'email'
      ? normalizeEmail(raw, field).toLowerCase()
      : normalizePhone(raw, field);
  } catch {
    throw invalid(field, channel === 'email' ? 'email' : 'phone');
  }
}

/** The customer's address on a channel; null when it has none (push needs no address). */
export function customerAddress(customer: CustomerSummary, channel: Channel): string | null {
  const raw = channel === 'email' ? customer.email : channel === 'push' ? null : customer.phone;
  if (!raw) return null;
  try {
    return channel === 'email' ? normalizeEmail(raw).toLowerCase() : normalizePhone(raw);
  } catch {
    return null;
  }
}

export function hashOf(deps: ConsentDependencies, environmentId: string, normalized: string) {
  return addressHash(deps.messagingTokenKey, environmentId, normalized);
}

// ---------------------------------------------------------------------------------------------
// §5.23 topics

/** The system topics (§5.23), created on first use of the environment's topics. */
const SYSTEM_TOPICS: {
  key: string;
  name: string;
  description: string;
  default_status: 'opted_in' | 'opted_out';
}[] = [
  {
    key: 'newsletter',
    name: 'Newsletter',
    description: 'News and stories from the store.',
    default_status: 'opted_in',
  },
  {
    key: 'promotions',
    name: 'Promotions',
    description: 'Sales, discounts and special offers.',
    default_status: 'opted_in',
  },
  {
    key: 'product_updates',
    name: 'Product updates',
    description: 'New products and collections.',
    default_status: 'opted_out',
  },
  {
    key: 'back_in_stock',
    name: 'Back in stock',
    description: 'When a product you asked about is available again.',
    default_status: 'opted_out',
  },
  {
    key: 'loyalty',
    name: 'Loyalty',
    description: 'Points, tiers and member rewards.',
    default_status: 'opted_out',
  },
  {
    key: 'reviews_feedback',
    name: 'Reviews and feedback',
    description: 'Requests to review what you bought.',
    default_status: 'opted_out',
  },
];

export async function ensureTopics(environmentId: string): Promise<void> {
  const [seeded] = await db
    .select({ id: schema.subscriptionTopic.id })
    .from(schema.subscriptionTopic)
    .where(eq(schema.subscriptionTopic.is_system, true))
    .limit(1);
  if (seeded) return;
  await db
    .insert(schema.subscriptionTopic)
    .values(
      SYSTEM_TOPICS.map((topic, index) => ({
        environment_id: environmentId,
        ...topic,
        sort: index,
        is_system: true,
        created_by_type: 'system' as const,
      })),
    )
    .onConflictDoNothing();
}

/** `stp_…` or `key:<key>`. */
export async function findTopic(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<TopicRow> {
  await ensureTopics(environmentId);
  let where: SQL | undefined;
  if (ref.startsWith('key:')) where = eq(schema.subscriptionTopic.key, ref.slice(4));
  else {
    const id = decodePublicId('stp', ref);
    if (id === undefined) throw notFound(options.field ?? 'id');
    where = eq(schema.subscriptionTopic.id, id);
  }
  const query = db.select().from(schema.subscriptionTopic).where(where).limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'id');
  return row;
}

export async function presentTopics(rows: TopicRow[]): Promise<SubscriptionTopic[]> {
  const translations = rows.length
    ? await db
        .select()
        .from(schema.subscriptionTopicTranslation)
        .where(
          inArray(
            schema.subscriptionTopicTranslation.subscription_topic_id,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(schema.subscriptionTopicTranslation.locale))
    : [];
  return rows.map((row) => ({
    id: topicId(row.id),
    key: row.key,
    name: row.name,
    description: row.description,
    channels: row.channels,
    default_status: row.default_status,
    is_public: row.is_public,
    requires_double_opt_in: row.requires_double_opt_in,
    sort: row.sort,
    status: row.status,
    is_system: row.is_system,
    translations: translations
      .filter((t) => t.subscription_topic_id === row.id)
      .map((t) => ({ locale: t.locale, name: t.name, description: t.description })),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }));
}

/** The topic texts in a locale: its translation, else the base language prefix, else the source. */
async function localizedTopics(rows: TopicRow[], locale: string | null) {
  if (!locale || rows.length === 0)
    return new Map<string, { name: string; description: string | null }>();
  const language = locale.split('-')[0] ?? locale;
  const found = await db
    .select()
    .from(schema.subscriptionTopicTranslation)
    .where(
      and(
        inArray(
          schema.subscriptionTopicTranslation.subscription_topic_id,
          rows.map((row) => row.id),
        ),
        inArray(schema.subscriptionTopicTranslation.locale, [locale, language]),
        eq(schema.subscriptionTopicTranslation.status, 'published'),
      ),
    );
  const out = new Map<string, { name: string; description: string | null }>();
  for (const row of rows) {
    const exact = found.find((t) => t.subscription_topic_id === row.id && t.locale === locale);
    const base = found.find((t) => t.subscription_topic_id === row.id && t.locale === language);
    const pick = exact ?? base;
    if (pick)
      out.set(row.id, {
        name: pick.name ?? row.name,
        description: pick.description ?? row.description,
      });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// §5.24 consent records

export function presentConsent(row: ConsentRow, topics: Map<string, TopicRow>): Consent {
  const topic = row.topic_id ? topics.get(row.topic_id) : undefined;
  const iso = (value: Date | null) => (value ? value.toISOString() : null);
  return {
    channel: row.channel,
    topic_id: row.topic_id ? topicId(row.topic_id) : null,
    topic_key: topic?.key ?? null,
    status: row.status,
    source: row.source,
    source_detail: row.source_detail,
    consented_at: iso(row.consented_at),
    revoked_at: iso(row.revoked_at),
    double_opt_in_sent_at: iso(row.double_opt_in_sent_at),
    double_opt_in_confirmed_at: iso(row.double_opt_in_confirmed_at),
    double_opt_in_expires_at: iso(row.double_opt_in_expires_at),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function topicsById(ids: readonly (string | null)[]): Promise<Map<string, TopicRow>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.subscriptionTopic)
    .where(inArray(schema.subscriptionTopic.id, wanted));
  return new Map(rows.map((row) => [row.id, row]));
}

function targetWhere(customerId: string, channel: Channel, topic: string | null) {
  return and(
    eq(schema.messagingConsent.customer_id, customerId),
    eq(schema.messagingConsent.channel, channel),
    topic === null
      ? isNull(schema.messagingConsent.topic_id)
      : eq(schema.messagingConsent.topic_id, topic),
  );
}

async function lockTarget(customerId: string, channel: Channel, topic: string | null) {
  const [row] = await db
    .select()
    .from(schema.messagingConsent)
    .where(targetWhere(customerId, channel, topic))
    .limit(1)
    .for('update');
  return row;
}

export type ConsentChange = {
  status: Status;
  source: Source;
  sourceDetail?: string | null;
  consentText?: string | null;
  addressHash?: string | null;
  channelId?: string | null;
  messageId?: string | null;
  /** Double opt-in: when the confirmation goes stale (pending only). */
  doubleOptInExpiresAt?: Date | null;
  /** Records the change even when the status stays the same (admin re-confirmation). */
  force?: boolean;
};

/**
 * Moves one consent target (channel level when `topic` is null) to a new status: the row, the
 * §5.25 history entry and `messaging.consent.changed`. A change to the current status does
 * nothing (idempotent) unless `force`. Answers the row and the old status.
 */
export async function setConsent(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  customerId: string,
  channel: Channel,
  topic: TopicRow | null,
  change: ConsentChange,
): Promise<{ row: ConsentRow; old: Status; changed: boolean }> {
  const now = deps.now();
  const topicKey = topic?.id ?? null;
  let row = await lockTarget(customerId, channel, topicKey);
  if (!row) {
    await db
      .insert(schema.messagingConsent)
      .values({
        environment_id: environmentId,
        customer_id: customerId,
        channel,
        topic_id: topicKey,
        status: 'not_set',
        source: change.source,
        created_by_type: actor.principal.actor
          .type as schema.MessagingConsentRow['created_by_type'],
        created_by_id: actor.principal.actor.id,
      })
      .onConflictDoNothing();
    row = await lockTarget(customerId, channel, topicKey);
    if (!row) throw notFound('customer_id');
  }
  const old = row.status;
  if (old === change.status && !change.force) return { row, old, changed: false };

  const status = change.status;
  const [updated] = await db
    .update(schema.messagingConsent)
    .set({
      status,
      source: change.source,
      source_detail: change.sourceDetail ?? null,
      ...(change.consentText === undefined ? {} : { consent_text: change.consentText }),
      ...(change.addressHash === undefined ? {} : { address_hash: change.addressHash }),
      ...(change.channelId === undefined ? {} : { channel_id: change.channelId }),
      ...(actor.ip === undefined ? {} : { ip_address: actor.ip }),
      ...(actor.userAgent === undefined
        ? {}
        : { user_agent: actor.userAgent?.slice(0, 512) ?? null }),
      consented_at: status === 'subscribed' ? now : row.consented_at,
      revoked_at: status === 'unsubscribed' ? now : status === 'subscribed' ? null : row.revoked_at,
      double_opt_in_expires_at:
        status === 'pending_confirmation' ? (change.doubleOptInExpiresAt ?? null) : null,
      double_opt_in_confirmed_at:
        change.source === 'double_opt_in' && status === 'subscribed'
          ? now
          : status === 'subscribed'
            ? row.double_opt_in_confirmed_at
            : status === 'pending_confirmation'
              ? null
              : row.double_opt_in_confirmed_at,
      version: sql`${schema.messagingConsent.version} + 1`,
      updated_by_type: actor.principal.actor.type as schema.MessagingConsentRow['updated_by_type'],
      updated_by_id: actor.principal.actor.id,
    })
    .where(eq(schema.messagingConsent.id, row.id))
    .returning();
  const next = updated as ConsentRow;
  await db.insert(schema.messagingConsentEvent).values({
    environment_id: environmentId,
    customer_id: customerId,
    channel,
    topic_id: topicKey,
    old_status: old,
    new_status: status,
    source: change.source,
    source_detail: change.sourceDetail ?? null,
    address_hash: next.address_hash,
    consent_text: change.consentText ?? null,
    ip_address: actor.ip ?? null,
    user_agent: actor.userAgent?.slice(0, 512) ?? null,
    actor_type: actor.principal.actor.type as schema.MessagingConsentRow['created_by_type'] &
      string,
    actor_id: actor.principal.actor.id,
    message_id: change.messageId ?? null,
    occurred_at: now,
  });
  await emit(actor, 'messaging.consent.changed', customerId, {
    customer_id: encodePublicId('cus', customerId),
    channel,
    topic_id: topic ? topicId(topic.id) : null,
    topic_key: topic?.key ?? null,
    old_status: old,
    new_status: status,
    source: change.source,
    double_opt_in_confirmed_at: next.double_opt_in_confirmed_at?.toISOString() ?? null,
  });
  return { row: next, old, changed: true };
}

/**
 * BR-F19-75: consent is bound to the address. After F14 changed the email or phone, a
 * `subscribed` or pending consent given for another address goes back to `not_set`; consent
 * captured again for the new address has its hash and stays. An `unsubscribed` choice stays:
 * resetting it could only make the store send more.
 */
export async function resetChangedAddresses(
  deps: ConsentDependencies & Pick<AutomationDependencies, 'customers'>,
  environmentId: string,
  actor: ConsentActor,
  customerId: string,
): Promise<number> {
  const customer = await deps.customers.byId(environmentId, customerId);
  if (!customer) return 0;
  const rows = await db
    .select()
    .from(schema.messagingConsent)
    .where(
      and(
        eq(schema.messagingConsent.customer_id, customerId),
        inArray(schema.messagingConsent.status, ['subscribed', 'pending_confirmation']),
      ),
    );
  const stale = rows.filter((row) => {
    if (row.address_hash === null || row.channel === 'push') return false;
    const address = customerAddress(customer, row.channel);
    return address === null || hashOf(deps, environmentId, address) !== row.address_hash;
  });
  if (stale.length === 0) return 0;
  const topics = await topicsById(stale.map((row) => row.topic_id));
  for (const row of stale) {
    const topic = row.topic_id === null ? null : (topics.get(row.topic_id) ?? null);
    await setConsent(deps, environmentId, actor, customerId, row.channel, topic, {
      status: 'not_set',
      source: 'address_changed',
    });
  }
  return stale.length;
}

// ---------------------------------------------------------------------------------------------
// §8.11.1 capture and double opt-in

export type CaptureInput = {
  customer: CustomerSummary;
  channel: Channel;
  /** Null or empty: channel-level consent only. */
  topicKeys: readonly string[] | null;
  source: Source;
  consentText: string | null;
  sourceDetail?: string | null;
  channelId?: string | null;
  /** ISO country of the address, for the `countries` double opt-in rule. */
  country?: string | null;
};

/** BR-F19-74: the double opt-in rule of the channel applies to the country. */
function doubleOptInApplies(
  rules: Record<string, { mode: string; countries?: string[] } | undefined>,
  channel: Channel,
  country: string | null | undefined,
): boolean {
  const rule = rules[channel];
  if (!rule) return false;
  if (rule.mode === 'always') return true;
  if (rule.mode === 'countries') return country ? (rule.countries ?? []).includes(country) : false;
  return false;
}

async function activeTopicsByKey(keys: readonly string[], channel: Channel, field: string) {
  if (keys.length === 0) return [];
  const rows = await db
    .select()
    .from(schema.subscriptionTopic)
    .where(inArray(schema.subscriptionTopic.key, [...new Set(keys)]));
  return [...new Set(keys)].map((key, index) => {
    const row = rows.find((topic) => topic.key === key);
    if (!row || row.status !== 'active') throw notFound(`${field}.${String(index)}`);
    if (!row.channels.includes(channel))
      throw invalid(`${field}.${String(index)}`, 'channel_not_allowed');
    return row;
  });
}

/**
 * §8.11.1 `consent.capture`: opts the customer in on the channel (channel-level row plus each
 * topic). With double opt-in the rows are `pending_confirmation` and one confirmation goes out per
 * address and 24 h. Answers `pending_confirmation` when anything waits for confirmation.
 */
export async function captureConsent(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  input: CaptureInput,
): Promise<'subscribed' | 'pending_confirmation'> {
  const address = customerAddress(input.customer, input.channel);
  if (address === null && input.channel !== 'push') {
    throw automationError('CONSENT_ADDRESS_MISSING', input.channel === 'email' ? 'email' : 'phone');
  }
  await ensureTopics(environmentId);
  const settings = await ensureSettings(environmentId);
  const topics = await activeTopicsByKey(input.topicKeys ?? [], input.channel, 'topic_keys');
  const doi =
    input.channel !== 'push' &&
    (topics.some((topic) => topic.requires_double_opt_in) ||
      doubleOptInApplies(
        settings.double_opt_in as Record<string, { mode: string; countries?: string[] }>,
        input.channel,
        input.country,
      ));
  const hash = address ? hashOf(deps, environmentId, address) : null;
  const now = deps.now();
  const pending: (TopicRow | null)[] = [];
  for (const topic of [null, ...topics]) {
    const current = await lockTarget(input.customer.id, input.channel, topic?.id ?? null);
    const old = current?.status ?? 'not_set';
    if (old === 'subscribed') continue;
    if (doi && old === 'pending_confirmation') {
      pending.push(topic);
      continue;
    }
    await setConsent(deps, environmentId, actor, input.customer.id, input.channel, topic, {
      status: doi ? 'pending_confirmation' : 'subscribed',
      source: input.source,
      sourceDetail: input.sourceDetail ?? null,
      consentText: input.consentText,
      addressHash: hash,
      channelId: input.channelId ?? null,
      doubleOptInExpiresAt: doi ? new Date(now.getTime() + DOUBLE_OPT_IN_TTL_MS) : null,
    });
    if (doi) pending.push(topic);
  }
  if (!doi || pending.length === 0) return 'subscribed';
  await sendConfirmation(deps, environmentId, input.customer, input.channel, address, pending);
  return 'pending_confirmation';
}

async function sendConfirmation(
  deps: ConsentDependencies,
  environmentId: string,
  customer: CustomerSummary,
  channel: Channel,
  address: string | null,
  pending: (TopicRow | null)[],
): Promise<void> {
  if (!address) return;
  const now = deps.now();
  const rows = await db
    .select()
    .from(schema.messagingConsent)
    .where(
      and(
        eq(schema.messagingConsent.customer_id, customer.id),
        eq(schema.messagingConsent.channel, channel),
        eq(schema.messagingConsent.status, 'pending_confirmation'),
      ),
    );
  const lastSent = Math.max(0, ...rows.map((row) => row.double_opt_in_sent_at?.getTime() ?? 0));
  if (lastSent > 0 && now.getTime() - lastSent < CONFIRMATION_INTERVAL_MS) return;
  const topicIds = pending.flatMap((topic) => (topic ? [topic.id] : []));
  const token = signConsentToken(deps.messagingTokenKey, {
    k: 'c',
    e: environmentId,
    c: customer.id,
    ch: channel,
    ...(topicIds.length ? { ts: topicIds } : {}),
    x: Math.floor(now.getTime() / 1000) + CONFIRM_TOKEN_TTL_S,
  });
  await db
    .update(schema.messagingConsent)
    .set({ double_opt_in_sent_at: now })
    .where(
      inArray(
        schema.messagingConsent.id,
        rows.map((row) => row.id),
      ),
    );
  await deps.consentNotifications.sendConfirmation({
    environmentId,
    customerId: customer.id,
    channel,
    address,
    topicKeys: pending.flatMap((topic) => (topic ? [topic.key] : [])),
    token,
    confirmUrl: `https://${deps.trackingHost}/confirm/${token}`,
    locale: customer.locale,
  });
}

/**
 * §8.11.1 confirmation link: the pending targets the token names become `subscribed` (source
 * `double_opt_in`, the click's IP and user agent as proof). Answers the channel-level status.
 */
export async function confirmConsent(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  payload: { c: string; ch: string; ts?: string[] },
): Promise<Status> {
  const channel = payload.ch as Channel;
  const topics = await topicsById(payload.ts ?? []);
  for (const topic of [null, ...topics.values()]) {
    const current = await lockTarget(payload.c, channel, topic?.id ?? null);
    if (current?.status !== 'pending_confirmation') continue;
    await setConsent(deps, environmentId, actor, payload.c, channel, topic, {
      status: 'subscribed',
      source: 'double_opt_in',
      consentText: current.consent_text,
    });
  }
  const [channelLevel] = await db
    .select({ status: schema.messagingConsent.status })
    .from(schema.messagingConsent)
    .where(targetWhere(payload.c, channel, null))
    .limit(1);
  return channelLevel?.status ?? 'not_set';
}

/** BR-F19-74: pending confirmations older than 7 days go back to `not_set`. */
export async function expirePendingConsents(
  deps: ConsentDependencies,
  environmentId: string,
): Promise<number> {
  const actor: ConsentActor = {
    requestId: newRequestId(),
    principal: { actor: { type: 'system', id: null } },
  };
  const due = await db
    .select()
    .from(schema.messagingConsent)
    .where(
      and(
        eq(schema.messagingConsent.status, 'pending_confirmation'),
        sql`${schema.messagingConsent.double_opt_in_expires_at} <= ${deps.now()}`,
      ),
    )
    .limit(1000);
  const topics = await topicsById(due.map((row) => row.topic_id));
  for (const row of due) {
    await setConsent(
      deps,
      environmentId,
      actor,
      row.customer_id,
      row.channel,
      row.topic_id ? (topics.get(row.topic_id) ?? null) : null,
      { status: 'not_set', source: 'double_opt_in_expired' },
    );
  }
  return due.length;
}

export async function consentExpiryTick(deps: ConsentDependencies): Promise<number> {
  const now = deps.now();
  const environments = await runCrossEnv('consent_double_opt_in_expiry', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct c.environment_id, e.organization_id
        from messaging_consent c join environment e on e.id = c.environment_id
       where c.status = 'pending_confirmation' and c.double_opt_in_expires_at <= ${now}
       limit 500`);
    return found.rows;
  });
  let expired = 0;
  for (const item of environments) {
    expired += await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      () => expirePendingConsents(deps, item.environment_id),
    );
  }
  return expired;
}

// ---------------------------------------------------------------------------------------------
// §8.11.2 unsubscribe

export async function unsubscribe(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  payload: { c: string; ch: string; t?: string; m?: string },
  options: { scope?: 'topic' | 'all'; source: Source },
): Promise<{ channel: Channel; topic_key: string | null }[]> {
  const channel = payload.ch as Channel;
  const settings = await ensureSettings(environmentId);
  const topic = payload.t ? ((await topicsById([payload.t])).get(payload.t) ?? null) : null;
  const all =
    options.scope === 'all' ||
    topic === null ||
    (options.scope !== 'topic' && settings.one_click_unsubscribe_scope === 'all_marketing');
  const target = all ? null : topic;
  await setConsent(deps, environmentId, actor, payload.c, channel, target, {
    status: 'unsubscribed',
    source: options.source,
    messageId: payload.m ?? null,
  });
  return [{ channel, topic_key: target?.key ?? null }];
}

// ---------------------------------------------------------------------------------------------
// BR-F19-72 / BR-F19-73: may marketing go out (consent part of the §8.13 eligibility, for F19.11)

export async function marketingConsentGiven(
  customerId: string,
  channel: Channel,
  topic: string | null,
): Promise<boolean> {
  const rows = await db
    .select()
    .from(schema.messagingConsent)
    .where(
      and(
        eq(schema.messagingConsent.customer_id, customerId),
        eq(schema.messagingConsent.channel, channel),
      ),
    );
  const [row] =
    topic === null
      ? []
      : await db
          .select({ default_status: schema.subscriptionTopic.default_status })
          .from(schema.subscriptionTopic)
          .where(eq(schema.subscriptionTopic.id, topic))
          .limit(1);
  return consentAllows(rows, channel, topic, row?.default_status);
}

/** BR-F19-72/73 over the consent rows of one customer on one channel. */
export function consentAllows(
  rows: readonly { topic_id: string | null; status: string }[],
  channel: Channel,
  topic: string | null,
  topicDefault: string | undefined,
): boolean {
  const channelLevel = rows.find((row) => row.topic_id === null)?.status ?? 'not_set';
  if (channelLevel === 'unsubscribed') return false;
  if (topic === null) return channelLevel === 'subscribed';
  const own = rows.find((row) => row.topic_id === topic)?.status ?? 'not_set';
  if (own === 'subscribed') return true;
  if (own === 'unsubscribed' || EXPLICIT_CHANNELS.has(channel)) return false;
  return topicDefault === 'opted_in' && channelLevel === 'subscribed';
}

// ---------------------------------------------------------------------------------------------
// §8.11.3 preference center

function effectiveTopicStatus(
  own: Status | undefined,
  topic: TopicRow,
  channel: Channel,
  channelLevel: Status,
): Status {
  if (channelLevel === 'unsubscribed') return own === 'pending_confirmation' ? own : 'unsubscribed';
  if (own && own !== 'not_set') return own;
  if (!EXPLICIT_CHANNELS.has(channel) && topic.default_status === 'opted_in')
    return channelLevel === 'subscribed' ? 'subscribed' : 'not_set';
  return 'not_set';
}

export async function preferencesOf(
  deps: ConsentDependencies,
  environmentId: string,
  customer: CustomerSummary,
): Promise<Preferences> {
  await ensureTopics(environmentId);
  const topics = await db
    .select()
    .from(schema.subscriptionTopic)
    .where(
      and(
        eq(schema.subscriptionTopic.status, 'active'),
        eq(schema.subscriptionTopic.is_public, true),
      ),
    )
    .orderBy(asc(schema.subscriptionTopic.sort), asc(schema.subscriptionTopic.key));
  const texts = await localizedTopics(topics, customer.locale);
  const rows = await db
    .select()
    .from(schema.messagingConsent)
    .where(eq(schema.messagingConsent.customer_id, customer.id));
  const channels: Preferences['channels'] = {};
  for (const channel of schema.CONSENT_CHANNELS) {
    const address = customerAddress(customer, channel);
    if (!address) continue;
    const mine = rows.filter((row) => row.channel === channel);
    const channelLevel = mine.find((row) => row.topic_id === null)?.status ?? 'not_set';
    const visible = topics.filter((topic) => topic.channels.includes(channel));
    channels[channel] = {
      address_masked: maskAddress(channel, address),
      global_status: channelLevel,
      topics: visible.map((topic) => ({
        key: topic.key,
        name: texts.get(topic.id)?.name ?? topic.name,
        description: texts.get(topic.id)?.description ?? topic.description,
        status: effectiveTopicStatus(
          mine.find((row) => row.topic_id === topic.id)?.status,
          topic,
          channel,
          channelLevel,
        ),
      })),
    };
  }
  return { channels };
}

export async function updatePreferences(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  customer: CustomerSummary,
  changes: readonly {
    channel: Channel;
    topic_key?: string | null | undefined;
    status: 'subscribed' | 'unsubscribed';
  }[],
): Promise<void> {
  await ensureTopics(environmentId);
  for (const [index, change] of changes.entries()) {
    const key = change.topic_key ?? null;
    if (change.status === 'subscribed') {
      await captureConsent(deps, environmentId, actor, {
        customer,
        channel: change.channel,
        topicKeys: key ? [key] : null,
        source: 'preference_center',
        consentText: null,
      });
      continue;
    }
    const [topic] = key
      ? await activeTopicsByKey([key], change.channel, `changes.${String(index)}.topic_key`)
      : [null];
    await setConsent(deps, environmentId, actor, customer.id, change.channel, topic ?? null, {
      status: 'unsubscribed',
      source: 'preference_center',
    });
  }
}

// ---------------------------------------------------------------------------------------------
// §5.26 suppression

/** §5.26: the scope a reason implies (manual defaults to marketing). */
export function scopeOf(reason: schema.SuppressionReason): schema.SuppressionScope {
  return [
    'hard_bounce',
    'invalid_address',
    'spam_trap',
    'provider_global',
    'channel_blocked',
  ].includes(reason)
    ? 'all'
    : 'marketing';
}

export function presentSuppression(row: SuppressionRow): Suppression {
  return {
    channel: row.channel,
    address_hash: row.address_hash,
    address_masked: row.address_masked,
    reason: row.reason,
    scope: row.scope,
    detail: row.detail,
    expires_at: row.expires_at?.toISOString() ?? null,
    is_active: row.is_active,
    removed_at: row.removed_at?.toISOString() ?? null,
    removal_reason: row.removal_reason,
    created_at: row.created_at.toISOString(),
  };
}

/** The active, unexpired suppression of an address, or undefined (§8.13 eligibility). */
export async function activeSuppression(
  deps: ConsentDependencies,
  channel: Channel,
  hash: string,
): Promise<SuppressionRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.suppressionEntry)
    .where(
      and(
        eq(schema.suppressionEntry.channel, channel),
        eq(schema.suppressionEntry.address_hash, hash),
        eq(schema.suppressionEntry.is_active, true),
      ),
    )
    .limit(1);
  if (row?.expires_at && row.expires_at.getTime() <= deps.now().getTime()) return undefined;
  return row;
}

export async function addSuppression(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  input: {
    channel: Channel;
    address: string;
    reason: schema.SuppressionReason;
    scope?: schema.SuppressionScope;
    detail?: Record<string, unknown>;
    expiresAt?: Date | null;
    sourceMessageId?: string | null;
  },
): Promise<{ row: SuppressionRow; created: boolean }> {
  const hash = hashOf(deps, environmentId, input.address);
  const existing = await activeSuppression(deps, input.channel, hash);
  if (existing) return { row: existing, created: false };
  // An expired entry still holds the unique slot: close it first.
  await db
    .update(schema.suppressionEntry)
    .set({ is_active: false, removed_at: deps.now(), removal_reason: 'expired' })
    .where(
      and(
        eq(schema.suppressionEntry.channel, input.channel),
        eq(schema.suppressionEntry.address_hash, hash),
        eq(schema.suppressionEntry.is_active, true),
      ),
    );
  const [row] = await db
    .insert(schema.suppressionEntry)
    .values({
      environment_id: environmentId,
      channel: input.channel,
      address_hash: hash,
      address_masked: maskAddress(input.channel, input.address),
      reason: input.reason,
      scope: input.scope ?? scopeOf(input.reason),
      detail: input.detail ?? {},
      expires_at: input.expiresAt ?? null,
      source_message_id: input.sourceMessageId ?? null,
      created_by_type: actor.principal.actor.type as SuppressionRow['created_by_type'],
      created_by_id: actor.principal.actor.id,
    })
    .returning();
  const created = row as SuppressionRow;
  await emit(actor, 'messaging.suppression.created', created.id, {
    channel: created.channel,
    address_masked: created.address_masked,
    reason: created.reason,
    scope: created.scope,
  });
  return { row: created, created: true };
}

export async function removeSuppression(
  deps: ConsentDependencies,
  actor: ConsentActor,
  input: { channel: Channel; hash: string; reason: string; onlyReason?: schema.SuppressionReason },
): Promise<SuppressionRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.suppressionEntry)
    .where(
      and(
        eq(schema.suppressionEntry.channel, input.channel),
        eq(schema.suppressionEntry.address_hash, input.hash),
        eq(schema.suppressionEntry.is_active, true),
      ),
    )
    .limit(1)
    .for('update');
  if (!row || (input.onlyReason && row.reason !== input.onlyReason)) return undefined;
  const [updated] = await db
    .update(schema.suppressionEntry)
    .set({
      is_active: false,
      removed_at: deps.now(),
      removed_by_type: actor.principal.actor.type as SuppressionRow['removed_by_type'],
      removed_by_id: actor.principal.actor.id,
      removal_reason: input.reason,
      version: sql`${schema.suppressionEntry.version} + 1`,
    })
    .where(eq(schema.suppressionEntry.id, row.id))
    .returning();
  const removed = updated as SuppressionRow;
  await emit(actor, 'messaging.suppression.removed', removed.id, {
    channel: removed.channel,
    address_masked: removed.address_masked,
    reason: removed.reason,
    scope: removed.scope,
  });
  return removed;
}

// ---------------------------------------------------------------------------------------------
// BR-F19-79 SMS keywords

const STOP_KEYWORDS = new Set([
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'NIE',
  'STOPP',
]);
const START_KEYWORDS = new Set(['START', 'UNSTOP']);

/**
 * An inbound SMS (provider webhook, F19.11): STOP keywords unsubscribe the sender's SMS marketing
 * and suppress the number for marketing; START/UNSTOP lift the suppression and subscribe again.
 * Anything else is not a keyword (null).
 */
export async function handleSmsKeyword(
  deps: ConsentDependencies,
  environmentId: string,
  actor: ConsentActor,
  customers: { byPhone(environmentId: string, phone: string): Promise<CustomerSummary | null> },
  input: { from: string; body: string },
): Promise<'stop' | 'start' | null> {
  const keyword = input.body.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
  const action = STOP_KEYWORDS.has(keyword) ? 'stop' : START_KEYWORDS.has(keyword) ? 'start' : null;
  if (!action) return null;
  const phone = normalizeAddress('sms', input.from, 'from');
  const customer = await customers.byPhone(environmentId, phone);
  if (action === 'stop') {
    await addSuppression(deps, environmentId, actor, {
      channel: 'sms',
      address: phone,
      reason: 'stop_keyword',
      detail: { keyword },
    });
    if (customer) {
      await setConsent(deps, environmentId, actor, customer.id, 'sms', null, {
        status: 'unsubscribed',
        source: 'sms_keyword',
        sourceDetail: keyword,
        addressHash: hashOf(deps, environmentId, phone),
      });
    }
    return action;
  }
  await removeSuppression(deps, actor, {
    channel: 'sms',
    hash: hashOf(deps, environmentId, phone),
    reason: keyword,
    onlyReason: 'stop_keyword',
  });
  if (customer) {
    await setConsent(deps, environmentId, actor, customer.id, 'sms', null, {
      status: 'subscribed',
      source: 'sms_keyword',
      sourceDetail: keyword,
      addressHash: hashOf(deps, environmentId, phone),
    });
  }
  return action;
}
