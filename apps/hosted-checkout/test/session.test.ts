import { describe, expect, it } from 'vitest';
import { keyFor, readConfig } from '../src/lib/config';
import { cookieName, seal, unseal, type PageContext } from '../src/lib/session';

const context: PageContext = {
  checkout_id: 'chk_1',
  customer_token: null,
  visitor_id: 'vis_1',
  session_id: null,
  consent: null,
  return_to: 'https://shop.example.com/cart',
  locale: 'bs',
};

describe('page cookie (F30 §8.3)', () => {
  it('round-trips a sealed context and refuses tampering', () => {
    const sealed = seal('secret', context);
    expect(unseal('secret', sealed)).toEqual(context);
    expect(unseal('other', sealed)).toBeNull();
    const [body] = sealed.split('.');
    expect(unseal('secret', `${body ?? ''}x.${sealed.split('.')[1] ?? ''}`)).toBeNull();
    expect(unseal('secret', undefined)).toBeNull();
    expect(cookieName('chk_1')).toBe('hco_chk_1');
  });
});

describe('configuration', () => {
  it('maps environments to their managed key and serves no other', () => {
    const config = readConfig({
      NODE_ENV: 'test',
      HOSTED_CHECKOUT_KEYS: JSON.stringify({ env_A1: 'pk_test_1' }),
    });
    expect(keyFor(config, 'env_A1')).toBe('pk_test_1');
    expect(keyFor(config, 'env_B2')).toBeNull();
    expect(keyFor(config, '../etc')).toBeNull();
    expect(() => readConfig({ NODE_ENV: 'production' })).toThrow();
  });

  it('calls each environment on its own API host (F04 §9.1), the default for the rest', async () => {
    const { apiUrlFor } = await import('../src/lib/config');
    const config = readConfig({
      NODE_ENV: 'test',
      COMMERCE_API_URL: 'http://api.example/',
      HOSTED_CHECKOUT_API_URLS: JSON.stringify({ env_A1: 'http://shop-a.api.example/' }),
    });
    expect(apiUrlFor(config, 'env_A1')).toBe('http://shop-a.api.example');
    expect(apiUrlFor(config, 'env_B2')).toBe('http://api.example');
  });
});

describe('success URL (§8.6)', () => {
  it('fills the placeholders, encoded', async () => {
    const { renderSuccessUrl } = await import('../src/lib/success-url');
    expect(
      renderSuccessUrl('https://shop.example.com/narudzba/{order_token}?n={order_number}', {
        order_token: 'abc/def',
        order_number: 'BA-1',
      }),
    ).toBe('https://shop.example.com/narudzba/abc%2Fdef?n=BA-1');
  });
});
