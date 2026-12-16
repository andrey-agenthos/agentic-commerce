// F19 consent, subscription topics and suppression (slice F19.8): §5.23–5.26, §7.7, §8.11,
// §9.8 (admin), §9.10 (storefront). Handlers: apps/api/src/automations/consent*.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const CONSENT_CHANNEL_VALUES = ['email', 'sms', 'push', 'whatsapp', 'viber'] as const;
export const CONSENT_STATUS_VALUES = [
  'subscribed',
  'unsubscribed',
  'pending_confirmation',
  'not_set',
] as const;
export const CONSENT_SOURCE_VALUES = [
  'checkout',
  'signup_form',
  'account_settings',
  'preference_center',
  'import',
  'api',
  'admin',
  'unsubscribe_link',
  'list_unsubscribe',
  'sms_keyword',
  'channel_block',
  'complaint',
  'double_opt_in',
  'sunset_policy',
  'merge',
  'address_changed',
  'double_opt_in_expired',
] as const;
export const SUPPRESSION_REASON_VALUES = [
  'hard_bounce',
  'soft_bounce_repeated',
  'complaint',
  'manual',
  'invalid_address',
  'role_address',
  'spam_trap',
  'carrier_blocked',
  'stop_keyword',
  'channel_blocked',
  'provider_global',
] as const;

const Timestamp = z.iso.datetime();
const Ref = z.string().min(1).max(64);
const TopicKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const Locale = z.string().min(2).max(35);
const ConsentChannel = z.enum(CONSENT_CHANNEL_VALUES);
const Address = z.string().min(3).max(254);
const Token = z.string().min(16).max(512);

// ---------------------------------------------------------------------------------------------
// §5.23 subscription topics

const TopicTranslationSchema = z.object({
  locale: Locale,
  name: z.string().max(80).nullable(),
  description: z.string().max(300).nullable(),
});

export const SubscriptionTopicSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  channels: z.array(ConsentChannel),
  default_status: z.enum(['opted_in', 'opted_out']),
  is_public: z.boolean(),
  requires_double_opt_in: z.boolean(),
  sort: z.number().int(),
  status: z.enum(['active', 'archived']),
  is_system: z.boolean(),
  translations: z.array(TopicTranslationSchema),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type SubscriptionTopic = z.infer<typeof SubscriptionTopicSchema>;

const topicWritable = {
  name: z.string().min(1).max(80),
  description: z.string().max(300).nullable().optional(),
  channels: z.array(ConsentChannel).min(1).max(5).optional(),
  default_status: z.enum(['opted_in', 'opted_out']).optional(),
  is_public: z.boolean().optional(),
  requires_double_opt_in: z.boolean().optional(),
  /** Replaces the stored translations; a locale with neither text is removed. */
  translations: z
    .array(
      z.object({
        locale: Locale,
        name: z.string().max(80).nullable().optional(),
        description: z.string().max(300).nullable().optional(),
      }),
    )
    .max(50)
    .optional(),
};

export const subscriptionTopicList = registry.define({
  name: 'subscription_topic.list',
  surface: 'admin',
  kind: 'list',
  title: 'List subscription topics',
  summary:
    'The preference-center topics of the environment in their display order (F19 §5.23). The system topics are created on first use. `status` narrows the list (default: active).',
  input: listInput({ status: z.enum(['active', 'archived', 'all']).optional() }),
  output: listOutput(SubscriptionTopicSchema),
  permissions: ['messages:read'],
});

export const subscriptionTopicGet = registry.define({
  name: 'subscription_topic.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a subscription topic',
  summary: 'One topic (`stp_…` or `key:<key>`) with its translations.',
  input: z.object({ id: Ref }),
  output: SubscriptionTopicSchema,
  permissions: ['messages:read'],
});

export const subscriptionTopicCreate = registry.define({
  name: 'subscription_topic.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a subscription topic',
  summary:
    'Adds a topic shoppers can subscribe to per channel. `default_status: opted_in` subscribes everyone with channel-level email consent (opt-out model, BR-F19-72); SMS, WhatsApp and Viber always need an explicit subscription (BR-F19-73). New topics go last.',
  input: z.object({ key: TopicKey, ...topicWritable }),
  output: SubscriptionTopicSchema,
  permissions: ['messages:configure'],
});

export const subscriptionTopicUpdate = registry.define({
  name: 'subscription_topic.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a subscription topic',
  summary:
    'Changes the texts, channels, default status, visibility or double opt-in flag. The key never changes.',
  input: z.object({
    id: Ref,
    ...topicWritable,
    name: topicWritable.name.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: SubscriptionTopicSchema,
  permissions: ['messages:configure'],
  supportsExpectedVersion: true,
});

export const subscriptionTopicArchive = registry.define({
  name: 'subscription_topic.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive or restore a subscription topic',
  summary:
    'An archived topic leaves the preference center and takes no new subscriptions; its consent records are kept. `archived: false` restores it. System topics can be archived too.',
  input: z.object({ id: Ref, archived: z.boolean().optional() }),
  output: SubscriptionTopicSchema,
  permissions: ['messages:configure'],
  idempotent: true,
});

export const subscriptionTopicReorder = registry.define({
  name: 'subscription_topic.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder subscription topics',
  summary:
    'Sets the display order: the topics named come first in that order, the others keep their relative order after them.',
  input: z.object({ ids: z.array(Ref).min(1).max(100) }),
  output: z.object({ items: z.array(SubscriptionTopicSchema) }),
  permissions: ['messages:configure'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// §5.24–5.25 consent (admin)

export const ConsentSchema = z.object({
  channel: ConsentChannel,
  /** Null: channel-level marketing consent. */
  topic_id: z.string().nullable(),
  topic_key: z.string().nullable(),
  status: z.enum(CONSENT_STATUS_VALUES),
  source: z.enum(CONSENT_SOURCE_VALUES),
  source_detail: z.string().nullable(),
  consented_at: Timestamp.nullable(),
  revoked_at: Timestamp.nullable(),
  double_opt_in_sent_at: Timestamp.nullable(),
  double_opt_in_confirmed_at: Timestamp.nullable(),
  double_opt_in_expires_at: Timestamp.nullable(),
  updated_at: Timestamp,
});
export type Consent = z.infer<typeof ConsentSchema>;

export const ConsentEventSchema = z.object({
  channel: ConsentChannel,
  topic_id: z.string().nullable(),
  old_status: z.string(),
  new_status: z.string(),
  source: z.string(),
  source_detail: z.string().nullable(),
  consent_text: z.string().nullable(),
  ip_address: z.string().nullable(),
  user_agent: z.string().nullable(),
  actor: z.object({ type: z.string(), id: z.string().nullable() }),
  occurred_at: Timestamp,
});

export const consentList = registry.define({
  name: 'consent.list',
  surface: 'admin',
  kind: 'list',
  title: "List a customer's consents",
  summary:
    'The consent records of one customer (`cus_…`) per channel and topic (F19 §5.24); rows never written are left out (status `not_set`).',
  input: listInput({ customer_id: Ref }),
  output: listOutput(ConsentSchema),
  permissions: ['customers:read'],
});

export const consentHistory = registry.define({
  name: 'consent.history',
  surface: 'admin',
  kind: 'list',
  title: "List a customer's consent history",
  summary:
    'Every consent change of one customer, newest first, with its proof (consent text, IP address, user agent, actor): the append-only record of §5.25.',
  input: listInput({ customer_id: Ref }),
  output: listOutput(ConsentEventSchema),
  permissions: ['customers:read'],
  http: { path: '/consent/history' },
});

export const consentUpdate = registry.define({
  name: 'consent.update',
  surface: 'admin',
  kind: 'action',
  title: "Change a customer's consent",
  summary:
    'Sets one consent (channel level, or a topic by `stp_…` / `key:<key>`) on behalf of the customer, source `admin`. `source_detail` (the staff note, e.g. "asked by phone") is required. No double opt-in is sent.',
  input: z.object({
    customer_id: Ref,
    channel: ConsentChannel,
    topic_id: Ref.nullable().optional(),
    status: z.enum(['subscribed', 'unsubscribed', 'not_set']),
    source_detail: z.string().min(1).max(256),
    consent_text: z.string().max(2000).optional(),
  }),
  output: ConsentSchema,
  permissions: ['messages:manage_consent'],
  http: { path: '/consent/update' },
});

// ---------------------------------------------------------------------------------------------
// §5.26 suppression

export const SuppressionSchema = z.object({
  channel: ConsentChannel,
  /** HMAC of the normalised address: the key of the entry. */
  address_hash: z.string(),
  address_masked: z.string(),
  reason: z.enum(SUPPRESSION_REASON_VALUES),
  scope: z.enum(['all', 'marketing']),
  detail: z.record(z.string(), z.unknown()),
  expires_at: Timestamp.nullable(),
  is_active: z.boolean(),
  removed_at: Timestamp.nullable(),
  removal_reason: z.string().nullable(),
  created_at: Timestamp,
});
export type Suppression = z.infer<typeof SuppressionSchema>;

export const suppressionList = registry.define({
  name: 'suppression.list',
  surface: 'admin',
  kind: 'list',
  title: 'List suppressed addresses',
  summary:
    'Addresses no message is sent to (scope `all`) or no marketing is sent to (scope `marketing`), newest first. `address` finds the entry of one address; `include_removed` adds removed and expired entries.',
  input: listInput({
    channel: ConsentChannel.optional(),
    reason: z.enum(SUPPRESSION_REASON_VALUES).optional(),
    address: Address.optional(),
    include_removed: z.coerce.boolean().optional(),
  }),
  output: listOutput(SuppressionSchema),
  permissions: ['messages:manage_suppressions'],
});

export const suppressionAdd = registry.define({
  name: 'suppression.add',
  surface: 'admin',
  kind: 'action',
  title: 'Suppress an address',
  summary:
    'Stops sending to an email address or phone number (E.164). A manual suppression blocks marketing unless `scope: all` is given. Adding an address that is already suppressed answers the active entry.',
  input: z.object({
    channel: ConsentChannel,
    address: Address,
    reason: z.enum(SUPPRESSION_REASON_VALUES).optional(),
    scope: z.enum(['all', 'marketing']).optional(),
    note: z.string().max(500).optional(),
  }),
  output: SuppressionSchema,
  permissions: ['messages:manage_suppressions'],
  idempotent: true,
});

export const suppressionRemove = registry.define({
  name: 'suppression.remove',
  surface: 'admin',
  kind: 'action',
  title: 'Remove a suppression',
  summary:
    'Lets messages go to the address again. Give the address or the `address_hash` of the entry, and the reason for the removal (kept with the entry).',
  input: z.object({
    channel: ConsentChannel,
    address: Address.optional(),
    address_hash: z.string().min(16).max(128).optional(),
    removal_reason: z.string().min(1).max(500),
  }),
  output: SuppressionSchema,
  permissions: ['messages:manage_suppressions'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// §9.10 storefront operations (publishable key, optional customer token)

const PreferenceTopicSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(CONSENT_STATUS_VALUES),
});
const PreferenceChannelSchema = z.object({
  address_masked: z.string(),
  global_status: z.enum(CONSENT_STATUS_VALUES),
  topics: z.array(PreferenceTopicSchema),
});
export const PreferencesSchema = z.object({
  channels: z.partialRecord(ConsentChannel, PreferenceChannelSchema),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

export const consentSubscribe = registry.define({
  name: 'consent.subscribe',
  surface: 'storefront',
  kind: 'action',
  title: 'Subscribe to marketing',
  summary:
    'A newsletter or SMS sign-up. Give `email` or `phone`, or send the customer token. Creates a guest profile for an unknown email. When double opt-in applies (settings by channel and country, or the topic flag) the status is `pending_confirmation` and a confirmation message is sent; otherwise `subscribed`. Without `topic_keys` only channel-level consent is captured.',
  input: z.object({
    email: z.email().max(254).optional(),
    phone: z.string().min(5).max(40).optional(),
    channel: ConsentChannel.default('email'),
    topic_keys: z.array(TopicKey).max(20).optional(),
    consent_text: z.string().min(1).max(2000),
    form_id: z.string().max(100).optional(),
    anonymous_id: z.string().max(100).optional(),
    /** ISO country of the address, for the double opt-in rule; else the channel's default country. */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
  }),
  output: z.object({ status: z.enum(['subscribed', 'pending_confirmation']) }),
  permissions: [],
  ipRateLimitPerMinute: 5,
  externalEffects: true,
});

export const consentConfirm = registry.define({
  name: 'consent.confirm',
  surface: 'storefront',
  kind: 'action',
  title: 'Confirm a subscription',
  summary:
    'Consumes the double opt-in link token: the pending consents it names become `subscribed`, with the click time, IP address and user agent kept as proof. Confirming twice answers the same status.',
  input: z.object({ token: Token }),
  output: z.object({ status: z.enum(CONSENT_STATUS_VALUES), channel: ConsentChannel }),
  permissions: [],
  idempotent: true,
});

export const preferencesGet = registry.define({
  name: 'preferences.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get marketing preferences',
  summary:
    'The public topics per channel with the shopper’s status, for a headless preference center. Give the `pref_token` from a message, or send the customer token.',
  input: z.object({ pref_token: Token.optional() }),
  output: PreferencesSchema,
  permissions: [],
});

export const preferencesUpdate = registry.define({
  name: 'preferences.update',
  surface: 'storefront',
  kind: 'action',
  title: 'Update marketing preferences',
  summary:
    'Applies the shopper’s choices: a change without `topic_key` is the channel-level consent ("all marketing emails"). Subscribing where double opt-in applies answers `pending_confirmation` for that row and sends a confirmation.',
  input: z.object({
    pref_token: Token.optional(),
    changes: z
      .array(
        z.object({
          channel: ConsentChannel,
          topic_key: TopicKey.nullable().optional(),
          status: z.enum(['subscribed', 'unsubscribed']),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: PreferencesSchema,
  permissions: [],
  externalEffects: true,
});

export const consentUnsubscribe = registry.define({
  name: 'consent.unsubscribe',
  surface: 'storefront',
  kind: 'action',
  title: 'Unsubscribe with a message link',
  summary:
    'Unsubscribes immediately, without sign-in, from the topic of the link (or from all marketing of the channel with `scope: all`, or when the link has no topic or the store unsubscribes one-click from all marketing). The same as the tracking host `POST /u/{token}`.',
  input: z.object({ token: Token, scope: z.enum(['topic', 'all']).optional() }),
  output: z.object({
    unsubscribed: z.array(z.object({ channel: ConsentChannel, topic_key: z.string().nullable() })),
  }),
  permissions: [],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// §10.1 events

/** F19 §10 `messaging.consent.changed`. */
export const messagingConsentChanged = eventRegistry.define({
  type: 'messaging.consent.changed',
  emitterModule: 'F19',
  subjectType: 'customer',
  description: 'A consent status of a customer changed (channel level or one topic).',
  data: z.object({
    customer_id: z.string(),
    channel: ConsentChannel,
    topic_id: z.string().nullable(),
    topic_key: z.string().nullable(),
    old_status: z.enum(CONSENT_STATUS_VALUES),
    new_status: z.enum(CONSENT_STATUS_VALUES),
    source: z.enum(CONSENT_SOURCE_VALUES),
    double_opt_in_confirmed_at: z.string().nullable(),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    channel: 'email',
    topic_id: 'stp_2KqX7mQ2nWc9RtYb1KzLpF',
    topic_key: 'promotions',
    old_status: 'subscribed',
    new_status: 'unsubscribed',
    source: 'list_unsubscribe',
    double_opt_in_confirmed_at: null,
  },
  requiredPermission: 'customers:read',
});

const SuppressionEventData = z.object({
  channel: ConsentChannel,
  address_masked: z.string(),
  reason: z.enum(SUPPRESSION_REASON_VALUES),
  scope: z.enum(['all', 'marketing']),
});
const suppressionSample = {
  channel: 'sms',
  address_masked: '+387 *** *** 456',
  reason: 'stop_keyword',
  scope: 'marketing',
} as const;

/** F19 §10 `messaging.suppression.created`. */
export const messagingSuppressionCreated = eventRegistry.define({
  type: 'messaging.suppression.created',
  emitterModule: 'F19',
  subjectType: 'suppression_entry',
  description: 'An address was suppressed (bounce, complaint, STOP keyword, staff).',
  data: SuppressionEventData,
  sample: suppressionSample,
  requiredPermission: 'messages:read',
});

/** F19 §10 `messaging.suppression.removed`. */
export const messagingSuppressionRemoved = eventRegistry.define({
  type: 'messaging.suppression.removed',
  emitterModule: 'F19',
  subjectType: 'suppression_entry',
  description: 'A suppression was lifted (staff, START keyword or expiry).',
  data: SuppressionEventData,
  sample: suppressionSample,
  requiredPermission: 'messages:read',
});
