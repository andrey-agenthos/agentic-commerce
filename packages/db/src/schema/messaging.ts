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
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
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
