import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as openCartLink } from '../src/app/[env]/cart/[channel]/route';
import { GET as openRecovery } from '../src/app/[env]/r/[token]/route';
import { isTemporary, storefront, type Caller } from '../src/lib/api';
import { retryPath } from '../src/lib/link-problem';
import { parseItems } from '../src/lib/permalink';
import { uiMessages } from '../src/lib/ui-messages';

// §13: what the page does while the Storefront API fails, answers something else or is not there.

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ 'accept-language': 'sr-BA,sr;q=0.9' })),
}));

const api = vi.fn<typeof fetch>();
const caller = { config: {}, apiUrl: 'http://api.test', key: 'pk_1', context: null } as Caller;
const answer = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal('fetch', api);
  vi.stubEnv('HOSTED_CHECKOUT_KEYS', '{"env_1":"pk_1"}');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a Storefront call without an answer', () => {
  it.each([
    ['no connection', () => Promise.reject(new TypeError('fetch failed'))],
    ['no answer in time', () => Promise.reject(new DOMException('late', 'TimeoutError'))],
    ['a proxy page', () => Promise.resolve(new Response('<h1>Bad gateway</h1>', { status: 502 }))],
  ])('is a temporary failure: %s', async (_name, fails) => {
    api.mockImplementation(fails);
    const result = await storefront(caller, 'GET', '/checkout/chk_1');
    expect(result).toMatchObject({ ok: false, errors: [{ code: 'SERVICE_UNAVAILABLE' }] });
    expect(isTemporary(result)).toBe(true);
  });

  it('is not one when the API refuses', async () => {
    api.mockImplementation(() => answer(404, { errors: [{ code: 'NOT_FOUND', message: '' }] }));
    expect(isTemporary(await storefront(caller, 'GET', '/checkout/chk_1'))).toBe(false);
  });
});

describe('links that open no checkout', () => {
  const recovery = () =>
    openRecovery(new NextRequest('https://pay.test/env_1/r/tok?voucher=A1'), {
      params: Promise.resolve({ env: 'env_1', token: 'tok' }),
    });
  const cart = () =>
    openCartLink(new NextRequest('https://pay.test/env_1/cart/web?items=var_1:1'), {
      params: Promise.resolve({ env: 'env_1', channel: 'web' }),
    });

  it('say so on a page', async () => {
    api.mockImplementation(() => answer(404, { errors: [{ code: 'NOT_FOUND', message: '' }] }));
    for (const response of [await recovery(), await cart()]) {
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('https://pay.test/env_1/link');
    }
  });

  it('offer another try while the API is away', async () => {
    api.mockRejectedValue(new TypeError('fetch failed'));
    const url = new URL((await recovery()).headers.get('location') ?? '');
    expect(url.pathname).toBe('/env_1/link');
    expect(url.searchParams.get('again')).toBe('/env_1/r/tok?voucher=A1');
  });

  it('do not name an item as unavailable because the API failed while adding it', async () => {
    api.mockImplementation((input) => {
      const url = input as string;
      if (url.includes('/config')) {
        return answer(200, { cart_permalinks_enabled: true, permalink_max_lines: 5 });
      }
      return url.endsWith('/lines') ? answer(500, {}) : answer(200, { id: 'chk_1' });
    });
    expect((await cart()).headers.get('location')).toContain('/env_1/link?again=');
  });

  it('retry only a link of the same environment', () => {
    expect(retryPath('env_1', '/env_1/cart/web?items=a:1')).toBe('/env_1/cart/web?items=a:1');
    for (const other of [
      'https://evil.test/',
      '//evil.test/r/',
      '/env_2/r/tok',
      ['a'],
      undefined,
    ]) {
      expect(retryPath('env_1', other)).toBeNull();
    }
  });

  it('survive a reference that cannot be decoded', () => {
    expect(parseItems('%E0%A4%A:1', 5)).toEqual([{ ref: '%E0%A4%A', quantity: 1 }]);
  });
});

describe('texts without F26', () => {
  it('come from the release in the language of the visitor', async () => {
    api.mockRejectedValue(new TypeError('fetch failed'));
    const ui = await uiMessages(caller, null);
    expect(ui.locale).toBe('sr-BA');
    expect(ui.messages['hosted_checkout.page.try_again']).toBe('Pokušaj ponovo');
    expect(ui.messages['errors.SERVICE_UNAVAILABLE']).toBeDefined();
    expect(Object.keys(ui.messages).some((key) => key.startsWith('campaigns.'))).toBe(false);
  });

  it('fill what the catalog lacks, and its own texts win', async () => {
    api.mockImplementation(() =>
      answer(200, { locale_resolved: 'bs', messages: { 'hosted_checkout.page.title': 'Kasa' } }),
    );
    const { messages } = await uiMessages({ ...caller, key: 'pk_other' }, 'bs');
    expect(messages['hosted_checkout.page.title']).toBe('Kasa');
    expect(messages['hosted_checkout.page.cart']).toBe('Korpa');
  });
});
