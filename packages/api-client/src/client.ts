import {
  ORG_HOST_ENV_BASE_PATH,
  SURFACE_BASE_PATH,
  type ErrorBody,
  type Operation,
} from '@commerce/contracts';
import type { z } from 'zod';

export type ApiClientOptions = {
  /** Origin of the organization host, no trailing slash; empty for same-origin (dev proxy). */
  baseUrl: string;
  /** Environment for Admin operations (`env_…`), sent as `X-Environment` (the SPA lives on the org host). */
  environmentId?: string | undefined;
  /** Organization (`org_…` or slug) for organization operations, sent as `X-Organization` (F02.4). */
  organization?: string | undefined;
  /** Extra headers, such as the session credential. */
  headers?: Readonly<Record<string, string>> | undefined;
  /** The CSRF token of the dashboard session, read on every write as `X-CSRF-Token` (06 AU-13). */
  csrfToken?: (() => string | undefined) | undefined;
  fetch?: typeof fetch | undefined;
};

/** A non-2xx answer, with the error envelope (01 §11) when the server sent one. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: ErrorBody | null;
  readonly requestId: string | null;

  constructor(status: number, body: ErrorBody | null, requestId: string | null) {
    super(body?.errors[0]?.message ?? `HTTP ${String(status)}`);
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }

  get code(): string | null {
    return this.body?.errors[0]?.code ?? null;
  }

  /** The `details` of the first error, when the server sent an object. */
  get details(): Record<string, unknown> | null {
    const details = this.body?.errors[0]?.details;
    return details && typeof details === 'object' ? details : null;
  }
}

/** True for the 403 that asks the user to confirm their identity again (F01 §8.13). */
export function isStepUpRequired(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && error.code === 'STEP_UP_REQUIRED';
}

function basePath(operation: Operation): string {
  return operation.surface === 'admin'
    ? ORG_HOST_ENV_BASE_PATH
    : SURFACE_BASE_PATH[operation.surface];
}

function buildUrl(operation: Operation, input: Record<string, unknown>, baseUrl: string) {
  const used = new Set<string>();
  const path = operation.http.path.replace(/\{([a-z0-9_]+)\}/g, (_match, key: string) => {
    used.add(key);
    return encodeURIComponent(String(input[key]));
  });
  const rest = Object.entries(input).filter(
    ([key, value]) => !used.has(key) && value !== undefined,
  );
  return { url: `${baseUrl}${basePath(operation)}${path}`, rest: Object.fromEntries(rest) };
}

/**
 * A GET input as query text: `filter` and `sort` are JSON there (F04 §9.3.3). A list of plain
 * values stays comma-separated.
 */
function queryText(value: unknown): string {
  const nested = (item: unknown) => typeof item === 'object' && item !== null;
  return nested(value) && (!Array.isArray(value) || value.some(nested))
    ? JSON.stringify(value)
    : String(value);
}

/** Calls one operation of the registry and parses the answer with its output schema. */
export async function callOperation<O extends Operation>(
  options: ApiClientOptions,
  operation: O,
  input: z.input<O['input']>,
  init: { signal?: AbortSignal | undefined } = {},
): Promise<z.output<O['output']>> {
  const parsedInput = operation.input.parse(input);
  const { url, rest } = buildUrl(operation, parsedInput, options.baseUrl);
  const isRead = operation.http.method === 'GET';
  const query = isRead
    ? `?${new URLSearchParams(
        Object.entries(rest).map(([k, v]): [string, string] => [k, queryText(v)]),
      ).toString()}`
    : '';
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
  if (operation.surface === 'admin' && options.environmentId) {
    headers['X-Environment'] = options.environmentId;
  }
  if (operation.surface === 'org' && options.organization) {
    headers['X-Organization'] = options.organization;
  }
  if (!isRead) {
    headers['content-type'] = 'application/json';
    const csrf = options.csrfToken?.();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const send = options.fetch ?? fetch;
  const response = await send(query === '?' ? url : `${url}${query}`, {
    method: operation.http.method,
    headers,
    credentials: 'include',
    ...(isRead ? {} : { body: JSON.stringify(rest) }),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  const requestId = response.headers.get('x-request-id');
  const text = await response.text();
  const json: unknown = text === '' ? null : JSON.parse(text);
  if (!response.ok) {
    const body = json as ErrorBody | null;
    throw new ApiRequestError(response.status, body, requestId ?? body?.request_id ?? null);
  }
  return operation.output.parse(json) as z.output<O['output']>;
}
