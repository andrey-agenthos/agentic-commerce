// @vitest-environment jsdom
import type { Checkout } from '@commerce/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { chooseDelivery, saveAddress, saveEmail } from '../src/app/[env]/c/[checkoutId]/actions';
import {
  CheckoutForm,
  type DeliveryOption,
  type PaymentOption,
} from '../src/app/[env]/c/[checkoutId]/checkout-form';
import { Finished } from '../src/app/[env]/c/[checkoutId]/finished';
import { Handoff } from '../src/app/[env]/c/[checkoutId]/handoff';
import { PendingPayment } from '../src/app/[env]/c/[checkoutId]/pending-payment';
import { Busy } from '../src/shared/ui/busy';
import type { GiftOptions, LoyaltyQuote } from '../src/lib/summary';

// AC-F30-19: axe finds no WCAG 2.2 A/AA violation in any state of the checkout page. Contrast is
// left out (jsdom has no layout): `hosted_checkout_settings.update` refuses colors below AA
// (AC-F30-15).

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: () => undefined }),
}));
vi.mock('../src/app/[env]/c/[checkoutId]/actions', () => ({
  saveAddress: vi.fn(() =>
    Promise.resolve({
      ok: false,
      errors: [{ code: 'INVALID', message: 'Invalid', field: 'phone' }],
    }),
  ),
  saveEmail: vi.fn(() => Promise.resolve({ ok: true })),
  chooseDelivery: vi.fn(() => Promise.resolve({ ok: true })),
  openOrder: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
  checkPendingPayment: vi.fn(() => Promise.resolve({ state: 'waiting' })),
}));

beforeAll(() => {
  // jsdom has no layout to scroll.
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const UI = { locale: 'bs', messages: {} };
const price = (gross: string) => ({ net: gross, gross, tax: '0.00', tax_rate: '0' });

function line(id: string, name: string, extra: object = {}) {
  return {
    id,
    quantity: 1,
    variant: { name: null, product: { name }, thumbnail_asset_id: 'ast_1' },
    is_gift: false,
    gift_promotion_rule_id: null,
    bundle_parent_line_id: null,
    problems: [],
    line_discount: '0.00',
    undiscounted_total: { net: '79.00', gross: '79.00' },
    total: price('79.00'),
    ...extra,
  };
}

const CHECKOUT = {
  id: 'chk_1',
  version: 1,
  status: 'active',
  currency: 'BAM',
  email: 'mia@example.com',
  customer: { id: 'cus_1' },
  requires_shipping: true,
  purchase_order_number: null,
  gift_message: 'Sretan rođendan!',
  shipping_address: {
    first_name: 'Mia',
    last_name: 'Kos',
    street_address_1: 'Ulica 5',
    city: 'Banja Luka',
    postal_code: '78000',
    country: 'BA',
    phone: '+38765111222',
  },
  lines: [
    line('cl_1', 'Bučica 10 kg'),
    line('cl_2', 'Traka', { is_gift: true, gift_promotion_rule_id: 'prl_1' }),
  ],
  promo_codes: [{ code: 'LJETO', status: 'inactive', error_code: null, discount_amount: '0.00' }],
  discounts: [],
  gift_cards: [{ last4: '4821', status: 'applied', applied_amount: '20.00' }],
  store_credit: { requested: false, available: '10.00', applied: '0.00' },
  problems: [
    { code: 'TERMS_NOT_ACCEPTED', severity: 'blocking', message: 'Accept the terms', details: {} },
    { code: 'PO_NUMBER_REQUIRED', severity: 'blocking', message: 'Add a number', details: {} },
  ],
  totals: {
    subtotal: price('79.00'),
    shipping: price('10.00'),
    total: price('89.00'),
    discount: '0.00',
    gift_card_applied: '0.00',
    store_credit_applied: '0.00',
    amount_due: '89.00',
  },
} as unknown as Checkout;

const DELIVERY: DeliveryOption[] = [
  {
    id: 'dm_1',
    name: 'Brza pošta',
    price: { amount: '10.00', currency: 'BAM' },
    requires_phone: true,
    is_selected: true,
  },
];
const PAYMENT: PaymentOption[] = [
  {
    id: 'pm_1',
    display_name: 'Pouzeće',
    description: 'Plaćanje kuriru',
    is_default: true,
    method_type: 'manual',
  },
];
const REWARD = {
  id: 'lrw_1',
  name: 'Gratis traka',
  points_cost: 100,
  free_products: [
    { variant_id: 'var_1', product_name: 'Traka', variant_name: null },
    { variant_id: 'var_2', product_name: 'Klupa', variant_name: null },
  ],
  applied: false,
  selected_variant_id: null,
  eligible: true,
  ineligible_reason: null,
  points_missing: 0,
};
const LOYALTY: LoyaltyQuote = {
  eligible: true,
  reason: null,
  min_points: 100,
  max_points: 1200,
  step: 100,
  spendable_points: 1450,
  applied_points: 0,
  discount_amount: '0.00',
  rewards: [REWARD, { ...REWARD, id: 'lrw_2', name: 'Popust', applied: true }],
};
const GIFTS = {
  gifts: [
    {
      promotion_rule_id: 'prl_1',
      selected_variant_id: 'var_1',
      options: [
        { variant_id: 'var_1', product_name: 'Traka', variant_name: null },
        { variant_id: 'var_2', product_name: 'Klupa', variant_name: null },
      ],
    },
  ],
  message: { enabled: true, max_length: 500 },
} as unknown as GiftOptions;

function checkoutPage(
  checkout: Checkout,
  defaultCountry = 'BA',
  deliveryOptions: DeliveryOption[] = DELIVERY,
) {
  return (
    <CheckoutForm
      environment="env_1"
      checkout={checkout}
      notice="Isporuka 1-2 dana."
      paymentNotice="failed"
      declineReason="card"
      skipped={1}
      deliveryOptions={deliveryOptions}
      paymentOptions={PAYMENT}
      locale="bs"
      ui={UI}
      countries={[{ code: 'BA', name: 'Bosnia and Herzegovina' }]}
      defaultCountry={defaultCountry}
      loyalty={LOYALTY}
      giftOptions={GIFTS}
      images={{ ast_1: 'https://media.test/klupa.jpg' }}
      summaryOnMobile="collapsed"
    />
  );
}

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    rules: { 'color-contrast': { enabled: false } },
  });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`);
}

describe('the checkout page (AC-F30-16, 19)', () => {
  it.each<[string, ReactElement]>([
    ['the form with every section', checkoutPage(CHECKOUT)],
    ['an empty checkout', checkoutPage({ ...CHECKOUT, lines: [] })],
    [
      'a pending payment',
      <PendingPayment key="p" environment="env_1" checkoutId="chk_1" storeUrl={null} ui={UI} />,
    ],
    [
      'an unreadable checkout',
      <Handoff key="h" environment="env_1" checkoutId="chk_1" redeemed={false} ui={UI} />,
    ],
    ['a store that does not answer', <Busy key="b" ui={UI} />],
    [
      'a finished checkout',
      <Finished
        key="f"
        environment="env_1"
        checkoutId="chk_1"
        expired={false}
        canOpen
        storeUrl="https://shop.test"
        ui={UI}
      />,
    ],
  ])('has no violations: %s', async (_name, page) => {
    render(page);
    expect(await violations()).toEqual([]);
  });

  it('links a refused field to its message', async () => {
    render(checkoutPage(CHECKOUT));
    const phone = screen.getByLabelText(/Phone/);
    const form = phone.closest('form');
    if (form === null) throw new Error('the address form is missing');
    fireEvent.submit(form);
    await vi.waitFor(() => {
      expect(phone.getAttribute('aria-invalid')).toBe('true');
    });
    expect(saveAddress).toHaveBeenCalledOnce();
    const described = document.getElementById(phone.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).not.toBe('');
    expect(await violations()).toEqual([]);
  });

  it('names the obligation to pay when the channel is in Germany (BR-F30-33)', () => {
    render(checkoutPage({ ...CHECKOUT, shipping_address: null }, 'DE'));
    expect(screen.getByRole('button', { name: /Order with obligation to pay/ })).toBeDefined();
    cleanup();
    render(checkoutPage(CHECKOUT));
    expect(screen.getByRole('button', { name: /Place order/ })).toBeDefined();
  });

  it('sets the language of the document to the one of the texts', () => {
    render(<Handoff environment="env_1" checkoutId="chk_1" redeemed={false} ui={UI} />);
    expect(document.documentElement.lang).toBe('bs');
  });
});

describe('step by step (§8.4.1)', () => {
  /** `done`, `open` or `next` of each step. */
  const states = () =>
    [...document.querySelectorAll('.hc-step')].map((step) => step.getAttribute('data-state'));
  const heading = (name: string) => screen.getByRole('heading', { name, level: 2 });
  const submit = (button: string) => {
    fireEvent.click(screen.getByRole('button', { name: button }));
  };
  const READY = {
    ...CHECKOUT,
    problems: [],
    delivery: { is_valid: true },
  } as unknown as Checkout;
  const NEW = {
    ...READY,
    email: null,
    customer: null,
    shipping_address: null,
    delivery: null,
  } as unknown as Checkout;
  const payButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Place order' });

  it('opens contact first, then delivery with focus once the email is saved (AC-F30-21)', async () => {
    const page = render(checkoutPage(NEW));
    expect(states()).toEqual(['open', 'next', 'next']);
    expect(payButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'mia@example.com' } });
    submit('Continue');
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
    expect(saveEmail).toHaveBeenCalledWith('env_1', 'chk_1', 'mia@example.com');

    page.rerender(checkoutPage({ ...NEW, email: 'mia@example.com' }));
    expect(states()).toEqual(['done', 'open', 'next']);
    expect(document.activeElement).toBe(heading('Delivery'));
    expect(screen.getByRole('button', { name: 'Edit: Contact' })).toBeDefined();
    expect(payButton().disabled).toBe(true);
  });

  it('keeps what was typed when the connection drops', async () => {
    vi.mocked(saveEmail).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(checkoutPage(NEW));
    const email = screen.getByLabelText<HTMLInputElement>('Email');
    fireEvent.change(email, { target: { value: 'mia@example.com' } });
    submit('Continue');
    expect(await screen.findByText(/connection was interrupted/)).toBeDefined();
    expect(email.value).toBe('mia@example.com');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('reads the page again when the checkout was finished in another tab', async () => {
    vi.mocked(saveEmail).mockResolvedValueOnce({
      ok: false,
      errors: [{ code: 'CHECKOUT_NOT_ACTIVE', message: '' }],
    });
    render(checkoutPage(NEW));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'mia@example.com' } });
    submit('Continue');
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
  });

  it('keeps delivery open until one of several methods is chosen and confirmed (AC-F30-22)', async () => {
    const [first] = DELIVERY as [DeliveryOption];
    const several = (selected: string | null): DeliveryOption[] =>
      ['dm_1', 'dm_2'].map((id) => ({ ...first, id, name: id, is_selected: id === selected }));
    const page = render(checkoutPage({ ...READY, delivery: null }, 'BA', several(null)));
    expect(states()).toEqual(['done', 'open', 'next']);
    submit('Continue to payment');
    expect(screen.getAllByText('Choose a delivery method.')).toHaveLength(1);
    expect(saveAddress).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /dm_2/ }));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
    expect(chooseDelivery).toHaveBeenCalledWith('env_1', 'chk_1', 'dm_2', '+38765111222');
    page.rerender(checkoutPage(READY, 'BA', several('dm_2')));
    expect(states()).toEqual(['done', 'open', 'next']);
    submit('Continue to payment');
    expect(states()).toEqual(['done', 'done', 'open']);
    expect(saveAddress).not.toHaveBeenCalled();
  });

  it('pays only from the payment step, and edits a finished one', () => {
    render(checkoutPage(READY));
    expect(states()).toEqual(['done', 'done', 'open']);
    expect(payButton().disabled).toBe(false);
    submit('Edit: Contact');
    expect(states()).toEqual(['open', 'done', 'next']);
    expect(document.activeElement).toBe(heading('Contact'));
    expect(payButton().disabled).toBe(true);
  });

  it('has two steps when nothing is shipped', () => {
    render(checkoutPage({ ...READY, requires_shipping: false }));
    expect(states()).toEqual(['done', 'open']);
  });

  it('marks a total that changed, not the first one', () => {
    const page = render(checkoutPage(READY));
    expect(document.querySelector('.hc-changed')).toBeNull();
    const totals = { ...READY.totals, total: { net: '99.00', gross: '99.00' } };
    page.rerender(checkoutPage({ ...READY, totals }));
    expect(document.querySelector('.hc-bar .hc-changed')?.textContent).toContain('99');
  });

  it('opens the bar for a line with a problem and shows pictures', () => {
    render(checkoutPage(READY));
    const bar = () => screen.getByRole('button', { name: /Order summary/ });
    expect(bar().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('img.hc-item-image')?.getAttribute('src')).toContain('klupa');
    cleanup();
    const problems = [{ code: 'INSUFFICIENT_STOCK', severity: 'blocking', message: '' }];
    const lines = [line('cl_1', 'Bučica 10 kg', { problems })];
    render(checkoutPage({ ...READY, lines } as unknown as Checkout));
    expect(bar().getAttribute('aria-expanded')).toBe('true');
  });
});
