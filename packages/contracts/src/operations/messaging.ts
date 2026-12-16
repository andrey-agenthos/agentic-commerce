// F19 providers and sender identities (slice F19.7): messaging channel configs (§5.19), sender
// identities and their DNS verification (§5.20, §7.6) and tracking domains (§8.12.4), §9.8.
// Handlers: apps/api/src/automations/messaging.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MESSAGING_CHANNEL_VALUES = [
  'email',
  'sms',
  'push',
  'whatsapp',
  'viber',
  'slack',
] as const;
export const MESSAGING_PROVIDER_VALUES = [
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
export const CHANNEL_CONFIG_PURPOSE_VALUES = ['all', 'transactional', 'marketing'] as const;
export const SENDER_CHANNEL_VALUES = ['email', 'sms', 'whatsapp', 'viber'] as const;
export const SENDER_VERIFICATION_STATUS_VALUES = [
  'pending',
  'verified',
  'failed',
  'degraded',
] as const;

const Timestamp = z.iso.datetime();
const Fqdn = z
  .string()
  .max(253)
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

const SmsSettingsSchema = z.object({
  allowed_countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(250),
  max_segments: z.number().int().min(1).max(10),
  unicode_policy: z.enum(['allow', 'transliterate']),
  short_links: z.boolean(),
  short_link_domain: Fqdn.nullable(),
});

const HealthSchema = z.object({
  last_success_at: Timestamp.nullable().optional(),
  last_error_at: Timestamp.nullable().optional(),
  last_error: z.string().nullable().optional(),
  error_rate_1h: z.number().nullable().optional(),
});

export const ChannelConfigSchema = z.object({
  id: z.string(),
  channel: z.enum(MESSAGING_CHANNEL_VALUES),
  provider: z.enum(MESSAGING_PROVIDER_VALUES),
  integration_connection_id: z.string().nullable(),
  name: z.string(),
  purpose: z.enum(CHANNEL_CONFIG_PURPOSE_VALUES),
  is_default: z.boolean(),
  status: z.enum(['active', 'disabled', 'error']),
  health: HealthSchema,
  rate_limit_per_second: z.string(),
  daily_quota: z.number().int().nullable(),
  settings: z.record(z.string(), z.unknown()),
  tracking_domain: z.string().nullable(),
  tracking_domain_status: z.enum(['pending', 'verified', 'failed']).nullable(),
  /** The CNAME target a tracking domain points to. */
  tracking_domain_target: z.string().nullable(),
  sms_settings: SmsSettingsSchema.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

const configWritable = {
  name: z.string().min(1).max(80),
  purpose: z.enum(CHANNEL_CONFIG_PURPOSE_VALUES).optional(),
  is_default: z.boolean().optional(),
  rate_limit_per_second: z.number().min(0.1).max(10_000).optional(),
  daily_quota: z.number().int().min(1).nullable().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  tracking_domain: Fqdn.nullable().optional(),
  sms_settings: SmsSettingsSchema.nullable().optional(),
};

export const messagingChannelConfigList = registry.define({
  name: 'messaging_channel_config.list',
  surface: 'admin',
  kind: 'list',
  title: 'List messaging providers',
  summary:
    'The delivery providers of the environment per channel (F19 §5.19): purpose, default flag, status and health. `channel` narrows the list.',
  input: listInput({ channel: z.enum(MESSAGING_CHANNEL_VALUES).optional() }),
  output: listOutput(ChannelConfigSchema),
  permissions: ['messages:read'],
});

export const messagingChannelConfigGet = registry.define({
  name: 'messaging_channel_config.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a messaging provider',
  summary: 'One channel config (`mcc_…`).',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: ChannelConfigSchema,
  permissions: ['messages:read'],
});

export const messagingChannelConfigCreate = registry.define({
  name: 'messaging_channel_config.create',
  surface: 'admin',
  kind: 'create',
  title: 'Add a messaging provider',
  summary:
    'Binds an F24 connection of a delivery extension to a channel; the connection category must match the channel. The provider follows from the connection (`amazon_ses` → ses, `smtp`, `twilio_sms` → twilio, …). No provider is built in. The first config of a channel and purpose becomes the default.',
  input: z.object({
    channel: z.enum(MESSAGING_CHANNEL_VALUES),
    integration_connection_id: z.string().min(1).max(64),
    ...configWritable,
  }),
  output: ChannelConfigSchema,
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const messagingChannelConfigUpdate = registry.define({
  name: 'messaging_channel_config.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a messaging provider',
  summary:
    'Changes name, purpose, default flag, rate limit, quota, provider settings, tracking domain (verification starts again) or SMS settings.',
  input: z.object({
    id: z.string().min(1).max(64),
    ...configWritable,
    name: configWritable.name.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: ChannelConfigSchema,
  permissions: ['messages:configure'],
  supportsExpectedVersion: true,
});

export const messagingChannelConfigDisable = registry.define({
  name: 'messaging_channel_config.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable or enable a messaging provider',
  summary:
    'A disabled config is skipped by routing (§8.12.5); `enabled: true` makes it active again.',
  input: z.object({ id: z.string().min(1).max(64), enabled: z.boolean().optional() }),
  output: ChannelConfigSchema,
  permissions: ['messages:configure'],
  idempotent: true,
});

export const messagingChannelConfigDelete = registry.define({
  name: 'messaging_channel_config.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Remove a messaging provider',
  summary:
    'Deletes the config; sender identities bound to it fall back to any config of the channel.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['messages:configure'],
  destructive: true,
});

export const messagingChannelConfigTest = registry.define({
  name: 'messaging_channel_config.test',
  surface: 'admin',
  kind: 'action',
  title: 'Test a messaging provider',
  summary:
    "Runs the provider's health check through F24 and records the result in `health` (a failure sets status `error`, a later success `active` again). A provider error is answered as `ok: false` with `error` (code `PROVIDER_ERROR` or the F24 adapter code), so the recorded health is kept.",
  input: z.object({ id: z.string().min(1).max(64) }),
  output: z.object({
    ok: z.boolean(),
    error: z.object({ code: z.string(), message: z.string() }).nullable(),
    config: ChannelConfigSchema,
  }),
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const SenderDnsRecordSchema = z.object({
  type: z.enum(['TXT', 'CNAME', 'MX']),
  host: z.string(),
  value: z.string(),
  purpose: z.enum(['spf', 'dkim', 'dmarc', 'return_path', 'tracking', 'verification']),
  required: z.boolean(),
  status: z.enum(['pending', 'verified', 'failed']),
  last_checked_at: Timestamp.nullable(),
});

export const SenderIdentitySchema = z.object({
  id: z.string(),
  channel: z.enum(SENDER_CHANNEL_VALUES),
  channel_config_id: z.string().nullable(),
  from_email: z.string().nullable(),
  from_name: z.string().nullable(),
  reply_to_email: z.string().nullable(),
  domain: z.string().nullable(),
  dns_records: z.array(SenderDnsRecordSchema),
  verification_status: z.enum(SENDER_VERIFICATION_STATUS_VALUES),
  dmarc_policy: z.enum(['none', 'quarantine', 'reject', 'missing']).nullable(),
  last_checked_at: Timestamp.nullable(),
  sms_sender: z.string().nullable(),
  sms_sender_type: z
    .enum(['long_code', 'short_code', 'toll_free', 'alphanumeric', 'messaging_service'])
    .nullable(),
  viber_sender_name: z.string().nullable(),
  viber_service_id: z.string().nullable(),
  countries: z.array(z.string()),
  is_default: z.boolean(),
  channel_ids: z.array(z.string()),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type SenderIdentity = z.infer<typeof SenderIdentitySchema>;

const senderWritable = {
  channel_config_id: z.string().min(1).max(64).nullable().optional(),
  from_name: z.string().min(1).max(80).nullable().optional(),
  reply_to_email: z.email().max(254).nullable().optional(),
  sms_sender: z
    .string()
    .regex(/^(\+[1-9]\d{6,14}|\d{3,8}|[A-Za-z0-9 ]{1,11}|MG[0-9a-f]{32})$/)
    .nullable()
    .optional(),
  sms_sender_type: z
    .enum(['long_code', 'short_code', 'toll_free', 'alphanumeric', 'messaging_service'])
    .nullable()
    .optional(),
  viber_sender_name: z.string().min(1).max(28).nullable().optional(),
  viber_service_id: z.string().min(1).max(128).nullable().optional(),
  countries: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .max(250)
    .optional(),
  is_default: z.boolean().optional(),
  channel_ids: z.array(z.string().min(1).max(64)).max(100).optional(),
};

export const senderIdentityList = registry.define({
  name: 'sender_identity.list',
  surface: 'admin',
  kind: 'list',
  title: 'List sender identities',
  summary:
    'From addresses, SMS senders and Viber sender names with their verification status (F19 §5.20). `channel` and `verification_status` narrow the list.',
  input: listInput({
    channel: z.enum(SENDER_CHANNEL_VALUES).optional(),
    verification_status: z.enum(SENDER_VERIFICATION_STATUS_VALUES).optional(),
  }),
  output: listOutput(SenderIdentitySchema),
  permissions: ['messages:read'],
});

export const senderIdentityGet = registry.define({
  name: 'sender_identity.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a sender identity',
  summary: 'One sender identity (`sid_…`) with its expected DNS records and their status.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: SenderIdentitySchema,
  permissions: ['messages:read'],
});

export const senderIdentityCreate = registry.define({
  name: 'sender_identity.create',
  surface: 'admin',
  kind: 'create',
  title: 'Add a sender identity',
  summary:
    'Email identities get the DNS records to publish (verification TXT, DMARC, and the DKIM/SPF/return-path records of the provider when it manages domains) and start `pending` (§7.6); SMS identities are verified at once; Viber identities are verified by the provider health check.',
  input: z.object({
    channel: z.enum(SENDER_CHANNEL_VALUES),
    from_email: z.email().max(254).optional(),
    ...senderWritable,
  }),
  output: SenderIdentitySchema,
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const senderIdentityUpdate = registry.define({
  name: 'sender_identity.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a sender identity',
  summary:
    'Changes names, reply-to, SMS sender, countries, default flag or sales channels. The from address cannot change (create a new identity).',
  input: z.object({
    id: z.string().min(1).max(64),
    ...senderWritable,
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: SenderIdentitySchema,
  permissions: ['messages:configure'],
  supportsExpectedVersion: true,
});

export const senderIdentityDelete = registry.define({
  name: 'sender_identity.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Remove a sender identity',
  summary: 'Deletes the identity; messages that named it use the default identity of the channel.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['messages:configure'],
  destructive: true,
});

export const senderIdentityVerify = registry.define({
  name: 'sender_identity.verify',
  surface: 'admin',
  kind: 'action',
  title: 'Check a sender identity now',
  summary:
    'Looks up the DNS records now and applies §7.6 (a failed identity starts again from pending). The answer is the identity: `dns_records[].status` names the records still missing, so the check result is kept (no DOMAIN_VERIFICATION_FAILED error is raised here).',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: SenderIdentitySchema,
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const trackingDomainVerify = registry.define({
  name: 'tracking_domain.verify',
  surface: 'admin',
  kind: 'action',
  title: 'Verify a tracking domain',
  summary:
    "Checks that the channel config's tracking domain is a CNAME to the platform tracking host (§8.12.4).",
  input: z.object({ channel_config_id: z.string().min(1).max(64) }),
  output: z.object({
    tracking_domain: z.string().nullable(),
    status: z.enum(['pending', 'verified', 'failed']).nullable(),
    target: z.string().nullable(),
  }),
  permissions: ['messages:configure'],
  http: { method: 'POST', path: '/tracking-domain/{channel_config_id}/verify' },
  externalEffects: true,
});

/** F19 §10 `sender_identity.verification_changed`. */
export const senderIdentityVerificationChanged = eventRegistry.define({
  type: 'sender_identity.verification_changed',
  emitterModule: 'F19',
  subjectType: 'sender_identity',
  description: 'The verification status of a sender identity changed (§7.6).',
  data: z.object({
    sender_identity_id: z.string(),
    domain: z.string().nullable(),
    old_status: z.enum(SENDER_VERIFICATION_STATUS_VALUES),
    new_status: z.enum(SENDER_VERIFICATION_STATUS_VALUES),
    failing_records: z.array(z.object({ type: z.string(), host: z.string(), purpose: z.string() })),
  }),
  sample: {
    sender_identity_id: 'sid_2KqX7mQ2nWc9RtYb1KzLpE',
    domain: 'shop.ba',
    old_status: 'verified',
    new_status: 'degraded',
    failing_records: [{ type: 'CNAME', host: 'abc._domainkey.shop.ba', purpose: 'dkim' }],
  },
  requiredPermission: 'messages:read',
});
