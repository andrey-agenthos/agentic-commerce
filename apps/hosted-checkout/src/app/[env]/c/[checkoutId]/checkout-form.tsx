'use client';

import type { Checkout } from '@commerce/contracts';
import type { Translator } from '@commerce/messages/runtime';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type SubmitEvent } from 'react';
import type { ApiError } from '../../../../lib/api';
import {
  addressFieldErrors,
  type AddressField,
  type FieldProblem,
} from '../../../../lib/field-errors';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import { Textarea } from '../../../../shared/ui/textarea';
import { m } from '../../../../lib/messages';
import type { DeclineReason } from '../../../../lib/payment';
import {
  countryNames,
  errorText,
  money,
  problemText,
  translator,
  type UiMessages,
} from '../../../../lib/translate';
import {
  chooseDelivery,
  pay,
  saveAddress,
  saveEmail,
  saveGiftMessage,
  savePurchaseOrderNumber,
  type PaymentAction,
  type StepResult,
} from './actions';
import { OrderSummary } from './order-summary';
import type { GiftOptions, LoyaltyQuote } from '../../../../lib/summary';

// The sections of §8.4 (contact, delivery, payment) and the order summary. Each step calls one
// server action; the page re-renders from the checkout after it.

/** The fields of F15 `checkout.delivery_options` the page shows (a null price is not quoted yet). */
export type DeliveryOption = {
  id: string;
  name: string;
  price: { amount: string; currency: string } | null;
  requires_phone: boolean;
  is_selected: boolean;
};
export type PaymentOption = {
  id: string;
  display_name: string;
  description: string | null;
  is_default: boolean;
};

type Props = {
  environment: string;
  checkout: Checkout;
  notice: string | null;
  /** Back from the PSP without a result (§8.5 return route). */
  paymentNotice: 'failed' | 'pending' | null;
  /** Why the payment failed, grouped from F16 `failure_code` (§8.5). */
  declineReason: DeclineReason;
  /** Items of the cart link that could not be added (§8.7). */
  skipped: number;
  deliveryOptions: DeliveryOption[];
  paymentOptions: PaymentOption[];
  locale: string | null;
  /** The page's UI texts in its locale (§8.9). */
  ui: UiMessages;
  /** The channel's countries (F05); the address form picks from them. */
  countries: { code: string; name: string }[];
  /** The channel's default country, preselected for a new address. */
  defaultCountry: string | null;
  /** F20 points of a signed-in shopper (`checkout.loyalty_quote`), for the order summary. */
  loyalty: LoyaltyQuote | null;
  /** F15 gifts to choose among and the gift message offer (`checkout.gift_options`). */
  giftOptions: GiftOptions | null;
};

const PROBLEM_MESSAGES: Record<FieldProblem, (typeof m)[keyof typeof m]> = {
  required: m.field_required,
  invalid_phone: m.field_invalid_phone,
  invalid_postal_code: m.field_invalid_postal_code,
  unknown_country: m.field_unknown_country,
  invalid: m.field_invalid,
};

/** Country names in the page's locale, the channel's English name when the runtime has none. */
function countryOptions(countries: Props['countries'], locale: string | null) {
  const names = countryNames(locale);
  return countries.map((country) => ({
    value: country.code,
    label: names?.of(country.code) ?? country.name,
  }));
}

const PAY_OBLIGATION_COUNTRIES = new Set(['DE', 'AT']);

export function CheckoutForm(props: Props) {
  const { environment, checkout: c, locale } = props;
  const t = translator(props.ui);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<ApiError[]>([]);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [paymentId, setPaymentId] = useState<string | null>(
    props.paymentOptions.find((p) => p.is_default)?.id ?? props.paymentOptions[0]?.id ?? null,
  );
  const fmt = (amount: string) => money(amount, c.currency, locale);
  const address = c.shipping_address;
  const fieldErrors = addressFieldErrors(errors);
  /** aria props and the message of one address field (F30 §9: errors next to their field). */
  const problem = (name: AddressField) => {
    const found = fieldErrors[name];
    return found === undefined
      ? { input: {}, message: null }
      : {
          input: { 'aria-invalid': true, 'aria-describedby': `hc-error-${name}` },
          message: (
            <span className="hc-field-error" id={`hc-error-${name}`}>
              {t.t(PROBLEM_MESSAGES[found])}
            </span>
          ),
        };
  };
  const countryList = countryOptions(props.countries, locale);
  const selectedCountry = address?.country ?? props.defaultCountry ?? countryList[0]?.value ?? '';

  const step = (action: () => Promise<StepResult>) => {
    start(async () => {
      const result = await action();
      if (!result.ok) {
        setErrors(result.errors);
        return;
      }
      setErrors([]);
      if (result.payment !== undefined) goToPsp(result.payment);
      else if (result.next === undefined) router.refresh();
      else if (result.next.startsWith('/')) router.push(result.next);
      else window.location.assign(result.next);
    });
  };

  const onEmail = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = textOf(new FormData(event.currentTarget), 'email');
    step(() => saveEmail(environment, c.id, email));
  };
  const onPurchaseOrder = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = textOf(new FormData(event.currentTarget), 'purchase_order_number');
    step(() => savePurchaseOrderNumber(environment, c.id, value));
  };
  const onGiftMessage = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = textOf(new FormData(event.currentTarget), 'gift_message');
    step(() => saveGiftMessage(environment, c.id, value));
  };
  const onAddress = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => textOf(form, name);
    step(() =>
      saveAddress(environment, c.id, {
        first_name: value('first_name'),
        last_name: value('last_name'),
        street_address_1: value('street_address_1'),
        city: value('city'),
        postal_code: value('postal_code'),
        country: value('country').trim().toUpperCase(),
        phone: value('phone'),
      }),
    );
  };

  if (c.lines.length === 0) {
    return (
      <main className="hc-center">
        <h2>{t.t(m.empty)}</h2>
      </main>
    );
  }

  // F15.12: the channel's terms (`checkbox_required`) and purchase order number show up as the
  // blocking problems TERMS_NOT_ACCEPTED and PO_NUMBER_REQUIRED; the page asks for both here.
  const termsProblem = c.problems.find((p) => p.code === 'TERMS_NOT_ACCEPTED');
  const termsUrl = urlOf(termsProblem?.details);
  const askPurchaseOrder =
    c.purchase_order_number !== null || c.problems.some((p) => p.code === 'PO_NUMBER_REQUIRED');
  const blockingProblems = c.problems.filter(
    (p) => p.severity === 'blocking' && !(termsAccepted && p.code === 'TERMS_NOT_ACCEPTED'),
  );
  const blocking = blockingProblems.map((p) => p.code);
  // BR-F30-33: also without an address (nothing to ship), and for an address in such a country.
  const payLabel = [props.defaultCountry, address?.country].some((country) =>
    PAY_OBLIGATION_COUNTRIES.has(country ?? ''),
  )
    ? m.pay_obligation
    : m.pay_default;

  return (
    <main className="hc-main">
      <div>
        {props.skipped > 0 && (
          <p className="hc-notice" role="status">
            {t.t(m.skipped, { count: props.skipped })}
          </p>
        )}
        {props.paymentNotice !== null && errors.length === 0 && (
          <p className="hc-error" role="alert">
            {t.t(
              props.paymentNotice === 'pending'
                ? m.payment_pending
                : DECLINE_MESSAGES[props.declineReason],
            )}
          </p>
        )}
        {errors.length > 0 && (
          <p className="hc-error" role="alert">
            {errors.map((e) => errorMessage(t, e)).join(' ')}
          </p>
        )}
        <section className="hc-section" aria-labelledby="hc-contact">
          <h2 id="hc-contact">{t.t(m.contact)}</h2>
          <form onSubmit={onEmail}>
            <label className="hc-field">
              {t.t(m.email)}
              <Input
                name="email"
                type="email"
                required
                defaultValue={c.email ?? ''}
                autoComplete="email"
              />
            </label>
            <button className="hc-button" type="submit" disabled={pending}>
              {t.t(m.save_continue)}
            </button>
          </form>
        </section>

        {c.requires_shipping ? (
          <section className="hc-section" aria-labelledby="hc-delivery">
            <h2 id="hc-delivery">{t.t(m.delivery)}</h2>
            <form onSubmit={onAddress}>
              <div className="hc-row">
                <label className="hc-field">
                  {t.t(m.first_name)}
                  <Input
                    name="first_name"
                    {...problem('first_name').input}
                    required
                    defaultValue={address?.first_name ?? ''}
                    autoComplete="given-name"
                  />
                  {problem('first_name').message}
                </label>
                <label className="hc-field">
                  {t.t(m.last_name)}
                  <Input
                    name="last_name"
                    {...problem('last_name').input}
                    required
                    defaultValue={address?.last_name ?? ''}
                    autoComplete="family-name"
                  />
                  {problem('last_name').message}
                </label>
              </div>
              <label className="hc-field">
                {t.t(m.street)}
                <Input
                  name="street_address_1"
                  {...problem('street_address_1').input}
                  required
                  defaultValue={address?.street_address_1 ?? ''}
                  autoComplete="address-line1"
                />
                {problem('street_address_1').message}
              </label>
              <div className="hc-row">
                <label className="hc-field">
                  {t.t(m.postal_code)}
                  <Input
                    name="postal_code"
                    {...problem('postal_code').input}
                    defaultValue={address?.postal_code ?? ''}
                    autoComplete="postal-code"
                  />
                  {problem('postal_code').message}
                </label>
                <label className="hc-field">
                  {t.t(m.city)}
                  <Input
                    name="city"
                    {...problem('city').input}
                    required
                    defaultValue={address?.city ?? ''}
                    autoComplete="address-level2"
                  />
                  {problem('city').message}
                </label>
              </div>
              <div className="hc-row">
                <label className="hc-field">
                  {t.t(m.country)}
                  <Select
                    name="country"
                    required
                    options={countryList}
                    defaultValue={selectedCountry}
                    autoComplete="country"
                    {...problem('country').input}
                  />
                  {problem('country').message}
                </label>
                <label className="hc-field">
                  {t.t(m.phone)}
                  <Input
                    name="phone"
                    {...problem('phone').input}
                    type="tel"
                    defaultValue={address?.phone ?? ''}
                    autoComplete="tel"
                  />
                  {problem('phone').message}
                </label>
              </div>
              <button className="hc-button" type="submit" disabled={pending}>
                {t.t(m.save_continue)}
              </button>
            </form>

            {address ? (
              <div role="radiogroup" aria-label={t.t(m.delivery_methods)} style={{ marginTop: 16 }}>
                <h3>{t.t(m.delivery_methods)}</h3>
                {props.deliveryOptions.length === 0 && (
                  <p className="hc-muted">{t.t(m.no_delivery_methods)}</p>
                )}
                {props.deliveryOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={option.is_selected}
                    className="hc-option"
                    disabled={pending}
                    onClick={() => {
                      step(() =>
                        chooseDelivery(
                          environment,
                          c.id,
                          option.id,
                          option.requires_phone ? (address.phone ?? null) : null,
                        ),
                      );
                    }}
                  >
                    <span>{option.name}</span>
                    <span>{option.price === null ? null : fmt(option.price.amount)}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {props.giftOptions?.message.enabled === true ? (
          <section className="hc-section" aria-labelledby="hc-gift-message">
            <h2 id="hc-gift-message">{t.t(m.gift_message)}</h2>
            <form onSubmit={onGiftMessage}>
              <label className="hc-field">
                {t.t(m.gift_message_text)}
                <Textarea
                  name="gift_message"
                  rows={3}
                  maxLength={props.giftOptions.message.max_length}
                  defaultValue={c.gift_message ?? ''}
                />
              </label>
              <button className="hc-button" type="submit" disabled={pending}>
                {t.t(m.gift_message_save)}
              </button>
              {c.gift_message === null ? null : (
                <p className="hc-muted" role="status">
                  {t.t(m.gift_message_saved)}
                </p>
              )}
            </form>
          </section>
        ) : null}

        <section className="hc-section" aria-labelledby="hc-payment">
          <h2 id="hc-payment">{t.t(m.payment)}</h2>
          {askPurchaseOrder ? (
            <form onSubmit={onPurchaseOrder}>
              <label className="hc-field">
                {t.t(m.po_number)}
                <Input
                  name="purchase_order_number"
                  maxLength={64}
                  defaultValue={c.purchase_order_number ?? ''}
                />
              </label>
              <button className="hc-button" type="submit" disabled={pending}>
                {t.t(m.save_continue)}
              </button>
            </form>
          ) : null}
          {props.paymentOptions.length === 0 && (
            <p className="hc-muted">{t.t(m.no_payment_methods)}</p>
          )}
          <div role="radiogroup" aria-label={t.t(m.payment)}>
            {props.paymentOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={paymentId === option.id}
                className="hc-option"
                onClick={() => {
                  setPaymentId(option.id);
                }}
              >
                <span>{option.display_name}</span>
                {option.description ? <span className="hc-muted">{option.description}</span> : null}
              </button>
            ))}
          </div>
          {termsProblem !== undefined ? (
            <div className="hc-terms">
              {/* The page's checkbox pattern (no native control, FE-48a), as its radio options. */}
              <button
                type="button"
                role="checkbox"
                aria-checked={termsAccepted}
                className="hc-option"
                disabled={pending}
                onClick={() => {
                  setTermsAccepted((accepted) => !accepted);
                }}
              >
                <span>{t.t(m.terms_accept)}</span>
              </button>
              {termsUrl === null ? null : (
                <a href={termsUrl} target="_blank" rel="noopener noreferrer">
                  {t.t(m.terms_read)}
                </a>
              )}
            </div>
          ) : null}
          <button
            className="hc-button hc-pay"
            type="button"
            disabled={pending || paymentId === null || blocking.length > 0}
            onClick={() => {
              if (paymentId !== null) {
                const acceptTerms = termsProblem !== undefined && termsAccepted;
                step(() => pay(environment, c.id, paymentId, c.version, acceptTerms));
              }
            }}
          >
            {t.t(m.pay_amount, { action: t.t(payLabel), amount: fmt(c.totals.amount_due) })}
          </button>
          {/* §8.4: what still blocks the pay button, in F15's own (localized) problem messages. */}
          {blockingProblems.length > 0 ? (
            <ul className="hc-muted hc-problems" aria-label={t.t(m.still_needed)}>
              {blockingProblems.map((p) => (
                <li key={`${p.code}:${p.line_id ?? ''}`}>{problemText(t, p)}</li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>

      <OrderSummary
        environment={environment}
        checkout={c}
        notice={props.notice}
        locale={locale}
        ui={props.ui}
        loyalty={props.loyalty}
        giftOptions={props.giftOptions}
      />
    </main>
  );
}

/** The https terms URL of the TERMS_NOT_ACCEPTED problem's details, if any. */
function urlOf(details: unknown): string | null {
  if (typeof details !== 'object' || details === null) return null;
  const url = (details as Record<string, unknown>)['terms_url'];
  return typeof url === 'string' && url.startsWith('https://') ? url : null;
}

/** A text field of a submitted form; a file or a missing field is empty. */
function textOf(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * §8.5 `redirect`: the browser goes to the PSP page F16 returned (BR-F30-23); a POST action (Monri
 * WebPay form) is sent as a form built here, never rendered as page controls.
 */
function goToPsp(action: PaymentAction) {
  if (action.method === 'GET') {
    window.location.assign(action.url);
    return;
  }
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = action.url;
  for (const [name, value] of Object.entries(action.fields)) {
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = name;
    field.value = value;
    form.appendChild(field);
  }
  document.body.appendChild(form);
  form.submit();
}

/** §8.5 failed notice by reason group. */
const DECLINE_MESSAGES = {
  funds: m.payment_failed_funds,
  card: m.payment_failed_card,
  authentication: m.payment_failed_authentication,
  cancelled: m.payment_failed_cancelled,
  limit: m.payment_failed_limit,
  other: m.payment_failed,
} satisfies Record<DeclineReason, unknown>;

/** A failed call: the page's own payment texts first, then the code's catalog text, then the server's. */
function errorMessage(t: Translator, error: ApiError): string {
  const own = messageOf(error.code);
  if (own !== m.error_generic) return t.t(own);
  return errorText(t, error.code, error.message || t.t(own));
}

function messageOf(code: string) {
  if (code === 'PAYMENT_FAILED' || code === 'PAYMENT_ACTION_INVALID') return m.payment_failed;
  if (code === 'PAYMENT_PENDING') return m.payment_pending;
  if (code === 'PAYMENT_METHOD_UNSUPPORTED') return m.payment_unsupported;
  return m.error_generic;
}
