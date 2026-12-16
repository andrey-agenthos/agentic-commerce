import { createVerify } from 'node:crypto';
import type { Adapter, AdapterContext } from '../../adapters.js';
import {
  SendEmailInputSchema,
  type MessagingEvent,
  type ProviderDnsRecord,
  type SendEmailInput,
} from '../../messaging-contract.js';
import { signRequest } from './aws-sigv4.js';
import {
  adapterError,
  bodyOf,
  credential,
  fetchHttp,
  text,
  parseJson,
  timeoutOf,
  type ConnectorHttp,
  type WebhookInput,
} from './http.js';
import { buildMime } from './mime.js';

// F24.13 the Amazon SES connector (F24 §9.9 `amazon_ses`) on the SES v2 HTTP API, signed with
// SigV4: send (raw MIME, so headers and attachments pass unchanged), batch, domain identities
// with Easy DKIM, and the delivery events SES publishes through SNS (`verify_webhook` checks the
// SNS signature, `parse_webhook` normalizes Bounce / Complaint / Delivery / Open / Click).

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

type SesResponse = { status: number; json: Record<string, unknown> };

function sesError(response: SesResponse) {
  const type = text(response.json['__type'] ?? response.json['code']).replace(/^.*#/, '');
  const message = text(response.json['message'] ?? response.json['Message'], type);
  const extra = { provider_code: type || String(response.status) };
  if (response.status === 401 || response.status === 403) {
    return adapterError('AUTH_FAILED', message, false, extra);
  }
  if (response.status === 429 || type === 'TooManyRequestsException') {
    return adapterError('RATE_LIMITED', message, true, extra);
  }
  if (response.status >= 500) return adapterError('UNAVAILABLE', message, true, extra);
  if (type === 'NotFoundException') return adapterError('NOT_FOUND', message, false, extra);
  if (type === 'MailFromDomainNotVerifiedException' || /not verified/i.test(message)) {
    return adapterError('SENDER_NOT_VERIFIED', message, false, extra);
  }
  if (type === 'MessageRejected') return adapterError('CONTENT_REJECTED', message, false, extra);
  if (type === 'AccountSuspendedException' || type === 'SendingPausedException') {
    return adapterError('FORBIDDEN', message, false, extra);
  }
  return adapterError('PROVIDER_ERROR', message, false, extra);
}

function domainStatus(domain: string, json: Record<string, unknown>) {
  const dkim = (json['DkimAttributes'] ?? {}) as { Status?: string; Tokens?: string[] };
  const verified = dkim.Status === 'SUCCESS';
  const records: ProviderDnsRecord[] = (dkim.Tokens ?? []).map((token) => ({
    type: 'CNAME',
    host: `${token}._domainkey.${domain}`,
    value: `${token}.dkim.amazonses.com`,
    purpose: 'dkim',
    verified,
  }));
  const status =
    dkim.Status === 'SUCCESS'
      ? 'verified'
      : dkim.Status === 'FAILED' || dkim.Status === 'TEMPORARY_FAILURE'
        ? 'failed'
        : 'pending';
  return { status, dns_records: records };
}

const BOUNCE_GLOBAL = new Set(['Suppressed', 'OnAccountSuppressionList']);

/** One SES event (event publishing or notification format) as normalized messaging events. */
export function normalizeSesEvent(ses: Record<string, unknown>): MessagingEvent[] {
  const kind = text(ses['eventType'] ?? ses['notificationType']);
  const mail = (ses['mail'] ?? {}) as {
    messageId?: string;
    timestamp?: string;
    destination?: string[];
    tags?: Record<string, string[]>;
    headers?: { name: string; value: string }[];
  };
  const providerId = mail.messageId ?? null;
  const messageId = mail.tags?.['message_id']?.[0] ?? null;
  const base = { provider_message_id: providerId, message_id: messageId };
  const at = (value: unknown) => (typeof value === 'string' ? value : (mail.timestamp ?? ''));
  switch (kind) {
    case 'Bounce': {
      const bounce = (ses['bounce'] ?? {}) as {
        bounceType?: string;
        bounceSubType?: string;
        bouncedRecipients?: { emailAddress: string; status?: string; diagnosticCode?: string }[];
        timestamp?: string;
        feedbackId?: string;
      };
      const type = BOUNCE_GLOBAL.has(bounce.bounceSubType ?? '')
        ? 'provider_global'
        : bounce.bounceType === 'Permanent'
          ? 'hard'
          : 'soft';
      return (bounce.bouncedRecipients ?? []).map((recipient) => ({
        ...base,
        type: 'message.bounced',
        provider_event_id: bounce.feedbackId ?? null,
        recipient: recipient.emailAddress,
        occurred_at: at(bounce.timestamp),
        bounce_type: type,
        code: recipient.status ?? null,
        diagnostic: recipient.diagnosticCode?.slice(0, 2000) ?? null,
      }));
    }
    case 'Complaint': {
      const complaint = (ses['complaint'] ?? {}) as {
        complainedRecipients?: { emailAddress: string }[];
        timestamp?: string;
        feedbackId?: string;
      };
      return (complaint.complainedRecipients ?? []).map((recipient) => ({
        ...base,
        type: 'message.complained',
        provider_event_id: complaint.feedbackId ?? null,
        recipient: recipient.emailAddress,
        occurred_at: at(complaint.timestamp),
      }));
    }
    case 'Delivery': {
      const delivery = (ses['delivery'] ?? {}) as { recipients?: string[]; timestamp?: string };
      return (delivery.recipients ?? []).map((recipient) => ({
        ...base,
        type: 'message.delivered',
        recipient,
        occurred_at: at(delivery.timestamp),
      }));
    }
    case 'DeliveryDelay': {
      const delay = (ses['deliveryDelay'] ?? {}) as {
        delayedRecipients?: { emailAddress: string; status?: string }[];
        timestamp?: string;
      };
      return (delay.delayedRecipients ?? []).map((recipient) => ({
        ...base,
        type: 'message.deferred',
        recipient: recipient.emailAddress,
        occurred_at: at(delay.timestamp),
        code: recipient.status ?? null,
      }));
    }
    case 'Open':
    case 'Click': {
      const detail = (ses[kind === 'Open' ? 'open' : 'click'] ?? {}) as {
        timestamp?: string;
        link?: string;
      };
      return (mail.destination ?? []).slice(0, 1).map((recipient) => ({
        ...base,
        type: kind === 'Open' ? 'message.opened' : 'message.clicked',
        recipient,
        occurred_at: at(detail.timestamp),
        url: detail.link?.slice(0, 2000) ?? null,
      }));
    }
    case 'Reject':
      return (mail.destination ?? []).map((recipient) => ({
        ...base,
        type: 'message.dropped',
        recipient,
        occurred_at: at(undefined),
      }));
    default:
      return [];
  }
}

/** SNS's string to sign (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html). */
export function snsStringToSign(message: Record<string, unknown>): string {
  const keys =
    message['Type'] === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys
    .filter((key) => typeof message[key] === 'string')
    .map((key) => `${key}\n${String(message[key])}\n`)
    .join('');
}

export type SesOptions = {
  http?: ConnectorHttp;
  now?: () => number;
  /** Fetches the SNS signing certificate (PEM); defaults to `http`. */
  fetchCertificate?: (url: string) => Promise<string>;
};

export function createAmazonSesAdapter(options: SesOptions = {}): Adapter {
  const http = options.http ?? fetchHttp;
  const now = options.now ?? Date.now;
  const certificates = new Map<string, string>();
  const fetchCertificate =
    options.fetchCertificate ??
    (async (url: string) => {
      const response = await http({ method: 'GET', url, headers: {}, timeoutMs: 5_000 });
      if (response.status !== 200) throw new Error('SNS certificate unavailable.');
      return response.body;
    });

  async function request(
    context: AdapterContext,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<SesResponse> {
    const region = credential(context, 'region');
    const url = `https://email.${region}.amazonaws.com${path}`;
    const payload = body === undefined ? '' : JSON.stringify(body);
    const signed = signRequest({
      method,
      url,
      body: payload,
      region,
      service: 'ses',
      accessKeyId: credential(context, 'access_key_id'),
      secretAccessKey: credential(context, 'secret_access_key'),
      date: new Date(now()),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
    });
    const headers = Object.fromEntries(Object.entries(signed).filter(([name]) => name !== 'host'));
    const response = await http({
      method,
      url,
      headers,
      ...(body === undefined ? {} : { body: payload }),
      timeoutMs: timeoutOf(context, now),
    });
    return { status: response.status, json: parseJson(response.body) };
  }

  async function sendOne(context: AdapterContext, input: SendEmailInput) {
    const built = buildMime(input);
    const response = await request(context, 'POST', '/v2/email/outbound-emails', {
      FromEmailAddress: input.from.email,
      Destination: {
        ToAddresses: input.to.map((item) => item.email),
        ...(input.cc ? { CcAddresses: input.cc.map((item) => item.email) } : {}),
        ...(input.bcc ? { BccAddresses: input.bcc.map((item) => item.email) } : {}),
      },
      Content: { Raw: { Data: Buffer.from(built.raw, 'utf8').toString('base64') } },
      EmailTags: [{ Name: 'message_id', Value: input.message_id.replace(/[^\w-]/g, '_') }],
    });
    if (response.status !== 200) return sesError(response);
    return { provider_message_id: text(response.json['MessageId']), accepted: true };
  }

  async function account(context: AdapterContext) {
    const response = await request(context, 'GET', '/v2/email/account');
    if (response.status !== 200) return { error: sesError(response).error, json: null };
    return { error: null, json: response.json };
  }

  const handlers: Record<string, (context: AdapterContext, input: unknown) => Promise<unknown>> = {
    async test_connection(context) {
      const result = await account(context);
      if (result.error) return { error: result.error };
      const production = result.json['ProductionAccessEnabled'] === true;
      return {
        ok: true,
        account: {
          id: `ses:${credential(context, 'region')}`,
          name: `Amazon SES ${credential(context, 'region')}`,
          environment: production ? 'production' : 'sandbox',
        },
        warnings: [
          ...(production ? [] : ['ses_sandbox']),
          ...(result.json['SendingEnabled'] === false ? ['sending_paused'] : []),
        ],
      };
    },
    async health_check(context) {
      const result = await account(context);
      if (result.error) return { error: result.error };
      return { ok: result.json['SendingEnabled'] !== false };
    },
    async send_email(context, raw) {
      const parsed = SendEmailInputSchema.safeParse(raw);
      if (!parsed.success) return adapterError('INVALID_REQUEST', parsed.error.message, false);
      return sendOne(context, parsed.data);
    },
    async send_batch(context, raw) {
      const messages = (raw as { messages?: unknown[] } | null)?.messages ?? [];
      const results = [];
      for (const item of messages.slice(0, 500)) {
        const parsed = SendEmailInputSchema.safeParse(item);
        if (!parsed.success) {
          const id = (item as { message_id?: unknown } | null)?.message_id;
          results.push({
            message_id: typeof id === 'string' ? id : '',
            error: { code: 'INVALID_REQUEST', message: parsed.error.message },
          });
          continue;
        }
        const sent = await sendOne(context, parsed.data);
        results.push(
          'error' in sent
            ? {
                message_id: parsed.data.message_id,
                error: { code: sent.error.code, message: sent.error.message },
              }
            : { message_id: parsed.data.message_id, provider_message_id: sent.provider_message_id },
        );
      }
      return { results };
    },
    async create_domain(context, raw) {
      const domain = text((raw as { domain?: unknown } | null)?.domain).toLowerCase();
      const created = await request(context, 'POST', '/v2/email/identities', {
        EmailIdentity: domain,
      });
      if (created.status === 200) return domainStatus(domain, created.json);
      const type = text(created.json['__type']);
      if (created.status !== 409 && !type.includes('AlreadyExists')) return sesError(created);
      return handlers['get_domain_status']?.(context, { domain });
    },
    async get_domain_status(context, raw) {
      const domain = text((raw as { domain?: unknown } | null)?.domain).toLowerCase();
      const found = await request(
        context,
        'GET',
        `/v2/email/identities/${encodeURIComponent(domain)}`,
      );
      if (found.status !== 200) return sesError(found);
      return domainStatus(domain, found.json);
    },
    async verify_webhook(_context, raw) {
      const message = parseJson(bodyOf(raw as WebhookInput));
      const certUrl = text(message['SigningCertURL'] ?? message['SigningCertUrl']);
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(certUrl);
      } catch {
        return { valid: false };
      }
      if (
        parsedUrl.protocol !== 'https:' ||
        !SNS_HOST.test(parsedUrl.hostname) ||
        !parsedUrl.pathname.endsWith('.pem')
      ) {
        return { valid: false };
      }
      let pem = certificates.get(certUrl);
      if (pem === undefined) {
        try {
          pem = await fetchCertificate(certUrl);
        } catch {
          return adapterError(
            'UNAVAILABLE',
            'The SNS signing certificate could not be read.',
            true,
          );
        }
        certificates.set(certUrl, pem);
      }
      const algorithm = message['SignatureVersion'] === '2' ? 'RSA-SHA256' : 'RSA-SHA1';
      const verifier = createVerify(algorithm);
      verifier.update(snsStringToSign(message), 'utf8');
      let valid: boolean;
      try {
        valid = verifier.verify(pem, text(message['Signature']), 'base64');
      } catch {
        valid = false;
      }
      return { valid, ...(valid ? { event_id: text(message['MessageId']) } : {}) };
    },
    parse_webhook(_context, raw) {
      const message = parseJson(bodyOf(raw as WebhookInput));
      if (message['Type'] === 'SubscriptionConfirmation') {
        return Promise.resolve({
          events: [],
          subscribe_url:
            typeof message['SubscribeURL'] === 'string' ? message['SubscribeURL'] : null,
        });
      }
      if (message['Type'] !== 'Notification') return Promise.resolve({ events: [] });
      const ses = parseJson(text(message['Message']));
      return Promise.resolve({ events: normalizeSesEvent(ses).slice(0, 50) });
    },
  };

  return {
    call(method, context, input) {
      const handler = handlers[method];
      if (!handler) {
        return Promise.resolve(
          adapterError('UNSUPPORTED', `The Amazon SES connector has no method "${method}".`, false),
        );
      }
      return handler(context, input).catch((error: unknown) =>
        adapterError('UNAVAILABLE', error instanceof Error ? error.message : String(error), true),
      );
    },
  };
}
