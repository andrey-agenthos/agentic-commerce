// F19 messaging providers and sender identities (slice F19.7). Spec: F19 §5.19, §5.20, §7.6.
// Differences from the spec tables, recorded in F19 §16.1:
// - `messaging_channel_config.tracking_domain_checked_at` and `sender_identity.status_changed_at`
//   are added: the 72 h windows of §7.6 and the tracking-domain re-check need them.
// - each `sender_identity.dns_records` entry carries `required`: DMARC is detected and reported but
//   only its presence is required (BR-F19-88), the policy is informational.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { integrationConnection } from './integrations.js';
import { environment } from './tenancy.js';

type Json = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// §5.19 messaging_channel_config (mcc), slice F19.7

export const MESSAGING_CHANNELS = ['email', 'sms', 'push', 'whatsapp', 'viber', 'slack'] as const;
export type MessagingChannel = (typeof MESSAGING_CHANNELS)[number];
export const MESSAGING_PROVIDERS = [
  'platform_email',
  'platform_sms',
  'ses',
  'postmark',
  'sendgrid',
  'mailgun',
  'smtp',
  'twilio',
  'vonage',
  'messagebird',
  'fcm',
  'apns',
  'onesignal',
  'web_push_vapid',
  'whatsapp_cloud',
  'twilio_whatsapp',
  'infobip_viber',
  'vonage_viber',
  'slack',
] as const;
export type MessagingProvider = (typeof MESSAGING_PROVIDERS)[number];
export const CHANNEL_CONFIG_PURPOSES = ['all', 'transactional', 'marketing'] as const;
export type ChannelConfigPurpose = (typeof CHANNEL_CONFIG_PURPOSES)[number];
export const CHANNEL_CONFIG_STATUSES = ['active', 'disabled', 'error'] as const;
export const TRACKING_DOMAIN_STATUSES = ['pending', 'verified', 'failed'] as const;
export type TrackingDomainStatus = (typeof TRACKING_DOMAIN_STATUSES)[number];

export const messagingChannelConfig = pgTable(
  'messaging_channel_config',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: MESSAGING_CHANNELS }).notNull(),
    provider: text('provider', { enum: MESSAGING_PROVIDERS }).notNull(),
    integration_connection_id: uuid('integration_connection_id').references(
      () => integrationConnection.id,
      { onDelete: 'restrict' },
    ),
    name: text('name').notNull(),
    purpose: text('purpose', { enum: CHANNEL_CONFIG_PURPOSES }).notNull().default('all'),
    is_default: boolean('is_default').notNull().default(false),
    status: text('status', { enum: CHANNEL_CONFIG_STATUSES }).notNull().default('active'),
    health: jsonb('health').$type<Json>().notNull().default({}),
    rate_limit_per_second: numeric('rate_limit_per_second', { precision: 10, scale: 2 })
      .notNull()
      .default('10'),
    daily_quota: integer('daily_quota'),
    settings: jsonb('settings').$type<Json>().notNull().default({}),
    webhook_signing_secret_ref: text('webhook_signing_secret_ref'),
    tracking_domain: text('tracking_domain'),
    tracking_domain_status: text('tracking_domain_status', { enum: TRACKING_DOMAIN_STATUSES }),
    tracking_domain_checked_at: timestamptz('tracking_domain_checked_at'),
    sms_settings: jsonb('sms_settings').$type<Json>(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_messaging_channel_config_routing').on(
      t.environment_id,
      t.channel,
      t.purpose,
      t.is_default,
    ),
    uniqueIndex('ux_messaging_channel_config_default')
      .on(t.environment_id, t.channel, t.purpose)
      .where(sql`${t.is_default}`),
    check('messaging_channel_config_name', sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check('messaging_channel_config_rate', sql`${t.rate_limit_per_second} BETWEEN 0.1 AND 10000`),
    check(
      'messaging_channel_config_connection',
      sql`${t.integration_connection_id} IS NOT NULL OR ${t.provider} IN ('platform_email','platform_sms')`,
    ),
  ],
);
export type MessagingChannelConfigRow = typeof messagingChannelConfig.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.20 sender_identity (sid), slice F19.7

export const SENDER_CHANNELS = ['email', 'sms', 'whatsapp', 'viber'] as const;
export type SenderChannel = (typeof SENDER_CHANNELS)[number];
export const SENDER_VERIFICATION_STATUSES = ['pending', 'verified', 'failed', 'degraded'] as const;
export type SenderVerificationStatus = (typeof SENDER_VERIFICATION_STATUSES)[number];
export const DMARC_POLICIES = ['none', 'quarantine', 'reject', 'missing'] as const;
export type DmarcPolicy = (typeof DMARC_POLICIES)[number];
export const SMS_SENDER_TYPES = [
  'long_code',
  'short_code',
  'toll_free',
  'alphanumeric',
  'messaging_service',
] as const;

export type SenderDnsRecord = {
  type: 'TXT' | 'CNAME' | 'MX';
  host: string;
  value: string;
  purpose: 'spf' | 'dkim' | 'dmarc' | 'return_path' | 'tracking' | 'verification';
  /** Not required for `verified` (DMARC is detected and reported). */
  required: boolean;
  status: 'pending' | 'verified' | 'failed';
  last_checked_at: string | null;
};

export const senderIdentity = pgTable(
  'sender_identity',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: SENDER_CHANNELS }).notNull(),
    channel_config_id: uuid('channel_config_id').references(() => messagingChannelConfig.id, {
      onDelete: 'set null',
    }),
    from_email: text('from_email'),
    from_name: text('from_name'),
    reply_to_email: text('reply_to_email'),
    domain: text('domain'),
    dns_records: jsonb('dns_records').$type<SenderDnsRecord[]>().notNull().default([]),
    verification_status: text('verification_status', { enum: SENDER_VERIFICATION_STATUSES })
      .notNull()
      .default('pending'),
    /** When the current status began (the 72 h windows of §7.6). */
    status_changed_at: timestamptz('status_changed_at').notNull().defaultNow(),
    dmarc_policy: text('dmarc_policy', { enum: DMARC_POLICIES }),
    last_checked_at: timestamptz('last_checked_at'),
    sms_sender: text('sms_sender'),
    sms_sender_type: text('sms_sender_type', { enum: SMS_SENDER_TYPES }),
    viber_sender_name: text('viber_sender_name'),
    viber_service_id: text('viber_service_id'),
    countries: char('countries', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'::char(2)[]`),
    is_default: boolean('is_default').notNull().default(false),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_sender_identity_default').on(t.environment_id, t.channel, t.is_default),
    index('ix_sender_identity_check').on(
      t.environment_id,
      t.verification_status,
      t.last_checked_at,
    ),
    uniqueIndex('ux_sender_identity_from_email')
      .on(t.environment_id, t.channel, sql`lower(${t.from_email})`)
      .where(sql`${t.from_email} IS NOT NULL`),
    uniqueIndex('ux_sender_identity_one_default')
      .on(t.environment_id, t.channel)
      .where(sql`${t.is_default}`),
    check('sender_identity_from_name', sql`char_length(${t.from_name}) <= 80`),
    check(
      'sender_identity_email_from',
      sql`${t.channel} <> 'email' OR ${t.from_email} IS NOT NULL`,
    ),
    check('sender_identity_viber_name', sql`char_length(${t.viber_sender_name}) <= 28`),
  ],
);
export type SenderIdentityRow = typeof senderIdentity.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.23–5.26 consent, subscription topics and suppression (stp), slice F19.8.
// Differences from the spec tables, recorded in F19 §16.1:
// - `messaging_consent.address` and `suppression_entry.address_encrypted` are not stored: the
//   HMAC `address_hash` binds a consent to its address (BR-F19-75) and `address_masked` is kept
//   for display, so no reversible copy of the address sits in these tables.
// - `messaging_consent_event` carries `actor_type`/`actor_id` for the spec's `actor` column.

export const CONSENT_CHANNELS = ['email', 'sms', 'push', 'whatsapp', 'viber'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const CONSENT_STATUSES = [
  'subscribed',
  'unsubscribed',
  'pending_confirmation',
  'not_set',
] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];
export const CONSENT_SOURCES = [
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
export type ConsentSource = (typeof CONSENT_SOURCES)[number];
export const SUPPRESSION_REASONS = [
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
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];
export const SUPPRESSION_SCOPES = ['all', 'marketing'] as const;
export type SuppressionScope = (typeof SUPPRESSION_SCOPES)[number];

export const subscriptionTopic = pgTable(
  'subscription_topic',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    channels: text('channels', { enum: CONSENT_CHANNELS })
      .array()
      .notNull()
      .default(sql`'{email}'::text[]`),
    default_status: text('default_status', { enum: ['opted_in', 'opted_out'] })
      .notNull()
      .default('opted_out'),
    is_public: boolean('is_public').notNull().default(true),
    requires_double_opt_in: boolean('requires_double_opt_in').notNull().default(false),
    sort: integer('sort').notNull().default(0),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    is_system: boolean('is_system').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_subscription_topic_key').on(t.environment_id, t.key),
    index('ix_subscription_topic_sort').on(t.environment_id, t.status, t.sort),
    check('subscription_topic_key', sql`${t.key} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    check('subscription_topic_name', sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check('subscription_topic_description', sql`char_length(${t.description}) <= 300`),
    check('subscription_topic_channels', sql`cardinality(${t.channels}) >= 1`),
  ],
);
export type SubscriptionTopicRow = typeof subscriptionTopic.$inferSelect;

/** §5.23 translation table (01 §12). */
export const subscriptionTopicTranslation = pgTable(
  'subscription_topic_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    subscription_topic_id: uuid('subscription_topic_id')
      .notNull()
      .references(() => subscriptionTopic.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: text('description'),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.subscription_topic_id, t.locale] }),
    check('subscription_topic_translation_name', sql`char_length(${t.name}) <= 80`),
    check('subscription_topic_translation_description', sql`char_length(${t.description}) <= 300`),
  ],
);
export type SubscriptionTopicTranslationRow = typeof subscriptionTopicTranslation.$inferSelect;

export const messagingConsent = pgTable(
  'messaging_consent',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: CONSENT_CHANNELS }).notNull(),
    topic_id: uuid('topic_id').references(() => subscriptionTopic.id, { onDelete: 'cascade' }),
    status: text('status', { enum: CONSENT_STATUSES }).notNull().default('not_set'),
    address_hash: text('address_hash'),
    source: text('source', { enum: CONSENT_SOURCES }).notNull(),
    source_detail: text('source_detail'),
    consented_at: timestamptz('consented_at'),
    revoked_at: timestamptz('revoked_at'),
    double_opt_in_sent_at: timestamptz('double_opt_in_sent_at'),
    double_opt_in_confirmed_at: timestamptz('double_opt_in_confirmed_at'),
    double_opt_in_expires_at: timestamptz('double_opt_in_expires_at'),
    consent_text: text('consent_text'),
    ip_address: inet('ip_address'),
    user_agent: text('user_agent'),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'set null' }),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_messaging_consent_target').on(
      t.environment_id,
      t.customer_id,
      t.channel,
      sql`COALESCE(${t.topic_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('ix_messaging_consent_status').on(t.environment_id, t.channel, t.topic_id, t.status),
    index('ix_messaging_consent_address').on(t.environment_id, t.address_hash),
    index('ix_messaging_consent_pending')
      .on(t.environment_id, t.double_opt_in_expires_at)
      .where(sql`${t.status} = 'pending_confirmation'`),
    check('messaging_consent_source_detail', sql`char_length(${t.source_detail}) <= 256`),
    check('messaging_consent_text', sql`char_length(${t.consent_text}) <= 2000`),
    check('messaging_consent_user_agent', sql`char_length(${t.user_agent}) <= 512`),
  ],
);
export type MessagingConsentRow = typeof messagingConsent.$inferSelect;

/** §5.25 append-only consent history (legal proof). */
export const messagingConsentEvent = pgTable(
  'messaging_consent_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: CONSENT_CHANNELS }).notNull(),
    topic_id: uuid('topic_id'),
    old_status: text('old_status').notNull(),
    new_status: text('new_status').notNull(),
    source: text('source').notNull(),
    source_detail: text('source_detail'),
    address_hash: text('address_hash'),
    consent_text: text('consent_text'),
    ip_address: inet('ip_address'),
    user_agent: text('user_agent'),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
    message_id: uuid('message_id'),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_messaging_consent_event_customer').on(
      t.environment_id,
      t.customer_id,
      t.occurred_at.desc(),
    ),
  ],
);
export type MessagingConsentEventRow = typeof messagingConsentEvent.$inferSelect;

export const suppressionEntry = pgTable(
  'suppression_entry',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: CONSENT_CHANNELS }).notNull(),
    address_hash: text('address_hash').notNull(),
    address_masked: text('address_masked').notNull(),
    reason: text('reason', { enum: SUPPRESSION_REASONS }).notNull(),
    scope: text('scope', { enum: SUPPRESSION_SCOPES }).notNull(),
    source_message_id: uuid('source_message_id'),
    detail: jsonb('detail').$type<Json>().notNull().default({}),
    expires_at: timestamptz('expires_at'),
    is_active: boolean('is_active').notNull().default(true),
    removed_at: timestamptz('removed_at'),
    removed_by_type: text('removed_by_type').$type<ActorType>(),
    removed_by_id: uuid('removed_by_id'),
    removal_reason: text('removal_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_suppression_entry_active')
      .on(t.environment_id, t.channel, t.address_hash)
      .where(sql`${t.is_active}`),
    index('ix_suppression_entry_reason').on(t.environment_id, t.reason, t.created_at),
    check('suppression_entry_removal_reason', sql`char_length(${t.removal_reason}) <= 500`),
  ],
);
export type SuppressionEntryRow = typeof suppressionEntry.$inferSelect;
