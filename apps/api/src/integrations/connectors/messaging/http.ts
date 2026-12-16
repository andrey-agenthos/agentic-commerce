import type { AdapterError } from '@commerce/contracts';
import type { AdapterContext } from '../../adapters.js';

// The network of the messaging connectors (F24.13). Every HTTP call goes through `ConnectorHttp`,
// so tests replace the provider APIs with fakes and never reach SES or Twilio.

export type HttpRequest = {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
};
export type HttpResponse = { status: number; body: string };
export type ConnectorHttp = (request: HttpRequest) => Promise<HttpResponse>;

/** The network: `fetch` with the call's deadline. */
export const fetchHttp: ConnectorHttp = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    ...(request.body === undefined ? {} : { body: request.body }),
    signal: AbortSignal.timeout(Math.max(1, request.timeoutMs)),
  });
  return { status: response.status, body: await response.text() };
};

export const timeoutOf = (context: AdapterContext, now: () => number = Date.now) =>
  Math.max(1, context.deadlineAt - now());

export const adapterError = (
  code: string,
  message: string,
  retryable: boolean,
  extra: Partial<AdapterError> = {},
): { error: AdapterError } => ({ error: { code, message, retryable, ...extra } });

export function parseJson(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** A string field of untyped provider JSON, or the fallback. */
export const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;

export const credential = (context: AdapterContext, key: string): string => {
  const value = context.credentials[key];
  return typeof value === 'string' ? value : '';
};

export const headerOf = (headers: Record<string, string>, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
};

/** The common webhook input of the messaging connectors (F24.5 hands it over). */
export type WebhookInput = {
  headers: Record<string, string>;
  raw_body_base64: string;
  /** The full URL the provider called (Twilio signs it). */
  url?: string;
};
export const bodyOf = (input: WebhookInput) =>
  Buffer.from(input.raw_body_base64, 'base64').toString('utf8');
