import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../src/app/[env]/r/[token]/route';

const storefront = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api', () => ({ storefront, isTemporary: () => false }));
vi.mock('../src/lib/caller', () => ({ keyCaller: () => ({}) }));

const open = (query: string) =>
  GET(new NextRequest(`https://pay.example.test/shop/r/tok${query}`), {
    params: Promise.resolve({ env: 'shop', token: 'tok' }),
  });

describe('the cart recovery link (AC-F19-97, F15 §8.11)', () => {
  beforeEach(() => {
    storefront.mockReset();
    storefront.mockResolvedValue({ ok: true, data: { checkout: { id: 'chk_1' } } });
  });

  it('hands the code of the link to the cart', async () => {
    const response = await open('?voucher=CART-ABC123');
    expect(storefront.mock.calls[0]?.[3]).toEqual({ token: 'tok', voucher_code: 'CART-ABC123' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://pay.example.test/shop/c/chk_1');
  });

  it('opens the cart without a code when the link has none or a mangled one', async () => {
    await open('');
    await open(`?voucher=${'X'.repeat(65)}`);
    expect(storefront.mock.calls.map((call) => call[3] as unknown)).toEqual([
      { token: 'tok' },
      { token: 'tok' },
    ]);
  });
});
