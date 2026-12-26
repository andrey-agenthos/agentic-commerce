'use server';

import { cookies } from 'next/headers';
import { isTemporary, storefront, type ApiError } from '../../../../lib/api';
import { callerFor } from '../../../../lib/page';
import { chooseOnlyMethod } from '../../../../lib/delivery';
import { internationalPhone, isLocalPhone } from '../../../../lib/phone';
import {
  CallFailed,
  checkPending,
  completeAndConfirm,
  isUndecided,
  paymentCookieName,
  returnUrlFor,
  startPayment,
  type Call,
} from '../../../../lib/payment';
import { changeQuantity } from '../../../../lib/summary';

// The steps of the page (§8.4), each one Storefront operation of F15/F16 (BR-F30-04).

/** A PSP page the browser goes to (§8.5 `redirect`); POST goes as an auto-submitted form. */
export type PaymentAction = { url: string; method: 'GET' | 'POST'; fields: Record<string, string> };

export type StepResult =
  { ok: true; next?: string; payment?: PaymentAction } | { ok: false; errors: ApiError[] };

const notFound: StepResult = { ok: false, errors: [{ code: 'NOT_FOUND', message: '' }] };

async function run(
  environment: string,
  checkoutId: string,
  step: (call: Call) => Promise<StepResult>,
): Promise<StepResult> {
  const caller = await callerFor(environment, checkoutId);
  if (caller === null) return notFound;
  class Failed extends CallFailed {
    constructor(
      readonly errors: ApiError[],
      temporary: boolean,
    ) {
      super(errors[0]?.code ?? 'INTERNAL', temporary);
    }
  }
  try {
    return await step(async (method, path, body) => {
      const result = await storefront<unknown>(caller, method, path, body);
      if (!result.ok) throw new Failed(result.errors, isTemporary(result));
      return result.data as never;
    });
  } catch (error) {
    if (error instanceof Failed) return { ok: false, errors: error.errors };
    throw error;
  }
}

const base = (id: string) => `/checkout/${encodeURIComponent(id)}`;

export async function saveEmail(env: string, id: string, email: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/email`, { email });
    return { ok: true };
  });
}

export type AddressInput = {
  first_name: string;
  last_name: string;
  street_address_1: string;
  city: string;
  postal_code: string;
  country: string;
  phone: string;
};

export async function saveAddress(
  env: string,
  id: string,
  address: AddressInput,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    // MVP: the billing address mirrors the delivery address (F15 BR-F15-14); a separate billing
    // form in the payment section is the follow-up of §8.4.
    const phone = address.phone.trim() === '' ? null : await withCallingCode(call, address);
    await call('POST', `${base(id)}/shipping-address`, {
      address: { ...address, phone },
      billing_same_as_shipping: true,
    });
    await chooseOnlyMethod(call, base(id), phone);
    return { ok: true };
  });
}

/** A local number gets the address country's calling code (F05 `storefront_country.get`). */
async function withCallingCode(call: Call, address: AddressInput): Promise<string> {
  if (!isLocalPhone(address.phone) || !/^[A-Z]{2}$/.test(address.country)) return address.phone;
  const country = await call<{ phone_prefix: string | null }>(
    'GET',
    `/country/${encodeURIComponent(address.country)}`,
    undefined,
  );
  return internationalPhone(address.phone, country.phone_prefix);
}

/** F15 `checkout.set_delivery`; a method that requires a phone takes the delivery address's. */
export async function chooseDelivery(
  env: string,
  id: string,
  optionId: string,
  phone: string | null,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/delivery`, {
      option_id: optionId,
      ...(phone === null || phone === '' ? {} : { phone }),
    });
    return { ok: true };
  });
}

/** F15 `checkout.details_update`: the purchase order number the channel asks for (F15.12). */
export async function savePurchaseOrderNumber(
  env: string,
  id: string,
  value: string,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    const trimmed = value.trim();
    await call('POST', `${base(id)}/details`, {
      purchase_order_number: trimmed === '' ? null : trimmed,
    });
    return { ok: true };
  });
}

/**
 * Starts the payment with the chosen method and completes the checkout (§8.5). With
 * `acceptTerms` the shopper ticked the channel's terms (F15.12 `terms_mode: checkbox_required`):
 * the acceptance is recorded first through `checkout.details_update`, so the TERMS_NOT_ACCEPTED
 * problem is gone before the payment starts and before the return route completes the checkout.
 */
export async function pay(
  env: string,
  id: string,
  paymentMethodId: string,
  version: number,
  acceptTerms = false,
): Promise<StepResult> {
  const caller = await callerFor(env, id);
  const returnUrl = returnUrlFor(caller?.config.publicUrl ?? null, env, id);
  return run(env, id, async (call) => {
    const current = acceptTerms
      ? (await call<{ version: number }>('POST', `${base(id)}/details`, { accept_terms: true }))
          .version
      : version;
    const step = await startPayment(call, {
      checkoutId: id,
      paymentMethodId,
      version: current,
      returnUrl,
    });
    await rememberTransaction(id, step.transactionId, caller?.config.secureCookies ?? false);
    switch (step.kind) {
      case 'complete':
        try {
          return {
            ok: true,
            next: await completeAndConfirm(call, {
              environment: env,
              checkoutId: id,
            }),
          };
        } catch (error) {
          // §8.5: accepted but not final, or the answer got lost; the waiting view takes over
          // (no second Pay).
          if (error instanceof CallFailed && isUndecided(error)) {
            return { ok: true, next: pendingPage(env, id) };
          }
          throw error;
        }
      case 'redirect':
        return { ok: true, payment: { url: step.url, method: step.method, fields: step.fields } };
      case 'failed':
        return { ok: false, errors: [{ code: step.code, message: '' }] };
      case 'unsupported':
        return { ok: false, errors: [{ code: 'PAYMENT_METHOD_UNSUPPORTED', message: '' }] };
    }
  });
}

const pendingPage = (env: string, id: string) =>
  `/${env}/c/${encodeURIComponent(id)}?payment=pending`;

export type PendingResult = { state: 'done'; next: string } | { state: 'waiting' | 'failed' };

/** §8.5 pending: one look at the checkout from the waiting view; `final` after 60 s. */
export async function checkPendingPayment(
  env: string,
  id: string,
  final: boolean,
): Promise<PendingResult> {
  const transactionId = (await cookies()).get(paymentCookieName(id))?.value;
  const result = await run(env, id, async (call) => {
    const check = await checkPending(call, {
      environment: env,
      checkoutId: id,
      final,
      transactionId,
    });
    return check.kind === 'done'
      ? { ok: true, next: check.next }
      : { ok: false, errors: [{ code: check.kind, message: '' }] };
  });
  if (result.ok) return { state: 'done', next: result.next ?? pendingPage(env, id) };
  // A failed read (network, expired session) keeps waiting; the next look tries again.
  return { state: result.errors[0]?.code === 'failed' ? 'failed' : 'waiting' };
}

/** The order of a completed checkout, for the shopper who paid it in this browser (§13). */
export async function openOrder(env: string, id: string): Promise<StepResult> {
  if (!(await cookies()).has(paymentCookieName(id))) return notFound;
  return run(env, id, async (call) => ({
    ok: true,
    next: await completeAndConfirm(call, { environment: env, checkoutId: id }),
  }));
}

/** The started transaction, for the return route (§8.5 "transaction from query/cookie"). */
async function rememberTransaction(id: string, transactionId: string, secure: boolean) {
  (await cookies()).set(paymentCookieName(id), transactionId, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60,
  });
}

// F30.6 order summary: lines, codes and tenders (F15 operations, one per action).

/** One step of a line's quantity (F30.6); the last unit removes the line. */
export async function stepQuantity(
  env: string,
  id: string,
  lineId: string,
  quantity: number,
  delta: 1 | -1,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await changeQuantity(call, id, { id: lineId, quantity }, delta);
    return { ok: true };
  });
}

/** F15 `checkout.lines_delete`. */
export async function removeLine(env: string, id: string, lineId: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/lines/delete`, { line_ids: [lineId] });
    return { ok: true };
  });
}

/** F15 `checkout.gift_decline`: the shopper does not want the free gift of a promotion rule. */
export async function declineGift(env: string, id: string, ruleId: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/gifts/decline`, { promotion_rule_id: ruleId });
    return { ok: true };
  });
}

/** F15 `checkout.acknowledge_price_changes` for every line (§8.4 "Accept new prices"). */
export async function acceptPrices(env: string, id: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/acknowledge-price-changes`, {});
    return { ok: true };
  });
}

/** F15 `checkout.promo_code_add` / `promo_code_remove`. */
export async function promoCode(
  env: string,
  id: string,
  code: string,
  remove: boolean,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/promo-codes${remove ? '/remove' : ''}`, { code: code.trim() });
    return { ok: true };
  });
}

/** F15 `checkout.gift_select`: another gift of the same promotion rule. */
export async function selectGift(
  env: string,
  id: string,
  ruleId: string,
  variantId: string,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/gifts/select`, {
      promotion_rule_id: ruleId,
      variant_id: variantId,
    });
    return { ok: true };
  });
}

/** F15 `checkout.details_update`: the gift message, when the channel offers it; empty clears it. */
export async function saveGiftMessage(env: string, id: string, value: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    const trimmed = value.trim();
    await call('POST', `${base(id)}/details`, { gift_message: trimmed === '' ? null : trimmed });
    return { ok: true };
  });
}

/** F15 `checkout.gift_card_add`; the PIN only when the shopper typed one. */
export async function addGiftCard(
  env: string,
  id: string,
  code: string,
  pin: string,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/gift-cards`, {
      code: code.trim(),
      ...(pin.trim() === '' ? {} : { pin: pin.trim() }),
    });
    return { ok: true };
  });
}

/** F15 `checkout.gift_card_remove` by the card's last four characters. */
export async function removeGiftCard(env: string, id: string, last4: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/gift-cards/remove`, { last4 });
    return { ok: true };
  });
}

/** F15 `checkout.store_credit_set` without an amount: as much as F15 can apply. */
export async function setStoreCredit(env: string, id: string, use: boolean): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/store-credit`, { use });
    return { ok: true };
  });
}

/** F20 `checkout.loyalty_points_apply`: pays part of the order with `points` (F20.9). */
export async function applyPoints(env: string, id: string, points: number): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/loyalty/points`, { points });
    return { ok: true };
  });
}

/** F20 `checkout.loyalty_points_remove`: releases the held points. */
export async function removePoints(env: string, id: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/loyalty/points/remove`, {});
    return { ok: true };
  });
}

/** F20 `checkout.loyalty_reward_apply`: uses a reward, with the free product chosen (BR-F20-32). */
export async function applyReward(
  env: string,
  id: string,
  rewardId: string,
  variantId: string | null,
): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/loyalty/rewards`, {
      reward_id: rewardId,
      ...(variantId === null ? {} : { selected_variant_id: variantId }),
    });
    return { ok: true };
  });
}

/** F20 `checkout.loyalty_reward_remove`: takes the reward off and releases its points. */
export async function removeReward(env: string, id: string, rewardId: string): Promise<StepResult> {
  return run(env, id, async (call) => {
    await call('POST', `${base(id)}/loyalty/rewards/remove`, { reward_id: rewardId });
    return { ok: true };
  });
}
