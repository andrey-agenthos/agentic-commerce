'use client';

import type { Checkout } from '@commerce/contracts';
import type { Translator } from '@commerce/messages/runtime';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition, type SubmitEvent } from 'react';
import type { ApiError } from '../../../../lib/api';
import {
  addressFieldErrors,
  type AddressField,
  type FieldProblem,
} from '../../../../lib/field-errors';
import { isClosed, lostConnection, openSection, type StepId } from '../../../../lib/steps';
import { CardIcon, CashIcon, CheckIcon, TruckIcon } from '../../../../shared/ui/icons';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import { Textarea } from '../../../../shared/ui/textarea';
import { m, problemMessages } from '../../../../lib/messages';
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
import { Step, type StepState } from './step';
import type { GiftOptions, LoyaltyQuote } from '../../../../lib/summary';

// The steps of §8.4.1 (contact, delivery, payment) and the order summary. Each step calls one
// server action; the page re-renders from the checkout after it, which opens the next step.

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
  method_type: string;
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
  /** Pictures of the lines by asset id. */
  images: Readonly<Record<string, string>>;
  summaryOnMobile: 'collapsed' | 'expanded';
};

const PROBLEM_MESSAGES: Record<FieldProblem, (typeof m)[keyof typeof m]> = {
  required: m.field_required,
  invalid_phone: m.field_invalid_phone,
  invalid_postal_code: m.field_invalid_postal_code,
  unknown_country: m.field_unknown_country,
  invalid: m.field_invalid,
};

/** Moves the focus to the heading of a step that opens, and the page to it (§8.4.1). */
function useStepFocus(open: StepId) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(open);
  useEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    heading.current?.focus({ preventScroll: true });
    // The step above folds first; its height is what moves this one.
    const timer = setTimeout(() => {
      heading.current?.scrollIntoView({ block: 'nearest' });
    }, FOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [open]);
  return heading;
}

/** Country names in the page's locale, the channel's English name when the runtime has none. */
function countryOptions(countries: Props['countries'], locale: string | null) {
  const names = countryNames(locale);
  return countries.map((country) => ({
    value: country.code,
    label: names?.of(country.code) ?? country.name,
  }));
}

/** The time a step takes to open (`--hc-fold` in styles.css). */
const FOLD_MS = 320;
const PAY_OBLIGATION_COUNTRIES = new Set(['DE', 'AT']);

export function CheckoutForm(props: Props) {
  const { environment, checkout: c, locale } = props;
  const t = translator(props.ui);
  const router = useRouter();
  const [pending, start] = useTransition();
  /** The button that works now, so only it shows the wait. */
  const [acting, setActing] = useState<'step' | 'pay' | null>(null);
  const [errors, setErrors] = useState<ApiError[]>([]);
  /** The step the shopper holds open; without one the checkout decides (§8.4). */
  const [held, setHeld] = useState<StepId | null>(null);
  const reached = openSection(c);
  const open = held ?? reached;
  const heading = useStepFocus(open);
  const busy = (button: 'step' | 'pay') => (pending && acting === button ? true : undefined);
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

  /** Runs a step; a finished one lets go of the held step together with the new checkout. */
  const step = (
    action: () => Promise<StepResult>,
    {
      button = null,
      finishes = false,
    }: { button?: 'step' | 'pay' | null; finishes?: boolean } = {},
  ) => {
    setActing(button);
    start(async () => {
      const result = await action().catch(lostConnection);
      if (!result.ok) {
        setErrors(result.errors);
        if (isClosed(result.errors)) router.refresh();
        return;
      }
      setErrors([]);
      if (result.payment !== undefined) goToPsp(result.payment);
      else if (result.next === undefined) {
        start(() => {
          if (finishes) setHeld(null);
          router.refresh();
        });
      } else if (result.next.startsWith('/')) router.push(result.next);
      else window.location.assign(result.next);
    });
  };
  const hold = (id: StepId) => {
    setErrors([]);
    setHeld(id);
  };

  const onEmail = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = textOf(new FormData(event.currentTarget), 'email');
    step(() => saveEmail(environment, c.id, email), { button: 'step', finishes: true });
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
    const entered = {
      first_name: value('first_name'),
      last_name: value('last_name'),
      street_address_1: value('street_address_1'),
      city: value('city'),
      postal_code: value('postal_code'),
      country: value('country').trim().toUpperCase(),
      phone: value('phone'),
    };
    const unchanged =
      address !== null &&
      Object.entries(entered).every(
        ([name, text]) => (address[name as keyof typeof entered] ?? '') === text,
      );
    if (unchanged && reached !== 'delivery') {
      setErrors([]);
      setHeld(null);
    } else if (
      unchanged &&
      props.deliveryOptions.length > 0 &&
      !props.deliveryOptions.some((option) => option.is_selected)
    ) {
      setErrors([{ code: 'DELIVERY_METHOD_REQUIRED', message: '' }]);
    } else {
      step(() => saveAddress(environment, c.id, entered), { button: 'step', finishes: true });
    }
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
  // BR-F30-33: also without an address (nothing to ship), and for an address in such a country.
  const payLabel = [props.defaultCountry, address?.country].some((country) =>
    PAY_OBLIGATION_COUNTRIES.has(country ?? ''),
  )
    ? m.pay_obligation
    : m.pay_default;

  const steps: StepId[] = c.requires_shipping
    ? ['contact', 'delivery', 'payment']
    : ['contact', 'payment'];
  const stateOf = (id: StepId): StepState => {
    if (id === open) return 'open';
    return steps.indexOf(id) < steps.indexOf(reached) ? 'done' : 'next';
  };
  const stepProps = (id: StepId, title: string) => ({
    id,
    title,
    number: steps.indexOf(id) + 1,
    state: stateOf(id),
    headingRef: id === open ? heading : null,
    edit: {
      text: t.t(m.edit),
      label: t.t(m.edit_step, { step: title }),
      disabled: pending,
      onClick: () => {
        hold(id);
      },
    },
  });
  const errorsOf = (id: StepId) =>
    id === open && errors.length > 0 ? (
      <p className="hc-error" role="alert">
        {errors.map((e) => errorMessage(t, e)).join(' ')}
      </p>
    ) : null;
  const priceOf = (price: DeliveryOption['price']) => {
    if (price === null) return null;
    return Number(price.amount) === 0 ? t.t(m.free) : fmt(price.amount);
  };
  const method = props.deliveryOptions.find((option) => option.is_selected);

  return (
    <main className="hc-main" data-summary={props.summaryOnMobile}>
      <div className="hc-steps">
        {props.skipped > 0 && (
          <p className="hc-notice" role="status">
            {t.t(m.skipped, { count: props.skipped })}
          </p>
        )}
        {props.paymentNotice !== null && errors.length === 0 && (
          <p className="hc-notice hc-error" role="alert">
            {t.t(
              props.paymentNotice === 'pending'
                ? m.payment_pending
                : DECLINE_MESSAGES[props.declineReason],
            )}
          </p>
        )}
        <Step {...stepProps('contact', t.t(m.contact))} summary={c.email}>
          <form className="hc-form" onSubmit={onEmail}>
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
            {errorsOf('contact')}
            <button className="hc-button" type="submit" disabled={pending} aria-busy={busy('step')}>
              {t.t(m.save_continue)}
            </button>
          </form>
        </Step>

        {c.requires_shipping ? (
          <Step
            {...stepProps('delivery', t.t(m.delivery))}
            summary={
              address === null ? null : (
                <>
                  {[`${address.first_name ?? ''} ${address.last_name ?? ''}`, address.phone]
                    .filter(Boolean)
                    .join(', ')}
                  <br />
                  {address.street_address_1}
                  <br />
                  {[address.postal_code, address.city].filter(Boolean).join(' ')}
                  {method === undefined ? null : (
                    <>
                      <br />
                      {[method.name, priceOf(method.price)].filter(Boolean).join(', ')}
                    </>
                  )}
                </>
              )
            }
          >
            <form className="hc-form" onSubmit={onAddress}>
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
              <div className="hc-row hc-row-wide">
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
              {address ? (
                <div className="hc-appear">
                  <h3>{t.t(m.delivery_methods)}</h3>
                  {props.deliveryOptions.length === 0 && (
                    <p className="hc-muted">{t.t(m.no_delivery_methods)}</p>
                  )}
                  <div
                    className="hc-options"
                    role="radiogroup"
                    aria-label={t.t(m.delivery_methods)}
                  >
                    {props.deliveryOptions.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={option.is_selected}
                        className="hc-option"
                        disabled={pending}
                        onClick={() => {
                          hold('delivery');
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
                        <TruckIcon />
                        <span className="hc-option-text">{option.name}</span>
                        <span className="hc-option-price">{priceOf(option.price)}</span>
                        <CheckIcon />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {errorsOf('delivery')}
              <button
                className="hc-button"
                type="submit"
                disabled={pending}
                aria-busy={busy('step')}
              >
                {t.t(m.continue_to_payment)}
              </button>
            </form>
          </Step>
        ) : null}

        <Step {...stepProps('payment', t.t(m.payment))}>
          <div className="hc-form">
            {props.paymentOptions.length === 0 && (
              <p className="hc-muted">{t.t(m.no_payment_methods)}</p>
            )}
            <div className="hc-options" role="radiogroup" aria-label={t.t(m.payment)}>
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
                  {option.method_type === 'card' ? <CardIcon /> : <CashIcon />}
                  <span className="hc-option-text">
                    {option.display_name}
                    {option.description ? (
                      <span className="hc-muted">{option.description}</span>
                    ) : null}
                  </span>
                  <CheckIcon />
                </button>
              ))}
            </div>
            {askPurchaseOrder ? (
              <form className="hc-inline-form" onSubmit={onPurchaseOrder}>
                <label className="hc-field">
                  {t.t(m.po_number)}
                  <Input
                    name="purchase_order_number"
                    maxLength={64}
                    defaultValue={c.purchase_order_number ?? ''}
                  />
                </label>
                <button className="hc-button hc-outline" type="submit" disabled={pending}>
                  {t.t(m.apply)}
                </button>
              </form>
            ) : null}
            {props.giftOptions?.message.enabled === true ? (
              <form className="hc-form" onSubmit={onGiftMessage} aria-labelledby="hc-gift-message">
                <h3 id="hc-gift-message">{t.t(m.gift_message)}</h3>
                <label className="hc-field">
                  {t.t(m.gift_message_text)}
                  <Textarea
                    name="gift_message"
                    rows={3}
                    maxLength={props.giftOptions.message.max_length}
                    defaultValue={c.gift_message ?? ''}
                  />
                </label>
                <button className="hc-button hc-outline" type="submit" disabled={pending}>
                  {t.t(m.gift_message_save)}
                </button>
                {c.gift_message === null ? null : (
                  <p className="hc-muted" role="status">
                    {t.t(m.gift_message_saved)}
                  </p>
                )}
              </form>
            ) : null}
            {termsProblem !== undefined ? (
              <div className="hc-terms">
                {/* The page's checkbox pattern (no native control, FE-48a), as its radio options. */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={termsAccepted}
                  className="hc-checkbox"
                  disabled={pending}
                  onClick={() => {
                    setTermsAccepted((accepted) => !accepted);
                  }}
                >
                  <CheckIcon />
                  <span>{t.t(m.terms_accept)}</span>
                </button>
                {termsUrl === null ? null : (
                  <a href={termsUrl} target="_blank" rel="noopener noreferrer">
                    {t.t(m.terms_read)}
                  </a>
                )}
              </div>
            ) : null}
            {errorsOf('payment')}
            {/* §8.4: what still blocks the pay button, in F15's own (localized) problem messages. */}
            {blockingProblems.length > 0 ? (
              <ul className="hc-problems" aria-label={t.t(m.still_needed)}>
                {blockingProblems.map((p) => (
                  <li key={`${p.code}:${p.line_id ?? ''}`}>{problemText(t, p)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </Step>
      </div>

      <OrderSummary
        environment={environment}
        checkout={c}
        notice={props.notice}
        locale={locale}
        ui={props.ui}
        loyalty={props.loyalty}
        giftOptions={props.giftOptions}
        images={props.images}
      >
        <button
          className="hc-button hc-pay"
          type="button"
          disabled={
            pending || open !== 'payment' || paymentId === null || blockingProblems.length > 0
          }
          aria-busy={busy('pay')}
          onClick={() => {
            if (paymentId !== null) {
              const acceptTerms = termsProblem !== undefined && termsAccepted;
              step(() => pay(environment, c.id, paymentId, c.version, acceptTerms), {
                button: 'pay',
              });
            }
          }}
        >
          {t.t(payLabel)}
        </button>
      </OrderSummary>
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
  if (code === 'CONNECTION_LOST') return m.connection_lost;
  if (code === 'PAYMENT_PENDING') return m.payment_pending;
  if (code === 'DELIVERY_METHOD_REQUIRED') return problemMessages[code] ?? m.error_generic;
  if (code === 'PAYMENT_METHOD_UNSUPPORTED') return m.payment_unsupported;
  return m.error_generic;
}
