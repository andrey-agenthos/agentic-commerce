import { decodePublicId, type Journey } from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dispatchTick, MessageDispatcher } from '../src/automations/sending.js';
import { BroadcastsModule } from '../src/broadcasts/broadcasts.module.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { CheckoutModule } from '../src/checkout/checkout.module.js';
import { JourneysModule } from '../src/journeys/journeys.module.js';
import { recordSignal } from '../src/journeys/router.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
  type Shopper,
} from './support/checkout-app.js';
import { fakeMessaging, MESSAGING_PERMISSIONS, ok, setUpMessaging } from './support/journey-app.js';

/**
 * AC-F19-97 from start to end: a cart left behind, the ready-made *Abandoned cart*, the discount
 * email, its link, the order with the discount, and its revenue in the results of the automation.
 * Only the worker is played by the test: it hands the stored events to the engine and the results.
 */

const DAY = 24 * 60 * 60 * 1000;
// Checkouts and orders use the real clock. The emails are two days behind it at mid-morning, so
// that the discount email (a day after the first) is still before the click and the order.
const START = new Date(Date.now() - 2 * DAY);
START.setUTCHours(10, 15, 0, 0);
const messaging = fakeMessaging(new Date(START));
const { clock, sends } = messaging;

let t: CheckoutTestApp;
let shop: Awaited<ReturnType<typeof setUpMessaging>>;
let tee: Made;
let courier: string;
let journey: Journey;
let guest: { email: string };
let shopper: Shopper;
let carts: string[];

async function run() {
  await t.app.app.get(JourneysModule, { strict: false }).engine.tick();
  await dispatchTick(t.app.app.get(MessageDispatcher, { strict: false }), clock.now);
}

const mails = (email: string) =>
  sends
    .map((sent) => sent.input)
    .filter((input) => (input['to'] as { email: string }[])[0]?.email === email);

/** The events of a type about one subject, as the outbox holds them. */
async function eventsAbout(type: string, field: string, id: string) {
  return (await t.app.eventsOf(type)).filter((row) => (row.data as Json)[field] === id);
}

/** What the worker's `journeys` consumer does with an event. */
async function toEngine(type: string, field: string, id: string) {
  const [event] = await eventsAbout(type, field, id);
  if (!event) throw new Error(`no ${type}`);
  await recordSignal(
    { organizationId: t.app.orgId, environmentId: t.app.env.id },
    {
      event_id: event.id,
      event_type: type,
      subject_type: event.subject_type,
      subject_id: event.subject_id,
      channel_id: t.ba.uuid,
      data: event.data as Json,
      occurred_at: clock.now.toISOString(),
    },
  );
}

/** Clicks the cart link of the newest email and answers where it leads. */
async function clickCartLink(email: string): Promise<URL> {
  const html = String(mails(email).at(-1)?.['html']);
  for (const [, path = ''] of html.matchAll(/https:\/\/t\.platform\.test(\/c\/[^"]+)/g)) {
    const response = await t.app.app.inject({
      method: 'GET',
      url: path,
      remoteAddress: '203.0.113.5',
      headers: {
        host: 't.platform.test',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
      },
    });
    const target = response.headers.location;
    if (response.statusCode === 302 && target?.includes('/cart/recover')) return new URL(target);
  }
  throw new Error('the email has no cart link');
}

type Person = { email: string; token?: string };

/** The people leave a cart behind and get the discount email; answers their carts. */
async function leaveCarts(people: Person[]): Promise<string[]> {
  const carts: string[] = [];
  for (const { email, token } of people) {
    const lines = [{ variant_id: variantOf(tee), quantity: 1 }];
    carts.push((await t.create(token ? { lines } : { email, lines }, token)).id);
  }
  const checkouts = t.app.app.get(CheckoutModule, { strict: false });
  await checkouts.abandonTick(new Date(Date.now() + 16 * 60_000));
  for (const cart of carts) await toEngine('checkout.abandoned', 'checkout_id', cart);
  await run();
  clock.now = new Date(clock.now.getTime() + DAY);
  await run();
  for (const { email } of people) {
    expect(mails(email).map((mail) => mail['subject'])).toEqual([
      'You left something behind',
      "Here's 10% off your cart",
    ]);
  }
  clock.now = new Date();
  return carts;
}

type Recovered = {
  checkout: CheckoutBody;
  voucher: { code: string; status: string } | null;
};
const open = async (link: URL) =>
  ok<Recovered>(
    await t.sf('/checkout/recover', {
      token: link.searchParams.get('token'),
      voucher_code: link.searchParams.get('voucher'),
    }),
  );

/** Address, courier and *Place order*: 49.00 less 10 %, and 7.00 for the courier. */
async function order(checkoutId: string): Promise<string> {
  ok(await t.sf(`/checkout/${checkoutId}/shipping-address`, { address: ADDRESS }));
  const priced = ok<CheckoutBody>(
    await t.sf(`/checkout/${checkoutId}/delivery`, { option_id: courier }),
  );
  expect(priced.totals.total.gross).toBe('51.10');
  return ok<{ order: { id: string } }>(await t.sf(`/checkout/${checkoutId}/complete`, {})).order.id;
}

/** What the worker's `attribution` consumer does with the order. */
async function count(orderId: string) {
  await t.app.inEnvironment(() =>
    db.insert(schema.attributionSignal).values({
      environment_id: t.app.env.id,
      event_id: newId(),
      event_type: 'order.created',
      order_id: decodePublicId('ord', orderId) ?? '',
      occurred_at: new Date(),
    }),
  );
  await t.app.app.get(BroadcastsModule, { strict: false }).attribute();
}

type Counts = { orders: number; revenue: Json[] };
const results = async () =>
  ok<{ total: Counts; steps: (Counts & { node_id: string; email_name: string | null })[] }>(
    await t.call('GET', `/journey/${journey.id}/results`),
  );

beforeAll(async () => {
  t = await startCheckoutApp('cart-to-order', messaging.options, [
    ...MESSAGING_PERMISSIONS,
    'channels:read',
    'channels:write',
    'checkouts:configure',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:issue_codes',
    'orders:read',
    'segments:read',
    'shipping:read',
    'shipping:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
  ]);
  shop = await setUpMessaging(t.app, t.admin);
  await t.app.inEnvironment(async () => {
    await provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    );
    await db
      .update(schema.channel)
      .set({
        storefront_base_url: 'https://shop.test',
        url_templates: sql`${JSON.stringify({
          cart_recovery: '{base_url}/cart/recover?token={recovery_token}',
        })}::jsonb`,
      })
      .where(eq(schema.channel.id, t.ba.uuid));
  });
  const warehouse = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  ok(
    await t.call('POST', '/channel-warehouse/assign', {
      channel_id: t.ba.id,
      warehouse_ids: [warehouse],
    }),
  );
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouse],
    }),
    201,
  ).id;
  courier = ok<{ id: string }>(
    await t.call('POST', '/shipping-method', {
      shipping_zone_id: zone,
      name: 'Courier',
      rate_type: 'flat',
      channel_listings: [{ channel_id: t.ba.id, price: '7.00' }],
    }),
    201,
  ).id;
  await t.settings({
    require_billing_address: 'never',
    completion_payment_requirement: 'none',
  });
  tee = await t.product('Tee', '49.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(tee),
          warehouse_id: warehouse,
          set_quantity: 20,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
  const made = ok<Journey>(
    await t.call('POST', '/journey/create-from-recipe', {
      recipe_key: 'abandoned_cart',
      name: 'Abandoned cart',
      settings: {},
    }),
  );
  journey = ok<Journey>(await t.call('POST', `/journey/${made.id}/publish`, {}));

  guest = await shop.customer();
  shopper = await t.shopper();
  ok(
    await t.call('POST', '/consent/update', {
      customer_id: shopper.id,
      channel: 'email',
      topic_id: shop.promotions,
      status: 'subscribed',
      source_detail: 'test',
    }),
  );
  carts = await leaveCarts([guest, shopper]);
}, 300_000);

afterAll(async () => {
  await t.app.stop();
});

it('brings the shopper back with the discount and counts the order (AC-F19-97)', async () => {
  const link = await clickCartLink(guest.email);
  expect(link.searchParams.get('voucher')).toMatch(/^CART-/);

  const { checkout, voucher } = await open(link);
  expect(checkout.id).toBe(carts[0]);
  expect(voucher).toMatchObject({ code: link.searchParams.get('voucher'), status: 'applied' });

  const placed = await order(checkout.id);
  await count(placed);
  await toEngine('order.created', 'id', placed);
  const after = await results();
  const revenue = [{ currency: 'BAM', gross: '51.10', net: '51.10' }];
  expect(after.total).toMatchObject({ orders: 1, revenue });
  // The steps come in the order of the automation, and only the clicked email gets the order.
  expect(after.steps.map((step) => [step.email_name, step.orders])).toEqual([
    ['Abandoned cart – 1', 0],
    ['Abandoned cart – 2', 1],
  ]);
}, 120_000);

it('keeps the discount for the shopper who opens the email on another device', async () => {
  const link = await clickCartLink(shopper.email);
  // Nobody is signed in there: the cart is a copy without the email, and the code waits for it.
  const { checkout, voucher } = await open(link);
  expect(checkout.id).not.toBe(carts[1]);
  expect(voucher?.status).toBe('pending');
  const known = ok<CheckoutBody>(
    await t.sf(`/checkout/${checkout.id}/email`, { email: shopper.email }),
  );
  expect(known.promo_codes.map((promo) => promo.code)).toEqual([link.searchParams.get('voucher')]);

  const placed = await order(checkout.id);
  await count(placed);
  await toEngine('order.created', 'id', placed);
  expect((await results()).total.orders).toBe(2);
}, 120_000);

it('sends nothing more once they ordered', async () => {
  clock.now = new Date(clock.now.getTime() + 6 * DAY);
  await run();
  expect(mails(guest.email)).toHaveLength(2);
  expect(mails(shopper.email)).toHaveLength(2);
});
