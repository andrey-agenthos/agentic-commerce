import { describe, expect, it } from 'vitest';
import {
  completeAndConfirm,
  continuePayment,
  returnUrlFor,
  startPayment,
  stepOf,
  type Call,
} from '../src/lib/payment';

// F30 §8.5 against a fake Monri gateway behind the Storefront API: initialize answers the WebPay
// form (F24 §9.9.1 redirect mode), process answers what Monri's status call would.

type Request = { method: string; path: string; body: unknown };

function fakeMonri(outcome: 'approved' | 'declined' | 'pending') {
  const requests: Request[] = [];
  const call: Call = <T>(method: string, path: string, body: unknown) => {
    requests.push({ method, path, body });
    const transaction = { id: 'txn_1' };
    if (path === '/payment/transaction-initialize') {
      return Promise.resolve({
        transaction,
        event: { type: 'charge_action_required', message: null },
        action: {
          type: 'redirect',
          url: 'https://ipgtest.monri.com/v2/form',
          data: {
            method: 'POST',
            fields: { authenticity_token: 'tok', order_number: 'ord-1', amount: 12000 },
          },
        },
        pending: true,
      } as T);
    }
    if (path === '/payment/transaction-process') {
      const event =
        outcome === 'approved'
          ? { type: 'charge_success', message: null }
          : outcome === 'declined'
            ? { type: 'charge_failure', message: 'declined' }
            : null;
      return Promise.resolve({
        transaction,
        event,
        action: null,
        pending: outcome === 'pending',
      } as T);
    }
    if (path === '/checkout/chk_1/complete') {
      return Promise.resolve({
        order: { token: 'ot_9', number: 'BA-1001' },
        checkout: { channel: { id: 'chn_1' }, locale: 'bs' },
      } as T);
    }
    if (path.startsWith('/hosted-checkout/config')) {
      return Promise.resolve({
        confirmation_mode: 'redirect',
        success_url_template: 'https://shop.example.com/narudzba/{order_token}',
      } as T);
    }
    return Promise.reject(new Error(`unexpected ${method} ${path}`));
  };
  return { call, requests };
}

describe('card payment through a PSP redirect (§8.5)', () => {
  it('starts with the return URL on this host and sends the browser to the WebPay form', async () => {
    const monri = fakeMonri('approved');
    const step = await startPayment(monri.call, {
      checkoutId: 'chk_1',
      paymentMethodId: 'pmt_card',
      version: 4,
      returnUrl: returnUrlFor('https://pay.example.com/', 'env_1', 'chk_1'),
    });
    expect(step).toEqual({
      kind: 'redirect',
      transactionId: 'txn_1',
      url: 'https://ipgtest.monri.com/v2/form',
      method: 'POST',
      fields: { authenticity_token: 'tok', order_number: 'ord-1', amount: '12000' },
    });
    expect(monri.requests[0]?.body).toEqual({
      checkout_id: 'chk_1',
      payment_method_id: 'pmt_card',
      idempotency_key: 'hco:chk_1:4:pmt_card',
      return_url: 'https://pay.example.com/env_1/c/chk_1/return',
    });
  });

  it('completes once Monri approves and goes to the merchant thank-you page (§8.6)', async () => {
    const monri = fakeMonri('approved');
    const step = await continuePayment(monri.call, {
      checkoutId: 'chk_1',
      transactionId: 'txn_1',
      data: { order_number: 'ord-1', response_code: '0000' },
    });
    expect(step).toEqual({ kind: 'complete', transactionId: 'txn_1' });
    const next = await completeAndConfirm(monri.call, {
      environment: 'env_1',
      checkoutId: 'chk_1',
      transactionId: 'txn_1',
    });
    expect(next).toBe('https://shop.example.com/narudzba/ot_9');
    expect(monri.requests.map((r) => r.path)).toEqual([
      '/payment/transaction-process',
      '/checkout/chk_1/complete',
      '/hosted-checkout/config?channel=chn_1',
    ]);
    expect(monri.requests[0]?.body).toMatchObject({ data: { response_code: '0000' } });
  });

  it('does not complete a declined or unconfirmed payment', async () => {
    for (const [outcome, code] of [
      ['declined', 'PAYMENT_FAILED'],
      ['pending', 'PAYMENT_PENDING'],
    ] as const) {
      const monri = fakeMonri(outcome);
      const step = await continuePayment(monri.call, {
        checkoutId: 'chk_1',
        transactionId: 'txn_1',
        data: {},
      });
      expect(step).toEqual({ kind: 'failed', transactionId: 'txn_1', code });
      expect(monri.requests.some((r) => r.path.endsWith('/complete'))).toBe(false);
    }
  });
});

describe('payment steps', () => {
  const base = { transaction: { id: 'txn_2' }, pending: false };
  it('completes offline methods at once and refuses non-https PSP URLs and in-page SDKs', () => {
    expect(stepOf({ ...base, event: null, action: { type: 'display_info', data: {} } })).toEqual({
      kind: 'complete',
      transactionId: 'txn_2',
    });
    expect(stepOf({ ...base, event: null, action: null })).toEqual({
      kind: 'complete',
      transactionId: 'txn_2',
    });
    expect(
      stepOf({ ...base, event: null, action: { type: 'redirect', url: 'http://evil.test/' } }),
    ).toMatchObject({ kind: 'failed', code: 'PAYMENT_ACTION_INVALID' });
    expect(stepOf({ ...base, event: null, action: { type: 'sdk', data: {} } })).toEqual({
      kind: 'unsupported',
      transactionId: 'txn_2',
      action: 'sdk',
    });
  });

  it('gives no return URL without an https public origin (F16 accepts https only)', () => {
    expect(returnUrlFor(null, 'env_1', 'chk_1')).toBeNull();
    expect(returnUrlFor('http://localhost:3300', 'env_1', 'chk_1')).toBeNull();
  });
});

describe('theme (§8.8)', () => {
  it('renders colours, corners, the font stack and the logo height as CSS properties', async () => {
    const { themeStyle } = await import('../src/lib/theme');
    const style = themeStyle({
      colors: { background: '#0d0e10', accent: '#d42a2c', accent_text: '#ffffff' },
      font: 'inter',
      corner_style: 'pill',
      logo_asset_id: 'ast_1',
      logo_height_px: 40,
    }) as Record<string, string>;
    expect(style['--hc-background']).toBe('#0d0e10');
    expect(style['--hc-accent']).toBe('#d42a2c');
    expect(style['--hc-radius']).toBe('999px');
    expect(style['--hc-font']).toMatch(/^Inter, system-ui/);
    expect(style['--hc-logo-height']).toBe('40px');
  });
});
