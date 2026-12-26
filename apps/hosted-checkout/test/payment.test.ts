import { describe, expect, it } from 'vitest';
import {
  CallFailed,
  checkPending,
  completeAndConfirm,
  declineReasonOf,
  parseDeclineReason,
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
      expect(step).toMatchObject({ kind: 'failed', transactionId: 'txn_1', code });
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
      header_alignment: 'left',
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

describe('failed payment reasons (§8.5)', () => {
  it('groups F16 failure codes and reads the latest failure event', () => {
    expect(declineReasonOf('insufficient_funds')).toBe('funds');
    expect(declineReasonOf('expired_instrument')).toBe('card');
    expect(declineReasonOf('authentication_failed')).toBe('authentication');
    expect(declineReasonOf('canceled_by_customer')).toBe('cancelled');
    expect(declineReasonOf('limit_exceeded')).toBe('limit');
    expect(declineReasonOf('fraud_suspected')).toBe('other');
    expect(declineReasonOf(null)).toBe('other');
    const step = stepOf({
      transaction: {
        id: 'txn_3',
        events: [
          { type: 'charge_action_required', failure_code: null },
          { type: 'charge_failure', failure_code: 'insufficient_funds' },
        ],
      },
      event: { type: 'charge_failure', message: 'declined' },
      action: null,
      pending: false,
    });
    expect(step).toEqual({
      kind: 'failed',
      transactionId: 'txn_3',
      code: 'PAYMENT_FAILED',
      reason: 'funds',
    });
  });

  it('accepts only known reasons from the query', () => {
    expect(parseDeclineReason('card')).toBe('card');
    expect(parseDeclineReason('<script>')).toBe('other');
    expect(parseDeclineReason(['funds'])).toBe('other');
    expect(parseDeclineReason(undefined)).toBe('other');
  });
});

describe('pending payment (§8.5)', () => {
  function fakeCheckout(
    checkout: { status: string; authorize: string; charge: string },
    complete: 'order' | 'PAYMENT_PENDING' | 'CHECKOUT_NOT_FULLY_PAID' | 'CHECKOUT_PRICE_CHANGED',
  ) {
    const paths: string[] = [];
    const call: Call = <T>(method: string, path: string) => {
      paths.push(`${method} ${path}`);
      if (path === '/checkout/chk_1') {
        return Promise.resolve({
          status: checkout.status,
          payment: { authorize_status: checkout.authorize, charge_status: checkout.charge },
        } as T);
      }
      if (path === '/checkout/chk_1/complete') {
        if (complete !== 'order') return Promise.reject(new CallFailed(complete));
        return Promise.resolve({
          order: { token: 'ot_7', number: 'BA-1002' },
          checkout: { channel: { id: 'chn_1' }, locale: 'bs' },
        } as T);
      }
      if (path.startsWith('/hosted-checkout/config')) {
        return Promise.resolve({ confirmation_mode: 'hosted', success_url_template: null } as T);
      }
      return Promise.reject(new Error(`unexpected ${method} ${path}`));
    };
    return { call, paths };
  }
  const input = { environment: 'env_1', checkoutId: 'chk_1' };

  it('only reads the checkout while the payment is not covered', async () => {
    const fake = fakeCheckout({ status: 'active', authorize: 'none', charge: 'none' }, 'order');
    expect(await checkPending(fake.call, { ...input, final: false })).toEqual({ kind: 'waiting' });
    expect(fake.paths).toEqual(['GET /checkout/chk_1']);
  });

  it('completes and confirms once the payment covers the checkout', async () => {
    const fake = fakeCheckout({ status: 'active', authorize: 'none', charge: 'full' }, 'order');
    expect(await checkPending(fake.call, { ...input, final: false })).toEqual({
      kind: 'done',
      next: '/env_1/o/ot_7',
    });
  });

  it('confirms a checkout completed meanwhile (automatic completion)', async () => {
    const fake = fakeCheckout({ status: 'completed', authorize: 'none', charge: 'none' }, 'order');
    expect(await checkPending(fake.call, { ...input, final: false })).toMatchObject({
      kind: 'done',
    });
  });

  it('after 60 s tells a failed payment from one that is still pending', async () => {
    const unpaid = { status: 'active', authorize: 'none', charge: 'none' };
    const failed = fakeCheckout(unpaid, 'CHECKOUT_NOT_FULLY_PAID');
    expect(await checkPending(failed.call, { ...input, final: true })).toEqual({ kind: 'failed' });
    const changed = fakeCheckout(unpaid, 'CHECKOUT_PRICE_CHANGED');
    expect(await checkPending(changed.call, { ...input, final: true })).toEqual({ kind: 'failed' });
    const pending = fakeCheckout(unpaid, 'PAYMENT_PENDING');
    expect(await checkPending(pending.call, { ...input, final: true })).toEqual({
      kind: 'waiting',
    });
  });

  it('asks the gateway once more after 60 s when the return route could not', async () => {
    const monri = fakeMonri('declined');
    const unpaid = fakeCheckout({ status: 'active', authorize: 'none', charge: 'none' }, 'order');
    const call: Call = (method, path, body) =>
      path.startsWith('/payment/')
        ? monri.call(method, path, body)
        : unpaid.call(method, path, body);
    const look = { ...input, final: true, transactionId: 'txn_1' };
    expect(await checkPending(call, look)).toEqual({ kind: 'failed' });
    expect(unpaid.paths).toEqual(['GET /checkout/chk_1']);
    // Cash on delivery has nothing to ask: the completion decides.
    const manual: Call = (method, path, body) =>
      path.startsWith('/payment/')
        ? Promise.reject(new CallFailed('TRANSACTION_NOT_PROCESSABLE'))
        : unpaid.call(method, path, body);
    expect(await checkPending(manual, look)).toMatchObject({ kind: 'done' });
  });
});

describe('an answer that got lost (§13)', () => {
  const lost = () => Promise.reject(new CallFailed('SERVICE_UNAVAILABLE', true));
  const input = { environment: 'env_1', checkoutId: 'chk_1' };
  const order = {
    order: { token: 'ot_7', number: null },
    checkout: { channel: { id: 'chn_1' }, locale: 'bs' },
  };

  it('completes again, and confirms on the order page without the settings', async () => {
    let completions = 0;
    const call: Call = <T>(_method: string, path: string) => {
      if (!path.endsWith('/complete')) return lost();
      completions += 1;
      return completions === 1 ? lost() : Promise.resolve(order as T);
    };
    expect(await completeAndConfirm(call, input)).toBe('/env_1/o/ot_7');
    expect(completions).toBe(2);
  });

  it('keeps the shopper waiting instead of asking for a second payment', async () => {
    const call: Call = <T>(method: string) =>
      method === 'GET'
        ? Promise.resolve({
            status: 'active',
            payment: { authorize_status: 'none', charge_status: 'none' },
          } as T)
        : lost();
    expect(await checkPending(call, { ...input, final: true })).toEqual({ kind: 'waiting' });
  });
});
