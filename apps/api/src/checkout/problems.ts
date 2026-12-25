import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import type { schema } from '@commerce/db';

// F15 §8.6 checkout problems: machine codes with a severity and a default text. The text is an F26
// message (`checkout.problem.<CODE>`); the checkout stores the key (01 §17.5) and the API returns
// the key and its English source until the F26 runtime renders the checkout locale.

export type StoredProblem = schema.CheckoutProblem;

type ProblemDefinition = {
  severity: StoredProblem['severity'];
  scope: StoredProblem['scope'];
  message: MessageDescriptor;
};

const problem = (
  severity: StoredProblem['severity'],
  scope: StoredProblem['scope'],
  message: MessageDescriptor,
): ProblemDefinition => ({ severity, scope, message });

export const PROBLEMS = {
  EMPTY_CHECKOUT: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.EMPTY_CHECKOUT',
      source: 'Your cart is empty.',
      description: 'Checkout problem EMPTY_CHECKOUT: the cart has no lines (gifts do not count).',
      ui_element: 'message',
    }),
  ),
  EMAIL_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.EMAIL_REQUIRED',
      source: 'Enter an email address to continue.',
      description: 'Checkout problem EMAIL_REQUIRED: the checkout has no email and no customer.',
      ui_element: 'message',
    }),
  ),
  VARIANT_NOT_AVAILABLE: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.VARIANT_NOT_AVAILABLE',
      source: 'This product is no longer available.',
      description:
        'Checkout problem VARIANT_NOT_AVAILABLE: a line whose product was unpublished, archived, unlisted or lost its price.',
      ui_element: 'message',
    }),
  ),
  EARLY_ACCESS_REQUIRED: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.EARLY_ACCESS_REQUIRED',
      source: 'This product is only for members of a loyalty tier until it goes on sale.',
      description:
        'Checkout problem EARLY_ACCESS_REQUIRED: a line on early sale for a loyalty tier the shopper does not have (or no longer has).',
      ui_element: 'message',
    }),
  ),
  VARIANT_DELETED: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.VARIANT_DELETED',
      source: 'This product was removed from the store.',
      description: 'Checkout problem VARIANT_DELETED: the variant of a line was deleted.',
      ui_element: 'message',
    }),
  ),
  QUANTITY_LIMIT_EXCEEDED: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.QUANTITY_LIMIT_EXCEEDED',
      source: 'This quantity is above the limit for this product.',
      description:
        'Checkout problem QUANTITY_LIMIT_EXCEEDED: a line quantity is above a limit that was lowered after it was added.',
      ui_element: 'message',
    }),
  ),
  PRICE_UNAVAILABLE: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.PRICE_UNAVAILABLE',
      source: 'The price of this product cannot be determined right now.',
      description: 'Checkout problem PRICE_UNAVAILABLE: no price could be found for a line.',
      ui_element: 'message',
    }),
  ),
  PRICE_CHANGED: problem(
    'warning',
    'line',
    defineMessage({
      key: 'checkout.problem.PRICE_CHANGED',
      source: 'The price of this product has changed since you added it.',
      description:
        'Checkout problem PRICE_CHANGED: the unit price of a line moved since the shopper added or last acknowledged it (details.old_unit_price, details.new_unit_price). Blocking when the channel requires acknowledgement.',
      ui_element: 'message',
    }),
  ),
  SHIPPING_ADDRESS_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.SHIPPING_ADDRESS_REQUIRED',
      source: 'Enter a shipping address.',
      description:
        'Checkout problem SHIPPING_ADDRESS_REQUIRED: the cart has products to ship and no shipping address.',
      ui_element: 'message',
    }),
  ),
  SHIPPING_ADDRESS_INCOMPLETE: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.SHIPPING_ADDRESS_INCOMPLETE',
      source: 'Complete the shipping address.',
      description:
        'Checkout problem SHIPPING_ADDRESS_INCOMPLETE: the shipping address is partial (from an express wallet).',
      ui_element: 'message',
    }),
  ),
  BILLING_ADDRESS_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.BILLING_ADDRESS_REQUIRED',
      source: 'Enter a billing address.',
      description:
        'Checkout problem BILLING_ADDRESS_REQUIRED: the channel requires a billing address and none is set.',
      ui_element: 'message',
    }),
  ),
  PHONE_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.PHONE_REQUIRED',
      source: 'Enter a phone number.',
      description:
        'Checkout problem PHONE_REQUIRED: the channel requires a phone number on the shipping address.',
      ui_element: 'message',
    }),
  ),
  COUNTRY_NOT_SERVED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.COUNTRY_NOT_SERVED',
      source: 'We do not ship to this country.',
      description:
        'Checkout problem COUNTRY_NOT_SERVED: the shipping country is not one of the countries of the channel.',
      ui_element: 'message',
    }),
  ),
  ADDRESS_INVALID: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.ADDRESS_INVALID',
      source: 'Check the address: some fields do not look right for its country.',
      description:
        'Checkout problem ADDRESS_INVALID: an address was accepted with lenient validation although a field failed the country rules.',
      ui_element: 'message',
    }),
  ),
  CUSTOMER_DISABLED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.CUSTOMER_DISABLED',
      source: 'This order cannot be completed. Please contact support.',
      description:
        'Checkout problem CUSTOMER_DISABLED: the customer account attached to the checkout is disabled.',
      ui_element: 'message',
    }),
  ),
  LOGIN_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.LOGIN_REQUIRED',
      source: 'Sign in to complete your order.',
      description:
        'Checkout problem LOGIN_REQUIRED: the channel does not allow guest checkout and no customer is signed in.',
      ui_element: 'message',
    }),
  ),
  TAX_CALCULATION_FAILED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.TAX_CALCULATION_FAILED',
      source: 'Taxes cannot be calculated right now. Please try again.',
      description:
        'Checkout problem TAX_CALCULATION_FAILED: the tax app failed and the channel has no flat-rate fallback.',
      ui_element: 'message',
    }),
  ),
  TAX_ESTIMATED: problem(
    'info',
    'checkout',
    defineMessage({
      key: 'checkout.problem.TAX_ESTIMATED',
      source: 'Taxes are estimated until you enter an address.',
      description:
        'Checkout problem TAX_ESTIMATED: taxes use the channel default country or fallback rates.',
      ui_element: 'message',
    }),
  ),
  VOUCHER_INVALIDATED: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.VOUCHER_INVALIDATED',
      source: 'A discount code no longer applies to your cart.',
      description:
        'Checkout problem VOUCHER_INVALIDATED: an attached promo code stopped applying (cart condition) or was removed (expired, used up).',
      ui_element: 'message',
    }),
  ),
  GIFT_CARD_INVALIDATED: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.GIFT_CARD_INVALIDATED',
      source: 'A gift card can no longer be used, so the amount to pay went up.',
      description:
        'Checkout problem GIFT_CARD_INVALIDATED: an attached gift card that paid part of the order pays nothing now (expired, deactivated, used up elsewhere).',
      ui_element: 'message',
    }),
  ),
  LOYALTY_POINTS_REDUCED: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.LOYALTY_POINTS_REDUCED',
      source: 'Fewer points can be used on this order now, so the amount to pay went up.',
      description:
        'Checkout problem LOYALTY_POINTS_REDUCED: the cart changed and the points used on it were lowered or removed (F20 §8.9).',
      ui_element: 'message',
    }),
  ),
  LOYALTY_REWARD_REMOVED: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.LOYALTY_REWARD_REMOVED',
      source: 'A loyalty reward no longer applies to your cart. Its points are back.',
      description:
        'Checkout problem LOYALTY_REWARD_REMOVED: a reward used on the checkout stopped applying (minimum order, tier, ended) and was released (F20 BR-F20-32).',
      ui_element: 'message',
    }),
  ),
  STORE_CREDIT_UNAVAILABLE: problem(
    'warning',
    'checkout',
    defineMessage({
      key: 'checkout.problem.STORE_CREDIT_UNAVAILABLE',
      source: 'Your store credit cannot be used right now.',
      description:
        'Checkout problem STORE_CREDIT_UNAVAILABLE: store credit was requested but the account is frozen, closed or store credit is off.',
      ui_element: 'message',
    }),
  ),
  DELIVERY_METHOD_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.DELIVERY_METHOD_REQUIRED',
      source: 'Choose a delivery method.',
      description:
        'Checkout problem DELIVERY_METHOD_REQUIRED: the cart has products to ship and no delivery method is selected.',
      ui_element: 'message',
    }),
  ),
  DELIVERY_METHOD_INVALID: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.DELIVERY_METHOD_INVALID',
      source: 'The chosen delivery method is no longer available. Please choose another one.',
      description:
        'Checkout problem DELIVERY_METHOD_INVALID: the selected delivery method is no longer offered for this cart or address.',
      ui_element: 'message',
    }),
  ),
  INSUFFICIENT_STOCK: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.INSUFFICIENT_STOCK',
      source: 'Not enough in stock for this quantity.',
      description:
        'Checkout problem INSUFFICIENT_STOCK: fewer units are available than the line asks for (details carry required_quantity and available_quantity).',
      ui_element: 'message',
    }),
  ),
  PREORDER_LIMIT_REACHED: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.PREORDER_LIMIT_REACHED',
      source: 'Not enough left to pre-order for this quantity.',
      description:
        'Checkout problem PREORDER_LIMIT_REACHED: the pre-order allowance of the product is smaller than the line quantity.',
      ui_element: 'message',
    }),
  ),
  NOT_DELIVERABLE: problem(
    'blocking',
    'line',
    defineMessage({
      key: 'checkout.problem.NOT_DELIVERABLE',
      source: 'This product cannot be delivered to this address.',
      description:
        'Checkout problem NOT_DELIVERABLE: no warehouse that serves the delivery address or pickup location holds the product.',
      ui_element: 'message',
    }),
  ),
  MINIMUM_ORDER_AMOUNT_NOT_REACHED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.MINIMUM_ORDER_AMOUNT_NOT_REACHED',
      source: 'Add more items to reach the minimum order amount.',
      description:
        'Checkout problem MINIMUM_ORDER_AMOUNT_NOT_REACHED: the subtotal is below the channel minimum (details: minimum, missing).',
      ui_element: 'message',
    }),
  ),
  MAXIMUM_ORDER_AMOUNT_EXCEEDED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.MAXIMUM_ORDER_AMOUNT_EXCEEDED',
      source: 'Your order is above the maximum order amount. Remove some items.',
      description:
        'Checkout problem MAXIMUM_ORDER_AMOUNT_EXCEEDED: the subtotal is above the channel maximum (details: maximum).',
      ui_element: 'message',
    }),
  ),
  TERMS_NOT_ACCEPTED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.TERMS_NOT_ACCEPTED',
      source: 'Please accept the terms and conditions.',
      description:
        'Checkout problem TERMS_NOT_ACCEPTED: the channel requires accepting its terms and they were not accepted, or a newer version was published since.',
      ui_element: 'message',
    }),
  ),
  PO_NUMBER_REQUIRED: problem(
    'blocking',
    'checkout',
    defineMessage({
      key: 'checkout.problem.PO_NUMBER_REQUIRED',
      source: 'Enter your purchase order number.',
      description:
        'Checkout problem PO_NUMBER_REQUIRED: the channel requires a purchase order number.',
      ui_element: 'message',
    }),
  ),
} as const satisfies Record<string, ProblemDefinition>;

export type ProblemCode = keyof typeof PROBLEMS;

/** A problem of the catalog; `since` is kept from an earlier calculation of the same problem. */
export function makeProblem(
  code: ProblemCode,
  at: Date,
  refs: { lineId?: string; variantId?: string | null; details?: Record<string, unknown> } = {},
): StoredProblem {
  const def = PROBLEMS[code];
  return {
    code,
    severity: def.severity,
    scope: def.scope,
    line_id: refs.lineId ?? null,
    variant_id: refs.variantId ?? null,
    details: refs.details ?? {},
    message_key: def.message.key,
    since: at.toISOString(),
  };
}

const problemKey = (p: StoredProblem) => `${p.code}|${p.line_id ?? ''}`;

/** Keeps `since` of problems that were already reported (§8.6 shape). */
export function carrySince(
  previous: readonly StoredProblem[],
  next: StoredProblem[],
): StoredProblem[] {
  const before = new Map(previous.map((p) => [problemKey(p), p.since]));
  return next.map((p) => ({ ...p, since: before.get(problemKey(p)) ?? p.since }));
}

/** The English default of a stored problem's key. */
export function problemText(code: string): string {
  return (PROBLEMS as Record<string, ProblemDefinition | undefined>)[code]?.message.source ?? code;
}
