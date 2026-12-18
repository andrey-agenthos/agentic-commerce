import type { Checkout } from '@commerce/contracts';
import { renderSuccessUrl } from './success-url';

// F30 §8.5 payment and §8.6 confirmation, as plain steps over one `call` to the Storefront API,
// so the page, its Server Actions and the return route share them and tests run them against a
// fake gateway.

export type Call = <T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body: unknown,
) => Promise<T>;

/** F16 §9.2 session result, the fields the page reads. */
export type SessionResult = {
  transaction: { id: string };
  event: { type: string; message: string | null } | null;
  action: Record<string, unknown> | null;
  pending: boolean;
};

/** What the page does next with a payment. */
export type PaymentStep =
  | { kind: 'complete'; transactionId: string }
  | {
      kind: 'redirect';
      transactionId: string;
      url: string;
      method: 'GET' | 'POST';
      fields: Record<string, string>;
    }
  | { kind: 'failed'; transactionId: string; code: string }
  | { kind: 'unsupported'; transactionId: string; action: string };

const FAILURES = new Set(['authorization_failure', 'charge_failure', 'authorization_expired']);

/** §8.5 `switch r.action.type`. */
export function stepOf(result: SessionResult): PaymentStep {
  const transactionId = result.transaction.id;
  if (result.event !== null && FAILURES.has(result.event.type)) {
    return { kind: 'failed', transactionId, code: 'PAYMENT_FAILED' };
  }
  const action = result.action;
  const type = typeof action?.['type'] === 'string' ? action['type'] : 'none';
  if (type === 'redirect') {
    const url = action?.['url'];
    const data = (action?.['data'] ?? {}) as Record<string, unknown>;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
      return { kind: 'failed', transactionId, code: 'PAYMENT_ACTION_INVALID' };
    }
    const fields = Object.fromEntries(
      Object.entries((data['fields'] ?? {}) as Record<string, unknown>).map(([key, value]) => [
        key,
        String(value),
      ]),
    );
    return {
      kind: 'redirect',
      transactionId,
      url,
      method: data['method'] === 'POST' ? 'POST' : 'GET',
      fields,
    };
  }
  // Offline methods (`display_info`) complete at once: F15 counts their pending charge (§8.5).
  if (type === 'none' || type === 'display_info') return { kind: 'complete', transactionId };
  // In-page SDKs (Monri Components, 3-DS frames, BLIK push) need their script on the page.
  return { kind: 'unsupported', transactionId, action: type };
}

/** Starts paying the checkout with a method (§8.5 `on Pay`). */
export async function startPayment(
  call: Call,
  input: { checkoutId: string; paymentMethodId: string; version: number; returnUrl: string | null },
): Promise<PaymentStep> {
  const result = await call<SessionResult>('POST', '/payment/transaction-initialize', {
    checkout_id: input.checkoutId,
    payment_method_id: input.paymentMethodId,
    idempotency_key: `hco:${input.checkoutId}:${String(input.version)}:${input.paymentMethodId}`,
    ...(input.returnUrl === null ? {} : { return_url: input.returnUrl }),
  });
  return stepOf(result);
}

/** The shopper is back from the PSP (§8.5 `on GET /c/{id}/return`): F16 asks the gateway. */
export async function continuePayment(
  call: Call,
  input: { checkoutId: string; transactionId: string; data: Record<string, string> },
): Promise<PaymentStep> {
  const result = await call<SessionResult>('POST', '/payment/transaction-process', {
    checkout_id: input.checkoutId,
    transaction_id: input.transactionId,
    data: input.data,
  });
  if (
    result.pending &&
    result.action === null &&
    result.event?.type.endsWith('_success') !== true
  ) {
    return { kind: 'failed', transactionId: input.transactionId, code: 'PAYMENT_PENDING' };
  }
  return stepOf(result);
}

/** §8.5 `complete` and §8.6: the order, then the merchant's thank-you page or the order page. */
export async function completeAndConfirm(
  call: Call,
  input: { environment: string; checkoutId: string; transactionId: string },
): Promise<string> {
  const done = await call<{ order: { token: string; number: string | null }; checkout: Checkout }>(
    'POST',
    `/checkout/${encodeURIComponent(input.checkoutId)}/complete`,
    {},
  );
  const config = await call<{ confirmation_mode: string; success_url_template: string | null }>(
    'GET',
    `/hosted-checkout/config?channel=${encodeURIComponent(done.checkout.channel.id)}`,
    undefined,
  );
  return config.confirmation_mode === 'redirect' && config.success_url_template
    ? renderSuccessUrl(config.success_url_template, {
        order_token: done.order.token,
        order_number: done.order.number ?? '',
        checkout_id: input.checkoutId,
        locale: done.checkout.locale ?? '',
      })
    : `/${input.environment}/o/${done.order.token}`;
}

/** §8.5 return URL on this host; F16 accepts only https, so local http gets none. */
export function returnUrlFor(
  publicUrl: string | null,
  environment: string,
  checkoutId: string,
): string | null {
  if (publicUrl === null || !publicUrl.startsWith('https://')) return null;
  return `${publicUrl.replace(/\/+$/, '')}/${environment}/c/${encodeURIComponent(checkoutId)}/return`;
}

/** The cookie that carries the started transaction to the return route (§8.5 "query/cookie"). */
export const paymentCookieName = (checkoutId: string) => `hcp_${checkoutId}`;
