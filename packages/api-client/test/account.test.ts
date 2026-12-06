import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  accountApi,
  isStepUpRequired,
  ApiRequestError,
  securityEventsInfiniteOptions,
  signInApi,
} from '../src/index.js';

type Call = { url: string; init: RequestInit };

function recorder(answers: unknown[]) {
  const calls: Call[] = [];
  const fetchFn = (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: url instanceof Request ? url.url : String(url), init: init ?? {} });
    const body = answers.shift();
    return Promise.resolve(new Response(JSON.stringify(body)));
  };
  return { fetchFn, calls };
}

describe('account operations', () => {
  it('sends the CSRF token on writes only', async () => {
    const { fetchFn, calls } = recorder([{ ok: true }]);
    await accountApi.removePassword({
      baseUrl: '',
      fetch: fetchFn,
      csrfToken: () => 'csrf_1',
    });
    expect(new Headers(calls[0]?.init.headers).get('X-CSRF-Token')).toBe('csrf_1');
  });

  it('pages the security events by cursor', async () => {
    const event = {
      id: 'e1',
      type: 'sign_in',
      severity: 'info',
      outcome: 'success',
      occurred_at: '2026-01-01T00:00:00.000Z',
      auth_method: 'password',
      ip_masked: '1.2.3.0',
      country: null,
      city: null,
      browser: null,
      details: {},
    };
    const { fetchFn, calls } = recorder([
      { items: [event], next_cursor: 'c2' },
      { items: [{ ...event, id: 'e2' }], next_cursor: null },
    ]);
    const options = securityEventsInfiniteOptions({ baseUrl: '', fetch: fetchFn }, { first: 1 });
    const client = new QueryClient();
    const first = await client.infiniteQuery({ ...options, pages: 2 });
    expect(first.pages.map((page) => page.items[0]?.id)).toEqual(['e1', 'e2']);
    expect(calls[1]?.url).toContain('after=c2');
  });

  it('posts a second-factor check with the token', async () => {
    const { fetchFn, calls } = recorder([{ status: 'signed_in' }]);
    await signInApi.mfaVerify(
      { baseUrl: '', fetch: fetchFn },
      { mfa_token: 'm', method: 'totp', code: '123456' },
    );
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      mfa_token: 'm',
      method: 'totp',
      code: '123456',
    });
  });

  it('recognises the step-up error', () => {
    const error = new ApiRequestError(
      403,
      {
        errors: [{ code: 'STEP_UP_REQUIRED', message: 'x', details: { methods: ['password'] } }],
        request_id: 'r',
      } as never,
      null,
    );
    expect(isStepUpRequired(error)).toBe(true);
    expect(error.details).toEqual({ methods: ['password'] });
    expect(isStepUpRequired(new Error('x'))).toBe(false);
  });
});
