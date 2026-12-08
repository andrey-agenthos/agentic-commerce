import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AdapterContext } from '../adapters.js';
import type {
  ActionInput,
  GetTransactionInput,
  InitializeTransactionInput,
  NormalizedPaymentEvent,
  PaymentConnector,
  ProcessTransactionInput,
  TransactionResult,
} from '../payment-contract.js';

// F24.11 / F16.4 the Monri WebPay connector (F24 §9.9.1). Monri's API reference is only in the
// developer pack it gives contracted merchants; the request and response shapes below follow
// Monri's public SDK and plugin sources and are recorded as assumptions in F24 §9.9.1 ("Assumed
// API"). Every HTTP call goes through `MonriHttp`, so tests replace the network with fixtures.

export type MonriHttpRequest = {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
};
export type MonriHttpResponse = { status: number; body: string };
export type MonriHttp = (request: MonriHttpRequest) => Promise<MonriHttpResponse>;

/** The network: `fetch` with the call's deadline. */
export const fetchHttp: MonriHttp = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    ...(request.body === undefined ? {} : { body: request.body }),
    signal: AbortSignal.timeout(Math.max(1, request.timeoutMs)),
  });
  return { status: response.status, body: await response.text() };
};

export const MONRI_HOSTS = {
  test: 'https://ipgtest.monri.com',
  live: 'https://ipg.monri.com',
} as const;

/** Method types a Monri merchant account can have enabled (F24 §9.9.1 "Methods"). */
export const MONRI_METHOD_TYPES = [
  'card',
  'apple_pay',
  'google_pay',
  'keks_pay',
  'paycek',
] as const;

/**
 * F16 §5.1.2 capabilities of a Monri gateway. Partial capture, partial/multiple refunds and refund
 * windows stay false until Monri's developer pack confirms them (F24 §9.9.1 "Flows"), so F16
 * offers only full-amount actions.
 */
export const MONRI_CAPABILITIES: Record<string, unknown> = {
  authorize: true,
  charge: true,
  partial_capture: false,
  multiple_captures: false,
  capture_exceeding_authorization: false,
  refund: true,
  partial_refund: false,
  multiple_refunds: false,
  void: true,
  partial_void: false,
  incremental_authorization: false,
  tokenization: true,
  off_session: false,
  webhooks: true,
  status_polling: true,
  disputes: { webhooks: false, evidence_api: false, accept_api: false },
  risk_scores: false,
  authorization_validity_hours: 168,
};

const APPROVED = '0000';

type Credentials = { merchantKey: string; authenticityToken: string; shopId: string };

const sha512 = (text: string) => createHash('sha512').update(text, 'utf8').digest('hex');
const sha1 = (text: string) => createHash('sha1').update(text, 'utf8').digest('hex');

function credentialsOf(context: AdapterContext): Credentials | undefined {
  const c = context.credentials;
  const merchantKey = c['merchant_key'];
  const authenticityToken = c['authenticity_token'];
  const shopId = c['shop_id'];
  if (
    typeof merchantKey !== 'string' ||
    typeof authenticityToken !== 'string' ||
    typeof shopId !== 'string'
  ) {
    return undefined;
  }
  return { merchantKey, authenticityToken, shopId };
}

const error = (code: string, message: string, retryable = false, extra: object = {}) => ({
  error: { code, message, retryable, ...extra },
});

const missingCredentials = () =>
  error('AUTH_FAILED', 'The Monri merchant key, authenticity token and shop id are required.');

/** `WP3-v2 {authenticity_token} {timestamp} {digest}`, digest = sha512(key + timestamp + token + body). */
export function wp3Authorization(credentials: Credentials, timestamp: number, body: string) {
  const digest = sha512(
    `${credentials.merchantKey}${String(timestamp)}${credentials.authenticityToken}${body}`,
  );
  return `WP3-v2 ${credentials.authenticityToken} ${String(timestamp)} ${digest}`;
}

/** The digest of the transaction-management XML calls: sha1(key + order_number + amount + currency). */
export function managementDigest(
  merchantKey: string,
  orderNumber: string,
  amountMinor: number,
  currency: string,
) {
  return sha1(`${merchantKey}${orderNumber}${String(amountMinor)}${currency}`);
}

/** The callback digest: sha512(merchant_key + raw body), sent as `Authorization: WP3-callback {digest}`. */
export function callbackDigest(merchantKey: string, rawBody: string): string {
  return sha512(`${merchantKey}${rawBody}`);
}

/** Reads the flat `<tag>value</tag>` children of Monri's transaction XML answers. */
export function readFlatXml(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of xml.matchAll(/<([a-z][a-z0-9-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/gi)) {
    const [, tag, value] = match;
    if (tag !== undefined && value !== undefined && !(tag in out)) out[tag] = value.trim();
  }
  return out;
}

const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Monri minor units back to a decimal string of the currency (2 decimals for BAM and EUR). */
function fromMinor(minor: unknown, decimals = 2): string | null {
  const value = typeof minor === 'string' ? Number(minor) : minor;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  const text = String(value).padStart(decimals + 1, '0');
  return decimals === 0 ? text : `${text.slice(0, -decimals)}.${text.slice(-decimals)}`;
}

/** The ledger family of a Monri `transaction_type`. */
function familyOf(transactionType: string): 'authorization' | 'charge' | 'refund' | 'cancel' {
  switch (transactionType) {
    case 'authorize':
      return 'authorization';
    case 'refund':
      return 'refund';
    case 'void':
      return 'cancel';
    default:
      return 'charge';
  }
}

function methodDetails(result: Record<string, unknown>): Record<string, unknown> {
  const pan = typeof result['masked_pan'] === 'string' ? result['masked_pan'] : '';
  const installments = Number(result['number_of_installments'] ?? 0);
  return {
    type: 'card',
    card: {
      brand: typeof result['cc_type'] === 'string' ? result['cc_type'].toLowerCase() : null,
      last4: pan.length >= 4 ? pan.slice(-4) : null,
      ...(installments > 1 ? { installments } : {}),
    },
  };
}

/** A scalar field of a Monri answer as text ('' when absent or not a scalar). */
const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

const isApproved = (result: Record<string, unknown>) =>
  result['status'] === 'approved' && text(result['response_code']) === APPROVED;

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** A Monri payment result (callback body or `payment_result` of a status answer) as a ledger event. */
export function normalizeMonriResult(
  result: Record<string, unknown>,
  fallbackId: string,
): NormalizedPaymentEvent | undefined {
  const orderNumber = typeof result['order_number'] === 'string' ? result['order_number'] : null;
  if (!orderNumber) return undefined;
  const transactionType =
    typeof result['transaction_type'] === 'string' ? result['transaction_type'] : 'purchase';
  const family = familyOf(transactionType);
  const approved = isApproved(result);
  const declined =
    result['status'] === 'declined' || (result['status'] === 'approved' && !approved);
  const amount = fromMinor(result['amount']);
  const currency = typeof result['currency'] === 'string' ? result['currency'].toUpperCase() : null;
  const pspId = text(result['id']) || null;
  const isPayment = family === 'authorization' || family === 'charge';
  const typeOf = () => {
    if (approved) return `${family}_success` as const;
    if (declined) return `${family}_failure` as const;
    return 'info' as const;
  };
  return {
    id: `${orderNumber}:${pspId ?? fallbackId}`.slice(0, 255),
    type: typeOf(),
    // Payments are matched by the order number (initialize/process use it too); operations by Monri's id.
    psp_reference: isPayment ? orderNumber : (pspId ?? orderNumber),
    merchant_reference: orderNumber,
    amount: amount !== null && currency !== null ? { amount, currency } : null,
    occurred_at: typeof result['created_at'] === 'string' ? result['created_at'] : null,
    message: typeof result['response_message'] === 'string' ? result['response_message'] : null,
    failure_code: approved ? null : 'declined',
    decline_code: text(result['response_code']).slice(0, 255) || null,
    method_details: isPayment ? methodDetails(result) : null,
    raw_type: `${transactionType}:${text(result['status'])}`.slice(0, 128),
  };
}

export type MonriOptions = {
  http?: MonriHttp;
  /** Epoch ms; tests pin it. */
  now?: () => number;
};

/** The Monri `PaymentConnector`. */
export function createMonriConnector(options: MonriOptions = {}): PaymentConnector {
  const http = options.http ?? fetchHttp;
  const now = options.now ?? Date.now;
  const host = (context: AdapterContext) => MONRI_HOSTS[context.mode];
  const timeoutOf = (context: AdapterContext) => Math.max(1, context.deadlineAt - now());

  /** One call; network failures and 5xx are UNAVAILABLE, 401/403 AUTH_FAILED. */
  async function send(
    context: AdapterContext,
    request: Omit<MonriHttpRequest, 'timeoutMs'>,
  ): Promise<{ ok: true; response: MonriHttpResponse } | { ok: false; error: unknown }> {
    let response: MonriHttpResponse;
    try {
      response = await http({ ...request, timeoutMs: timeoutOf(context) });
    } catch (cause) {
      const timeout = cause instanceof Error && cause.name === 'TimeoutError';
      return {
        ok: false,
        error: timeout
          ? error('TIMEOUT', 'Monri did not answer in time.', true)
          : error('UNAVAILABLE', 'Monri could not be reached.', true),
      };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, error: error('AUTH_FAILED', 'Monri rejected the credentials.') };
    }
    if (response.status >= 500) {
      return {
        ok: false,
        error: error('UNAVAILABLE', 'Monri answered with a server error.', true, {
          provider_code: String(response.status),
        }),
      };
    }
    return { ok: true, response };
  }

  /** Signed JSON call of the v2 API (WP3-v2). */
  function v2(
    context: AdapterContext,
    credentials: Credentials,
    method: 'GET' | 'POST',
    path: string,
    payload?: Record<string, unknown>,
    baseUrl = host(context),
  ) {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const timestamp = Math.floor(now() / 1000);
    return send(context, {
      method,
      url: `${baseUrl}${path}`,
      headers: {
        accept: 'application/json',
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        authorization: wp3Authorization(credentials, timestamp, body),
      },
      ...(payload === undefined ? {} : { body }),
    });
  }

  /** `GET /v2/transaction/{order_number}/status` (assumed, F24 §9.9.1). */
  async function status(context: AdapterContext, credentials: Credentials, orderNumber: string) {
    const sent = await v2(
      context,
      credentials,
      'GET',
      `/v2/transaction/${encodeURIComponent(orderNumber)}/status`,
    );
    if (!sent.ok) return sent;
    if (sent.response.status === 404) return { ok: true as const, result: undefined };
    const body = parseJson(sent.response.body);
    if (!body || sent.response.status >= 400) {
      return {
        ok: false as const,
        error: error('PROVIDER_ERROR', 'Monri answered the status check unexpectedly.', false, {
          provider_code: String(sent.response.status),
        }),
      };
    }
    const result = body['payment_result'];
    return {
      ok: true as const,
      result:
        result !== null && typeof result === 'object'
          ? (result as Record<string, unknown>)
          : undefined,
    };
  }

  /** A payment's result in TransactionResult form. */
  function paymentResult(
    action: 'authorize' | 'charge',
    orderNumber: string,
    result: Record<string, unknown> | undefined,
  ): TransactionResult {
    const prefix = action === 'authorize' ? 'authorize' : 'charge';
    if (!result) return { result: `${prefix}_pending`, psp_reference: orderNumber };
    const event = normalizeMonriResult(result, 'status');
    const amount = event?.amount ?? null;
    if (event?.type.endsWith('_success')) {
      return {
        result: `${prefix}_success`,
        psp_reference: orderNumber,
        amount,
        method_details: event.method_details ?? null,
        message: event.message ?? null,
        raw_status: event.raw_type ?? null,
      };
    }
    if (event?.type.endsWith('_failure')) {
      return {
        result: `${prefix}_failure`,
        psp_reference: orderNumber,
        amount,
        failure_code: 'declined',
        decline_code: event.decline_code ?? null,
        message: event.message ?? null,
        raw_status: event.raw_type ?? null,
      };
    }
    return { result: `${prefix}_pending`, psp_reference: orderNumber };
  }

  /** `POST /transactions/{order_number}/{capture|refund|void}.xml` (transaction management). */
  async function manage(
    context: AdapterContext,
    operation: 'capture' | 'refund' | 'void',
    input: ActionInput,
  ): Promise<unknown> {
    const credentials = credentialsOf(context);
    if (!credentials) return missingCredentials();
    const orderNumber = input.merchant_reference;
    const currency = input.amount.currency;
    const body =
      '<?xml version="1.0" encoding="UTF-8"?><transaction>' +
      `<amount>${String(input.amount_minor)}</amount>` +
      `<currency>${escapeXml(currency)}</currency>` +
      `<digest>${managementDigest(credentials.merchantKey, orderNumber, input.amount_minor, currency)}</digest>` +
      `<authenticity-token>${escapeXml(credentials.authenticityToken)}</authenticity-token>` +
      `<order-number>${escapeXml(orderNumber)}</order-number>` +
      '</transaction>';
    const sent = await send(context, {
      method: 'POST',
      url: `${host(context)}/transactions/${encodeURIComponent(orderNumber)}/${operation}.xml`,
      headers: { 'content-type': 'application/xml', accept: 'application/xml' },
      body,
    });
    if (!sent.ok) return sent.error;
    const xml = readFlatXml(sent.response.body);
    const family = operation === 'capture' ? 'charge' : operation === 'void' ? 'cancel' : 'refund';
    if (!xml['status']) {
      return error('PROVIDER_ERROR', 'Monri answered the transaction call unexpectedly.', false, {
        provider_code: String(sent.response.status),
      });
    }
    const approved = xml['status'] === 'approved' && xml['response-code'] === APPROVED;
    const amount = fromMinor(xml['amount'] ?? input.amount_minor);
    return {
      result: approved ? `${family}_success` : `${family}_failure`,
      // Each operation has its own reference, so two captures of one amount never collide.
      psp_reference: xml['id']
        ? `${orderNumber}:${xml['id']}`
        : `${orderNumber}:${input.idempotency_key}`,
      amount: amount === null ? input.amount : { amount, currency },
      message: xml['response-message'] ?? null,
      failure_code: approved ? null : 'declined',
      decline_code: xml['response-code'] ?? null,
      raw_status: xml['status'],
    } satisfies TransactionResult;
  }

  return {
    async test_connection(context) {
      const credentials = credentialsOf(context);
      if (!credentials) return missingCredentials();
      const probe = `probe-${randomUUID()}`;
      const path = `/v2/transaction/${probe}/status`;
      const own = await v2(context, credentials, 'GET', path);
      if (!own.ok) {
        const code = (own.error as { error: { code: string } }).error.code;
        if (code !== 'AUTH_FAILED') return own.error;
        // Rejected here: accepted by the other Monri environment means the mode is wrong (BR-F16-01).
        const other = context.mode === 'test' ? MONRI_HOSTS.live : MONRI_HOSTS.test;
        const elsewhere = await v2(context, credentials, 'GET', path, undefined, other);
        if (elsewhere.ok) {
          return error(
            'MODE_MISMATCH',
            context.mode === 'test'
              ? 'These are live Monri credentials; test mode needs test credentials.'
              : 'These are test Monri credentials; live mode needs live credentials.',
          );
        }
        return own.error;
      }
      return {
        ok: true,
        account: {
          id: credentials.shopId,
          name: credentials.shopId,
          environment: context.mode === 'test' ? 'sandbox' : 'production',
        },
        warnings: [],
      };
    },

    async health_check(context) {
      const started = now();
      const result = await this.test_connection(context);
      if (result !== null && typeof result === 'object' && 'error' in result) return result;
      return { ok: true, latency_ms: now() - started };
    },

    initialize_gateway_session(context, input) {
      const credentials = credentialsOf(context);
      if (!credentials) return Promise.resolve(missingCredentials());
      const mode = context.settings['mode'] === 'redirect' ? 'redirect' : 'components';
      return Promise.resolve({
        client_config: {
          provider: 'monri',
          integration: mode,
          authenticity_token: credentials.authenticityToken,
          script_url: `${host(context)}/dist/components.js`,
          currency: input.currency,
          locale: input.locale ?? null,
        },
      });
    },

    async initialize_transaction(context, input: InitializeTransactionInput) {
      const credentials = credentialsOf(context);
      if (!credentials) return missingCredentials();
      const orderNumber = input.merchant_reference;
      const transactionType = input.action === 'authorize' ? 'authorize' : 'purchase';
      const prefix = input.action === 'authorize' ? 'authorize' : 'charge';
      const installments = Number(input.payment_data?.['installments'] ?? 0);
      const language = (input.locale ?? 'bs').slice(0, 2);
      const orderInfo = `Order ${orderNumber}`.slice(0, 100);
      if (context.settings['mode'] === 'redirect') {
        // WebPay Redirect (fallback): the shopper posts this form to Monri; nothing is sent from here.
        const fields: Record<string, string> = {
          authenticity_token: credentials.authenticityToken,
          order_number: orderNumber,
          order_info: orderInfo,
          amount: String(input.amount_minor),
          currency: input.amount.currency,
          transaction_type: transactionType,
          language,
          digest: sha512(
            `${credentials.merchantKey}${orderNumber}${String(input.amount_minor)}${input.amount.currency}`,
          ),
          ...(input.customer?.email ? { ch_email: input.customer.email } : {}),
          ...(input.return_urls?.success
            ? { success_url_override: input.return_urls.success }
            : {}),
          ...(input.return_urls?.cancel ? { cancel_url_override: input.return_urls.cancel } : {}),
          ...(installments > 1 ? { number_of_installments: String(installments) } : {}),
        };
        return {
          result: `${prefix}_action_required`,
          psp_reference: orderNumber,
          amount: input.amount,
          action: {
            type: 'redirect',
            url: `${host(context)}/v2/form`,
            data: { method: 'POST', fields },
          },
          data: { provider: 'monri', integration: 'redirect' },
        } satisfies TransactionResult;
      }
      const sent = await v2(context, credentials, 'POST', '/v2/payment/new', {
        amount: input.amount_minor,
        order_number: orderNumber,
        currency: input.amount.currency,
        transaction_type: transactionType,
        order_info: orderInfo,
        language,
        scenario: 'charge',
        ...(installments > 1 ? { number_of_installments: installments } : {}),
      });
      if (!sent.ok) return sent.error;
      const body = parseJson(sent.response.body);
      const clientSecret = body?.['client_secret'];
      if (!body || body['status'] !== 'approved' || typeof clientSecret !== 'string') {
        return error('PROVIDER_ERROR', 'Monri did not create the payment.', false, {
          provider_code: String(sent.response.status),
        });
      }
      const client = {
        provider: 'monri',
        integration: 'components',
        authenticity_token: credentials.authenticityToken,
        client_secret: clientSecret,
        script_url: `${host(context)}/dist/components.js`,
      };
      return {
        result: `${prefix}_action_required`,
        psp_reference: orderNumber,
        amount: input.amount,
        action: { type: 'sdk', data: client },
        data: client,
      } satisfies TransactionResult;
    },

    async process_transaction(context, input: ProcessTransactionInput) {
      // The shopper's Components result or redirect query is never trusted: Monri is asked.
      const credentials = credentialsOf(context);
      if (!credentials) return missingCredentials();
      const checked = await status(context, credentials, input.merchant_reference);
      if (!checked.ok) return checked.error;
      return paymentResult(input.action, input.merchant_reference, checked.result);
    },

    capture: (context, input) => manage(context, 'capture', input),
    refund: (context, input) => manage(context, 'refund', input),
    cancel: (context, input) => manage(context, 'void', input),

    async get_transaction(context, input: GetTransactionInput) {
      const credentials = credentialsOf(context);
      if (!credentials) return missingCredentials();
      const checked = await status(context, credentials, input.merchant_reference);
      if (!checked.ok) return checked.error;
      if (!checked.result) return { status: 'not_found', events: [] };
      const event = normalizeMonriResult(checked.result, 'status');
      return {
        status: (text(checked.result['status']) || 'unknown').slice(0, 128),
        events: event && event.type !== 'info' ? [event] : [],
      };
    },

    verify_webhook(context, input) {
      const credentials = credentialsOf(context);
      if (!credentials) return Promise.resolve({ valid: false });
      const header = input.headers['authorization'] ?? input.headers['http_authorization'] ?? '';
      const match = /^WP3-callback\s+([0-9a-f]{128})$/i.exec(header.trim());
      if (!match?.[1]) return Promise.resolve({ valid: false });
      const raw = Buffer.from(input.raw_body_base64, 'base64').toString('utf8');
      const expected = Buffer.from(callbackDigest(credentials.merchantKey, raw), 'hex');
      const given = Buffer.from(match[1].toLowerCase(), 'hex');
      return Promise.resolve({
        valid: expected.length === given.length && timingSafeEqual(expected, given),
      });
    },

    parse_webhook(_context, input) {
      const raw = Buffer.from(input.raw_body_base64, 'base64').toString('utf8');
      const body = parseJson(raw);
      const fallback = createHash('sha256').update(raw).digest('hex');
      const event = body ? normalizeMonriResult(body, fallback) : undefined;
      return Promise.resolve({ events: event ? [event] : [] });
    },
  };
}
