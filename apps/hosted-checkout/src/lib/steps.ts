import type { Checkout } from '@commerce/contracts';

// §8.4 the steps of the page and which one is open.

export type StepId = 'contact' | 'delivery' | 'payment';

/** Blocking problems the delivery step fixes (§8.4 table). */
const DELIVERY_PROBLEMS = new Set([
  'SHIPPING_ADDRESS_REQUIRED',
  'SHIPPING_ADDRESS_INCOMPLETE',
  'ADDRESS_INVALID',
  'PHONE_REQUIRED',
  'COUNTRY_NOT_SERVED',
  'DELIVERY_METHOD_REQUIRED',
  'DELIVERY_METHOD_INVALID',
  'PICKUP_POINT_REQUIRED',
  'EXTERNAL_SHIPPING_UNAVAILABLE',
]);

/** `open_section(c)`: the first step that still misses something. */
export function openSection(
  c: Pick<
    Checkout,
    'email' | 'customer' | 'requires_shipping' | 'shipping_address' | 'delivery' | 'problems'
  >,
): StepId {
  const emailMissing = c.problems.some((p) => p.code === 'EMAIL_REQUIRED');
  if (c.email === null && (c.customer === null || emailMissing)) return 'contact';
  if (!c.requires_shipping) return 'payment';
  const delivered =
    c.shipping_address !== null &&
    c.delivery?.is_valid === true &&
    !c.problems.some((p) => p.severity === 'blocking' && DELIVERY_PROBLEMS.has(p.code));
  return delivered ? 'payment' : 'delivery';
}

/** Problems of the order summary: a line, or prices to accept. The bar opens for them (§8.4.1). */
export const summaryNeedsAttention = (c: Pick<Checkout, 'lines' | 'problems'>): boolean =>
  c.problems.some((p) => p.severity === 'blocking' && p.code === 'PRICE_CHANGED') ||
  c.lines.some((line) => line.problems.some((p) => p.severity === 'blocking'));

/** The checkout takes no more steps: it became an order in another tab, or it expired (§13). */
const CLOSED = new Set([
  'CHECKOUT_NOT_ACTIVE',
  'CHECKOUT_EXPIRED',
  'CHECKOUT_NOT_READY_FOR_PAYMENT',
  'ALREADY_COMPLETED',
]);

/** Whether the page has to be read again, because the checkout is not the one it shows. */
export const isClosed = (errors: readonly { code: string }[]): boolean =>
  errors.some((error) => CLOSED.has(error.code));

/** What a step answers when the browser could not reach this page: the entered values stay. */
export const lostConnection = () => ({
  ok: false as const,
  errors: [{ code: 'CONNECTION_LOST', message: '' }],
});
