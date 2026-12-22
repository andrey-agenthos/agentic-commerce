import type { TEMPLATE_FIXTURE_VALUES } from '@commerce/contracts';

// F19 §8.12.1 render context: the always-available objects (`store`, `channel`, `links`,
// `message`, `now`) and the sample data sets `template.preview` / `template.test_send` use
// (`fixture_key`). Values are examples in the shapes of §8.12.1; amounts are decimal strings in
// the object's `currency`.

export type FixtureKey = (typeof TEMPLATE_FIXTURE_VALUES)[number];
export type RenderScope = Record<string, unknown>;

/** The `store` object (§8.12.1) as F05 store settings provide it. */
export type StoreObject = {
  name: string;
  legal_name: string | null;
  url: string | null;
  logo_url: string | null;
  support_email: string | null;
  phone: string | null;
  /** One line. */
  address: string | null;
  social: Record<string, string>;
  slug: string | null;
  timezone: string;
  default_locale: string | null;
  currency: string | null;
};

export const SAMPLE_STORE: StoreObject = {
  name: 'Sample Store',
  legal_name: 'Sample Store d.o.o.',
  url: 'https://shop.example.com',
  logo_url: null,
  support_email: 'support@shop.example.com',
  phone: '+38751000000',
  address: 'Kralja Petra I 1, 78000 Banja Luka, BA',
  social: {},
  slug: 'sample-store',
  timezone: 'Europe/Sarajevo',
  default_locale: null,
  currency: 'BAM',
};

const SAMPLE_CUSTOMER = {
  id: 'cus_sample',
  email: 'ana@example.com',
  first_name: 'Ana',
  last_name: 'Petrović',
  full_name: 'Ana Petrović',
  phone: '+38765000000',
  locale: null,
  timezone: null,
  created_at: '2025-03-14T09:00:00Z',
  birth_date: '1990-05-20',
  is_guest: false,
  company_name: null,
  groups: [],
  attributes: {},
  traits: {},
  default_shipping_address: { city: 'Banja Luka', country: 'BA' },
  account_url: 'https://shop.example.com/account',
};

const line = (n: number, name: string, price: string, quantity: number) => ({
  product_name: name,
  variant_name: 'M',
  sku: `SKU-${String(n)}`,
  quantity,
  unit_price: price,
  total: (Number(price) * quantity).toFixed(2),
  compare_at_price: null,
  image_url: `https://cdn.example.com/products/${String(n)}.jpg`,
  product_url: `https://shop.example.com/p/sample-${String(n)}`,
  product_id: `prd_sample_${String(n)}`,
  attributes: [{ name: 'Size', value: 'M' }],
  in_stock: true,
});

const SAMPLE_ORDER = {
  id: 'ord_sample',
  number: '1001',
  created_at: '2026-12-01T10:15:00Z',
  status: 'confirmed',
  channel: 'Online store',
  currency: 'BAM',
  lines: [
    {
      ...line(1, 'Linen shirt', '59.90', 1),
      fulfilled_quantity: 0,
      review_url: 'https://shop.example.com/r/1',
    },
    {
      ...line(2, 'Canvas tote', '24.50', 2),
      fulfilled_quantity: 0,
      review_url: 'https://shop.example.com/r/2',
    },
  ],
  subtotal: '108.90',
  discounts: [{ name: 'WELCOME10', amount: '10.89' }],
  shipping_total: '7.00',
  tax_total: '17.89',
  total: '105.01',
  paid_total: '105.01',
  balance_due: '0.00',
  payment_method: { type: 'card', brand: 'visa', last4: '4242' },
  bank_transfer: null,
  shipping_address: {
    name: 'Ana Petrović',
    line1: 'Kralja Petra I 1',
    city: 'Banja Luka',
    postal_code: '78000',
    country: 'BA',
  },
  billing_address: null,
  delivery_method: { name: 'Courier' },
  customer_note: null,
  status_url: 'https://shop.example.com/orders/1001',
  invoice_url: null,
  reorder_url: 'https://shop.example.com/orders/1001/reorder',
  is_first_order: false,
};

const SAMPLE_CHECKOUT = {
  id: 'chk_sample',
  token: 'sample-token',
  channel: 'Online store',
  currency: 'BAM',
  item_count: 3,
  lines: [line(1, 'Linen shirt', '59.90', 1), line(2, 'Canvas tote', '24.50', 2)],
  subtotal: '108.90',
  discount_total: '0.00',
  shipping_total: '7.00',
  total: '115.90',
  voucher_codes: [],
  recovery_url: 'https://shop.example.com/checkout/recover/sample-token',
  recovery_token: 'sample-token',
  last_activity_at: '2026-12-09T18:40:00Z',
  furthest_step: 'shipping',
  payment_failed: false,
};

const SAMPLE_PRODUCT = {
  id: 'prd_sample_1',
  name: 'Linen shirt',
  url: 'https://shop.example.com/p/sample-1',
  image_url: 'https://cdn.example.com/products/1.jpg',
  price: '59.90',
  compare_at_price: '69.90',
  prior_price_30d: '59.90',
  in_stock: true,
  available_quantity: 12,
  rating: { avg: 4.6, count: 18 },
  brand: 'Sample',
  category: 'Shirts',
  attributes: {},
};

const SAMPLE_COUPON = {
  code: 'SAMPLE10',
  value_display: '10 %',
  expires_at: '2026-12-31T22:59:59Z',
};

const FIXTURES: Record<FixtureKey, RenderScope> = {
  generic: {},
  sample_order: { order: SAMPLE_ORDER },
  sample_checkout: { checkout: SAMPLE_CHECKOUT },
  sample_fulfillment: {
    order: SAMPLE_ORDER,
    fulfillment: {
      number: '1001-F1',
      status: 'shipped',
      carrier: 'Sample Post',
      tracking_number: 'SP123456789BA',
      tracking_url: 'https://track.example.com/SP123456789BA',
      shipped_at: '2026-12-02T08:00:00Z',
      estimated_delivery_on: '2026-12-04',
      lines: SAMPLE_ORDER.lines,
      pickup: null,
    },
  },
  sample_product: {
    product: SAMPLE_PRODUCT,
    variant: SAMPLE_PRODUCT,
    products: [{ ...SAMPLE_PRODUCT, old_price: '69.90', new_price: '59.90' }],
  },
  sample_gift_card: {
    gift_card: {
      code: 'GIFT-SAMPLE-ABCD',
      last4: 'ABCD',
      balance: '50.00',
      initial_balance: '50.00',
      currency: 'BAM',
      expires_on: '2027-12-31',
      sender_name: 'Marko',
      message: 'Happy birthday!',
      redeem_url: 'https://shop.example.com/gift-cards/redeem',
    },
  },
};

/** The objects of a sample data set, plus the sample customer. */
export function fixtureScope(key: FixtureKey): RenderScope {
  // Every sample has a code, under the usual step key and as the last one issued.
  return structuredClone({
    customer: SAMPLE_CUSTOMER,
    coupon: SAMPLE_COUPON,
    coupons: { discount: SAMPLE_COUPON },
    ...FIXTURES[key],
  });
}

/** §8.12.1 `links`: preview and test messages carry placeholder links on the tracking host. */
export function previewLinks(trackingHost: string, store: StoreObject): RenderScope {
  const base = `https://${trackingHost}`;
  return {
    unsubscribe_url: `${base}/u/preview`,
    preferences_url: `${base}/preferences/preview`,
    view_in_browser_url: `${base}/v/preview`,
    account_url: store.url ? `${store.url.replace(/\/$/, '')}/account` : null,
  };
}

/** The objects every render has (§8.12.1 "always"). */
export function baseScope(options: {
  store: StoreObject;
  trackingHost: string;
  channel: string;
  now: Date;
  locale: string;
}): RenderScope {
  return {
    store: options.store,
    channel: {
      name: options.store.name,
      currency: options.store.currency,
      storefront_url: options.store.url,
      default_locale: options.store.default_locale ?? options.locale,
    },
    links: previewLinks(options.trackingHost, options.store),
    message: { id: 'msg_preview', channel: options.channel, subject: null },
    now: options.now.toISOString(),
  };
}
