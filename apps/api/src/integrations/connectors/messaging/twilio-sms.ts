import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Adapter, AdapterContext } from '../../adapters.js';
import { SendSmsInputSchema, type MessagingEvent } from '../../messaging-contract.js';
import {
  adapterError,
  bodyOf,
  credential,
  fetchHttp,
  text,
  headerOf,
  parseJson,
  timeoutOf,
  type ConnectorHttp,
  type WebhookInput,
} from './http.js';

// F24.13 the Twilio SMS connector (F24 §9.9 `twilio_sms`): Messages API sends (number, alphanumeric
// sender or messaging service), Lookup v2, status callbacks and inbound messages (STOP/START/HELP
// keywords, BR-F19-79) verified with `X-Twilio-Signature`.

const API = 'https://api.twilio.com/2010-04-01';
const LOOKUP = 'https://lookups.twilio.com/v2';
const ACCEPTED = new Set(['accepted', 'queued', 'scheduled', 'sending', 'sent']);

/** Twilio error codes (https://www.twilio.com/docs/api/errors) → F24 §9.6.5 SMS errors. */
const ERROR_CODES: Record<number, string> = {
  21211: 'RECIPIENT_INVALID',
  21614: 'RECIPIENT_INVALID',
  21610: 'OPTED_OUT',
  21408: 'COUNTRY_BLOCKED',
  21612: 'COUNTRY_BLOCKED',
  21212: 'SENDER_NOT_ALLOWED',
  21606: 'SENDER_NOT_ALLOWED',
  21659: 'SENDER_NOT_ALLOWED',
};

/** Twilio's default opt-out keywords (Advanced Opt-Out off). */
const KEYWORDS: Record<string, 'STOP' | 'START' | 'HELP'> = {
  STOP: 'STOP',
  STOPALL: 'STOP',
  UNSUBSCRIBE: 'STOP',
  CANCEL: 'STOP',
  END: 'STOP',
  QUIT: 'STOP',
  START: 'START',
  YES: 'START',
  UNSTOP: 'START',
  HELP: 'HELP',
  INFO: 'HELP',
};

function twilioError(status: number, json: Record<string, unknown>) {
  const code = Number(json['code'] ?? 0);
  const message = text(json['message'], `HTTP ${String(status)}`);
  const extra = { provider_code: code ? String(code) : String(status) };
  if (status === 401 || code === 20003) return adapterError('AUTH_FAILED', message, false, extra);
  if (status === 429 || code === 20429) return adapterError('RATE_LIMITED', message, true, extra);
  if (status >= 500) return adapterError('UNAVAILABLE', message, true, extra);
  const mapped = ERROR_CODES[code];
  if (mapped) return adapterError(mapped, message, false, extra);
  if (status === 404) return adapterError('NOT_FOUND', message, false, extra);
  return adapterError('PROVIDER_ERROR', message, false, extra);
}

/** The `X-Twilio-Signature` of a request: HMAC-SHA1 over the URL and the sorted form fields. */
export function twilioSignature(
  authToken: string,
  url: string,
  params: Iterable<[string, string]>,
): string {
  const data = [...params]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .reduce((text, [key, value]) => text + key + value, url);
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export type TwilioOptions = { http?: ConnectorHttp; now?: () => number };

export function createTwilioSmsAdapter(options: TwilioOptions = {}): Adapter {
  const http = options.http ?? fetchHttp;
  const now = options.now ?? Date.now;

  async function request(
    context: AdapterContext,
    method: 'GET' | 'POST',
    url: string,
    form?: Record<string, string>,
  ) {
    const auth = Buffer.from(
      `${credential(context, 'account_sid')}:${credential(context, 'auth_token')}`,
    ).toString('base64');
    const response = await http({
      method,
      url,
      headers: {
        authorization: `Basic ${auth}`,
        accept: 'application/json',
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
      timeoutMs: timeoutOf(context, now),
    });
    return { status: response.status, json: parseJson(response.body) };
  }

  const accountUrl = (context: AdapterContext) =>
    `${API}/Accounts/${encodeURIComponent(credential(context, 'account_sid'))}`;

  const handlers: Record<string, (context: AdapterContext, input: unknown) => Promise<unknown>> = {
    async test_connection(context) {
      const found = await request(context, 'GET', `${accountUrl(context)}.json`);
      if (found.status !== 200) return twilioError(found.status, found.json);
      const trial = found.json['type'] === 'Trial';
      return {
        ok: true,
        account: {
          id: text(found.json['sid'], credential(context, 'account_sid')),
          name: text(found.json['friendly_name'], 'Twilio'),
          environment: trial ? 'sandbox' : 'production',
        },
        warnings: [
          ...(trial ? ['twilio_trial'] : []),
          ...(found.json['status'] !== undefined && found.json['status'] !== 'active'
            ? ['account_not_active']
            : []),
        ],
      };
    },
    async health_check(context) {
      const found = await request(context, 'GET', `${accountUrl(context)}.json`);
      if (found.status !== 200) return twilioError(found.status, found.json);
      return { ok: found.json['status'] === undefined || found.json['status'] === 'active' };
    },
    async send_sms(context, raw) {
      const parsed = SendSmsInputSchema.safeParse(raw);
      if (!parsed.success) return adapterError('INVALID_REQUEST', parsed.error.message, false);
      const input = parsed.data;
      const from =
        'messaging_service_id' in input.from
          ? { MessagingServiceSid: input.from.messaging_service_id }
          : { From: 'number' in input.from ? input.from.number : input.from.sender_id };
      const sent = await request(context, 'POST', `${accountUrl(context)}/Messages.json`, {
        ...from,
        To: input.to,
        Body: input.body,
        ...(input.validity_seconds ? { ValidityPeriod: String(input.validity_seconds) } : {}),
        ...(input.status_callback_url ? { StatusCallback: input.status_callback_url } : {}),
      });
      if (sent.status !== 200 && sent.status !== 201) return twilioError(sent.status, sent.json);
      return {
        provider_message_id: text(sent.json['sid']),
        segments: Number(sent.json['num_segments'] ?? 1) || 1,
        accepted: ACCEPTED.has(text(sent.json['status'], 'queued')),
      };
    },
    async lookup_number(context, raw) {
      const phone = text((raw as { phone?: unknown } | null)?.phone);
      const found = await request(
        context,
        'GET',
        `${LOOKUP}/PhoneNumbers/${encodeURIComponent(phone)}?Fields=line_type_intelligence`,
      );
      if (found.status !== 200) return twilioError(found.status, found.json);
      const line = (found.json['line_type_intelligence'] ?? {}) as {
        type?: string;
        carrier_name?: string;
      };
      const type =
        line.type === 'mobile'
          ? 'mobile'
          : line.type === 'landline'
            ? 'landline'
            : line.type === 'nonFixedVoip' || line.type === 'fixedVoip'
              ? 'voip'
              : 'unknown';
      return {
        valid: found.json['valid'] === true,
        type,
        country: typeof found.json['country_code'] === 'string' ? found.json['country_code'] : null,
        carrier: line.carrier_name ?? null,
      };
    },
    verify_webhook(context, raw) {
      const input = raw as WebhookInput;
      const signature = headerOf(input.headers, 'x-twilio-signature');
      if (!signature || !input.url) return Promise.resolve({ valid: false });
      const params = new URLSearchParams(bodyOf(input));
      const expected = twilioSignature(credential(context, 'auth_token'), input.url, params);
      const a = Buffer.from(expected);
      const b = Buffer.from(signature);
      const valid = a.length === b.length && timingSafeEqual(a, b);
      const sid = params.get('MessageSid') ?? params.get('SmsSid') ?? '';
      const status = params.get('MessageStatus') ?? 'inbound';
      return Promise.resolve({ valid, ...(valid ? { event_id: `${sid}:${status}` } : {}) });
    },
    parse_webhook(_context, raw) {
      const params = new URLSearchParams(bodyOf(raw as WebhookInput));
      const sid = params.get('MessageSid') ?? params.get('SmsSid');
      const occurred = new Date(now()).toISOString();
      const status = params.get('MessageStatus') ?? params.get('SmsStatus');
      const events: MessagingEvent[] = [];
      if (status === 'received' || (status === null && params.has('Body'))) {
        const body = (params.get('Body') ?? '').slice(0, 1600);
        const keyword = KEYWORDS[body.trim().toUpperCase()] ?? null;
        events.push({
          type: 'sms.inbound',
          provider_message_id: sid,
          provider_event_id: sid ? `${sid}:inbound` : null,
          recipient: params.get('To'),
          occurred_at: occurred,
          from: params.get('From'),
          to: params.get('To'),
          body,
          keyword,
        });
      } else if (status === 'delivered' || status === 'failed' || status === 'undelivered') {
        events.push({
          type: `message.${status}`,
          provider_message_id: sid,
          provider_event_id: sid ? `${sid}:${status}` : null,
          recipient: params.get('To'),
          occurred_at: occurred,
          code: params.get('ErrorCode'),
        });
      }
      return Promise.resolve({ events });
    },
  };

  return {
    call(method, context, input) {
      const handler = handlers[method];
      if (!handler) {
        return Promise.resolve(
          adapterError('UNSUPPORTED', `The Twilio SMS connector has no method "${method}".`, false),
        );
      }
      return handler(context, input).catch((error: unknown) =>
        adapterError('UNAVAILABLE', error instanceof Error ? error.message : String(error), true),
      );
    },
  };
}
