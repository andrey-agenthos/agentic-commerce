import type { Checkout } from '@commerce/contracts';
import { isTemporary, type ApiError } from './api';
import { renderSuccessUrl } from './success-url';

// F30 §8.5 payment and §8.6 confirmation, as plain steps over one `call` to the Storefront API,
// so the page, its Server Actions and the return route share them and tests run them against a
// fake gateway.

export type Call = <T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body: unknown,
) => Promise<T>;

/** A Storefront call that answered an error; `code` is its first error code. */
export class CallFailed extends Error {
  constructor(
    readonly code: string,
    /** The API failed or was not reached, so what the call did is not known. */
    readonly temporary = false,
  ) {
    super(code);
    this.name = 'CallFailed';
  }
}

export const callFailed = (result: { ok: false; status: number; errors: ApiError[] }) =>
  new CallFailed(result.errors[0]?.code ?? 'INTERNAL', isTemporary(result));

/** F16 §9.2 session result, the fields the page reads. */
export type SessionResult = {
  transaction: { id: string; events?: { type: string; failure_code: string | null }[] };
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
  | { kind: 'failed'; transactionId: string; code: string; reason?: DeclineReason }
  | { kind: 'unsupported'; transactionId: string; action: string };

const FAILURES = new Set(['authorization_failure', 'charge_failure', 'authorization_expired']);

/** The groups of F16 `failure_code` the page explains (§8.5 "Failed and pending results"). */
export const DECLINE_REASONS = [
  'funds',
  'card',
  'authentication',
  'cancelled',
  'limit',
  'other',
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

const REASON_OF_CODE: Record<string, DeclineReason> = {
  insufficient_funds: 'funds',
  expired_instrument: 'card',
  invalid_instrument: 'card',
  authentication_required: 'authentication',
  authentication_failed: 'authentication',
  canceled_by_customer: 'cancelled',
  limit_exceeded: 'limit',
};

/** The group of a failure code; unknown or missing codes are `other`. */
export function declineReasonOf(code: string | null | undefined): DeclineReason {
  return (code ? REASON_OF_CODE[code] : undefined) ?? 'other';
}

/** A reason from the query of the return redirect; anything else is `other`. */
export function parseDeclineReason(value: unknown): DeclineReason {
  return DECLINE_REASONS.find((reason) => reason === value) ?? 'other';
}

/** The failure code of the transaction's latest failure event. */
function failureCodeOf(result: SessionResult): string | null {
  const events = result.transaction.events ?? [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event !== undefined && FAILURES.has(event.type)) return event.failure_code;
  }
  return null;
}

/** §8.5 `switch r.action.type`. */
export function stepOf(result: SessionResult): PaymentStep {
  const transactionId = result.transaction.id;
  if (result.event !== null && FAILURES.has(result.event.type)) {
    return {
      kind: 'failed',
      transactionId,
      code: 'PAYMENT_FAILED',
      reason: declineReasonOf(failureCodeOf(result)),
    };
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
  input: { environment: string; checkoutId: string },
): Promise<string> {
  const done = await completeOnce(call, input.checkoutId).catch((error: unknown) => {
    // Completing twice gives the same order (F15 §8.8), so an answer that got lost is asked again.
    if (error instanceof CallFailed && error.temporary) return completeOnce(call, input.checkoutId);
    throw error;
  });
  const config = await call<{ confirmation_mode: string; success_url_template: string | null }>(
    'GET',
    `/hosted-checkout/config?channel=${encodeURIComponent(done.checkout.channel.id)}`,
    undefined,
  ).catch((error: unknown) => {
    // The order exists: without the settings its own page confirms it.
    if (error instanceof CallFailed) return null;
    throw error;
  });
  return config?.confirmation_mode === 'redirect' && config.success_url_template
    ? renderSuccessUrl(config.success_url_template, {
        order_token: done.order.token,
        order_number: done.order.number ?? '',
        checkout_id: input.checkoutId,
        locale: done.checkout.locale ?? '',
      })
    : `/${input.environment}/o/${done.order.token}`;
}

const completeOnce = (call: Call, checkoutId: string) =>
  call<{ order: { token: string; number: string | null }; checkout: Checkout }>(
    'POST',
    `/checkout/${encodeURIComponent(checkoutId)}/complete`,
    {},
  );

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

/** The payment may have gone through: the shopper waits instead of being asked to pay again. */
export const isUndecided = (error: CallFailed): boolean =>
  error.code === 'PAYMENT_PENDING' || error.temporary;

/** What the waiting view does after one look at the checkout (§8.5 pending). */
export type PendingCheck =
  { kind: 'done'; next: string } | { kind: 'waiting' } | { kind: 'failed' };

type PendingCheckout = {
  status: string;
  payment: { authorize_status: string; charge_status: string };
};

/**
 * §8.5 "Pending": reads the checkout; completes it when it is completed or paid. `final` (after
 * 60 s) asks the gateway for the result once more, in case the return route could not, and tries
 * the completion anyway, so a payment that failed meanwhile is told apart from one that is still
 * pending.
 */
export async function checkPending(
  call: Call,
  input: {
    environment: string;
    checkoutId: string;
    final: boolean;
    /** The payment this browser started, if any. */
    transactionId?: string | undefined;
  },
): Promise<PendingCheck> {
  const checkout = await call<PendingCheckout>(
    'GET',
    `/checkout/${encodeURIComponent(input.checkoutId)}`,
    undefined,
  );
  const paid =
    checkout.status === 'completed' ||
    checkout.payment.authorize_status === 'full' ||
    checkout.payment.charge_status === 'full' ||
    checkout.payment.charge_status === 'overcharged';
  if (!paid && !input.final) return { kind: 'waiting' };
  try {
    if (!paid && input.transactionId !== undefined) {
      const { checkoutId, transactionId } = input;
      const step = await continuePayment(call, { checkoutId, transactionId, data: {} }).catch(
        (error: unknown) => {
          // A payment with nothing to ask for (cash on delivery) is left to the completion.
          if (error instanceof CallFailed && !error.temporary) return null;
          throw error;
        },
      );
      if (step?.kind === 'failed') {
        return { kind: step.code === 'PAYMENT_PENDING' ? 'waiting' : 'failed' };
      }
    }
    const next = await completeAndConfirm(call, {
      environment: input.environment,
      checkoutId: input.checkoutId,
    });
    return { kind: 'done', next };
  } catch (error) {
    if (error instanceof CallFailed && isUndecided(error)) return { kind: 'waiting' };
    // CHECKOUT_NOT_FULLY_PAID (the payment failed meanwhile) and F15 reactions such as a price
    // change send the shopper back to the checkout (§8.5).
    if (error instanceof CallFailed) return { kind: 'failed' };
    throw error;
  }
}
