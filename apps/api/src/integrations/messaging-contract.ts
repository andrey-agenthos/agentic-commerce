import { z } from 'zod';
import type { AdapterContracts, MethodContract } from './adapters.js';

// F24 §9.6.5 the messaging provider contracts (categories `email` and `sms`, consumer F19):
// methods, capabilities and output schemas the runtime validates. Slices F19.7 / F24.13; the first
// implementations are Amazon SES, generic SMTP and Twilio (apps/api/src/integrations/connectors).

export const DNS_RECORD_PURPOSES = [
  'dkim',
  'spf',
  'return_path',
  'dmarc',
  'tracking',
  'verification',
] as const;

export const ProviderDnsRecordSchema = z.object({
  type: z.enum(['TXT', 'CNAME', 'MX']),
  host: z.string().min(1).max(253),
  value: z.string().min(1).max(2000),
  purpose: z.enum(DNS_RECORD_PURPOSES),
  verified: z.boolean(),
});
export type ProviderDnsRecord = z.infer<typeof ProviderDnsRecordSchema>;

export const DomainStatusSchema = z.object({
  status: z.enum(['verified', 'pending', 'failed']),
  dns_records: z.array(ProviderDnsRecordSchema),
});
export type DomainStatus = z.infer<typeof DomainStatusSchema>;

const Address = z.object({
  email: z.string().min(3).max(254),
  name: z.string().max(200).optional(),
});

/** `send_email` input (§9.6.5). */
export const SendEmailInputSchema = z.object({
  message_id: z.string().min(1).max(64),
  from: z.object({ email: z.string().min(3).max(254), name: z.string().max(200).optional() }),
  reply_to: z.string().max(254).optional(),
  to: z.array(Address).min(1).max(50),
  cc: z.array(Address).max(50).optional(),
  bcc: z.array(Address).max(50).optional(),
  subject: z.string().max(998),
  html: z.string().optional(),
  text: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        content_type: z.string().min(1).max(255),
        data_base64: z.string(),
      }),
    )
    .optional(),
  tags: z.array(z.string().max(256)).max(10).optional(),
  tracking: z.object({ opens: z.boolean(), clicks: z.boolean() }).optional(),
});
export type SendEmailInput = z.infer<typeof SendEmailInputSchema>;

export const SendEmailOutputSchema = z.object({
  provider_message_id: z.string().min(1).max(512),
  accepted: z.boolean(),
});

export const SendSmsInputSchema = z.object({
  message_id: z.string().min(1).max(64),
  from: z.union([
    z.object({ sender_id: z.string().min(1).max(11) }),
    z.object({ number: z.string().regex(/^\+[1-9]\d{6,14}$/) }),
    z.object({ messaging_service_id: z.string().min(1).max(64) }),
  ]),
  to: z.string().regex(/^\+[1-9]\d{6,14}$/),
  body: z.string().min(1).max(1600),
  validity_seconds: z.number().int().min(1).max(14_400).optional(),
  status_callback_url: z.url().max(2000).optional(),
});
export type SendSmsInput = z.infer<typeof SendSmsInputSchema>;

/** Normalized delivery and inbound events of `parse_webhook`. */
export const MessagingEventSchema = z.object({
  type: z.string().min(1).max(64),
  provider_message_id: z.string().max(512).nullable(),
  /** Our `msg_…` when the provider echoes it (SES message tag). */
  message_id: z.string().max(64).nullable().optional(),
  provider_event_id: z.string().max(512).nullable().optional(),
  recipient: z.string().max(254).nullable(),
  occurred_at: z.string(),
  bounce_type: z.enum(['hard', 'soft', 'block', 'provider_global']).nullable().optional(),
  code: z.string().max(64).nullable().optional(),
  diagnostic: z.string().max(2000).nullable().optional(),
  url: z.string().max(2000).nullable().optional(),
  from: z.string().max(254).nullable().optional(),
  to: z.string().max(254).nullable().optional(),
  body: z.string().max(1600).nullable().optional(),
  keyword: z.enum(['STOP', 'START', 'HELP']).nullable().optional(),
});
export type MessagingEvent = z.infer<typeof MessagingEventSchema>;

/** `parse_webhook` of a messaging connector; `subscribe_url` is an SNS subscription to confirm. */
export const MessagingWebhookOutputSchema = z.object({
  events: z.array(MessagingEventSchema).max(50),
  subscribe_url: z.string().max(2000).nullable().optional(),
});
/** `verify_webhook` of a messaging connector. */
export const MessagingVerifyOutputSchema = z.object({
  valid: z.boolean(),
  event_id: z.string().max(512).optional(),
});

export const EMAIL_METHOD_CONTRACTS: Record<string, MethodContract> = {
  send_email: {
    capability: 'email.send',
    timeoutMs: 30_000,
    effect: 'write',
    output: SendEmailOutputSchema,
  },
  send_batch: {
    capability: 'email.batch',
    timeoutMs: 60_000,
    effect: 'write',
    output: z.object({
      results: z.array(
        z.object({
          message_id: z.string(),
          provider_message_id: z.string().optional(),
          error: z.object({ code: z.string(), message: z.string() }).optional(),
        }),
      ),
    }),
  },
  get_domain_status: {
    capability: 'email.domains',
    timeoutMs: 15_000,
    effect: 'read',
    output: DomainStatusSchema,
  },
  create_domain: {
    capability: 'email.domains',
    timeoutMs: 15_000,
    effect: 'write',
    output: DomainStatusSchema,
  },
};

export const SMS_METHOD_CONTRACTS: Record<string, MethodContract> = {
  send_sms: {
    capability: 'sms.send',
    timeoutMs: 15_000,
    effect: 'write',
    output: z.object({
      provider_message_id: z.string().min(1).max(512),
      segments: z.number().int().min(0),
      accepted: z.boolean(),
    }),
  },
  lookup_number: {
    capability: 'sms.number_lookup',
    timeoutMs: 10_000,
    effect: 'read',
    output: z.object({
      valid: z.boolean(),
      type: z.enum(['mobile', 'landline', 'voip', 'unknown']),
      country: z.string().nullable(),
      carrier: z.string().nullable().optional(),
    }),
  },
};

export function defineMessagingContract(contracts: AdapterContracts): AdapterContracts {
  return contracts
    .defineCategory('email', EMAIL_METHOD_CONTRACTS)
    .defineCategory('sms', SMS_METHOD_CONTRACTS);
}
