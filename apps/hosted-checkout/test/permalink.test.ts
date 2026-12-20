import { describe, expect, it } from 'vitest';
import { CallFailed, type Call } from '../src/lib/payment';
import { openPermalink, parseItems, permalinkKey } from '../src/lib/permalink';

// F30 §8.7 cart permalinks: parsing, the reuse key and opening against a fake Storefront API.

describe('cart permalinks (F30.9)', () => {
  it('parses items and refuses malformed or too long links', () => {
    expect(parseItems('var_a:2,var_b:1', 20)).toEqual([
      { ref: 'var_a', quantity: 2 },
      { ref: 'var_b', quantity: 1 },
    ]);
    expect(parseItems('sku:TIE%20NAVY:2', 20)).toEqual([{ ref: 'sku:TIE NAVY', quantity: 2 }]);
    expect(parseItems('var_a:0', 20)).toBeNull();
    expect(parseItems('var_a', 20)).toBeNull();
    expect(parseItems('var_a:1,var_b:1', 1)).toBeNull();
    expect(parseItems(null, 20)).toBeNull();
  });

  it('keys a link by its lines and code, in any order', () => {
    const a = permalinkKey(
      [
        { ref: 'var_a', quantity: 2 },
        { ref: 'var_b', quantity: 1 },
      ],
      'X',
    );
    const b = permalinkKey(
      [
        { ref: 'var_b', quantity: 1 },
        { ref: 'var_a', quantity: 2 },
      ],
      'X',
    );
    expect(a).toBe(b);
    expect(permalinkKey([{ ref: 'var_a', quantity: 2 }], null)).not.toBe(a);
  });

  it('adds the available lines and the code, and names the skipped ones (AC-F30-13, 14)', async () => {
    const requests: { path: string; body: unknown }[] = [];
    const call: Call = <T>(_method: unknown, path: string, body: unknown) => {
      requests.push({ path, body });
      if (path === '/checkout') return Promise.resolve({ id: 'chk_1' } as T);
      const variant = (body as { lines?: { variant_id: string }[] }).lines?.[0]?.variant_id;
      if (variant === 'var_gone') return Promise.reject(new CallFailed('VARIANT_NOT_AVAILABLE'));
      return Promise.resolve({} as T);
    };
    const opened = await openPermalink(call, {
      channel: 'pl',
      items: [
        { ref: 'var_tie', quantity: 2 },
        { ref: 'var_gone', quantity: 1 },
        { ref: 'sku:PSQ-01', quantity: 1 },
      ],
      code: 'WELCOME10',
      email: 'not-an-email',
      locale: 'bs',
      visitorId: null,
    });
    expect(opened).toEqual({ checkoutId: 'chk_1', added: 1, skipped: ['var_gone', 'sku:PSQ-01'] });
    expect(requests[0]).toEqual({ path: '/checkout', body: { channel: 'pl', locale: 'bs' } });
    expect(requests.map((request) => request.path)).toEqual([
      '/checkout',
      '/checkout/chk_1/lines',
      '/checkout/chk_1/lines',
      '/checkout/chk_1/promo-codes',
    ]);
    expect(requests[3]?.body).toEqual({ code: 'WELCOME10' });
  });
});
