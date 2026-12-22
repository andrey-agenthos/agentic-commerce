/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { decodePublicId, type Journey, type RecipeState } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dispatchTick, MessageDispatcher } from '../src/automations/sending.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { JourneysModule } from '../src/journeys/journeys.module.js';
import { recordSignal, type Signal } from '../src/journeys/router.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import type { Json } from './support/catalog-app.js';
import {
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';
import { fakeMessaging, MESSAGING_PERMISSIONS, ok, setUpMessaging } from './support/journey-app.js';

/**
 * F19.21 part 1: the ready-made automations of §8.15.0 set up, turned on and run. AC-F19-87 and 95,
 * BR-F19-171 and BR-F19-172.
 */

const messaging = fakeMessaging(
  (() => {
    // Codes expire by the real clock, so the engine's clock starts today, mid-morning in the store.
    const start = new Date();
    start.setUTCHours(10, 15, 0, 0);
    return start;
  })(),
);
const { clock, sends } = messaging;

let t: CheckoutTestApp;
let m: Awaited<ReturnType<typeof setUpMessaging>>;
let tee: Made;

const engine = () => t.app.app.get(JourneysModule, { strict: false }).engine;
const dispatcher = () => t.app.app.get(MessageDispatcher, { strict: false });

async function run(): Promise<void> {
  await engine().tick();
  await dispatchTick(dispatcher(), clock.now);
}
async function afterDays(days: number): Promise<void> {
  clock.now = new Date(clock.now.getTime() + days * 24 * 3_600_000);
  await run();
}

type Person = Awaited<ReturnType<Awaited<ReturnType<typeof setUpMessaging>>['customer']>>;

const rawId = (id: string) =>
  (id && (decodePublicId('chk', id) ?? decodePublicId('ord', id) ?? decodePublicId('cus', id))) ||
  id;

async function signal(person: Person, type: string, subject: string, data: Json) {
  await recordSignal({ organizationId: t.app.orgId, environmentId: t.app.env.id }, {
    event_id: crypto.randomUUID(),
    event_type: type,
    subject_type: type.split('.')[0]!,
    // The outbox names the subject by its UUID.
    subject_id: rawId(subject),
    channel_id: t.ba.uuid,
    data: { customer_id: person.id, email: person.email, ...data },
    occurred_at: clock.now.toISOString(),
  } satisfies Signal);
}

async function abandon(person: Person): Promise<string> {
  const checkout = await t.create({
    email: person.email,
    lines: [{ variant_id: variantOf(tee), quantity: 1 }],
  });
  await signal(person, 'checkout.abandoned', checkout.id, {
    checkout_id: checkout.id,
    recovery_url: `https://shop.test/recover?token=${checkout.id}`,
    currency: 'BAM',
  });
  await run();
  return checkout.id;
}

const mailsTo = (person: Person) =>
  sends
    .filter((sent) => (sent.input['to'] as { email: string }[])[0]?.email === person.email)
    .map((sent) => ({
      subject: String(sent.input['subject']),
      html: String(sent.input['html']),
      at: clock.now,
    }));
const subjects = (person: Person) => mailsTo(person).map((mail) => mail.subject);

/** Where the links of the person's newest email lead: the email itself carries tracking links. */
async function newestLinks(person: Person): Promise<string> {
  const rows = await t.app.inEnvironment(() =>
    db.execute<{ tracked_links: unknown }>(sql`
      select tracked_links from message where customer_id = ${person.uuid}::uuid
       order by created_at desc, id desc limit 1`),
  );
  return JSON.stringify(rows.rows[0]?.tracked_links ?? []);
}

const setUp = async (recipe_key: string, settings: Json = {}) =>
  ok<Journey>(
    await t.call('POST', '/journey/create-from-recipe', { recipe_key, name: recipe_key, settings }),
  );
const publish = async (journey: Journey) =>
  ok<Journey>(await t.call('POST', `/journey/${journey.id}/publish`, {}));
const stop = async (journey: Journey) =>
  ok(await t.call('POST', `/journey/${journey.id}/stop`, { mode: 'exit_all' }));
const states = async () =>
  ok<{ items: RecipeState[] }>(await t.call('POST', '/recipe/list', {})).items;

beforeAll(async () => {
  t = await startCheckoutApp('journey-recipes', messaging.options, [
    ...MESSAGING_PERMISSIONS,
    'channels:read',
    'checkouts:read',
    'checkouts:configure',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:issue_codes',
    'orders:read',
    'segments:read',
    'segments:write',
  ]);
  m = await setUpMessaging(t.app, t.admin);
  // A new environment gets its store settings when it is created; the harness makes a bare one.
  await t.app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  tee = await t.product('Tee', '49.00');
}, 300_000);

afterAll(async () => {
  await t.app.stop();
});

describe('Abandoned cart with the default setup', () => {
  it('follows the default flow (AC-F19-95) with the code in the cart link', async () => {
    const journey = await setUp('abandoned_cart');
    expect(journey).toMatchObject({ status: 'draft', recipe_key: 'abandoned_cart' });
    await expect(setUp('abandoned_cart')).rejects.toThrow(/RECIPE_SINGLE_INSTANCE/);
    const [state] = await states();
    expect(state!.settings).toMatchObject({ first_wait_minutes: 15, discount_percent: 10 });
    expect(Object.keys(state!.templates).sort()).toEqual(
      ['expiring', 'last_call', 'offer', 'reminder', 'still_there'].sort(),
    );

    await publish(journey);
    // BR-F19-171: the wait before the first email is the channel's threshold.
    const settings = ok<{ abandonment_threshold_minutes: number }>(
      await t.call('GET', `/channel-checkout-settings/${t.ba.id}`),
    );
    expect(settings.abandonment_threshold_minutes).toBe(15);

    const person = await m.customer();
    await abandon(person);
    expect(subjects(person)).toEqual(['You left something behind']);
    expect(await newestLinks(person)).not.toContain('voucher=');

    await afterDays(1);
    expect(subjects(person).at(-1)).toBe("Here's 10% off your cart");
    const code = /voucher=([A-Za-z0-9-]+)/.exec(await newestLinks(person))![1]!;
    expect(code).toMatch(/^CART-/);
    expect(mailsTo(person).at(-1)!.html).toContain(code);

    await afterDays(5);
    const expiry = new Intl.DateTimeFormat('en-US', {
      dateStyle: 'long',
      timeZone: 'Europe/Sarajevo',
    }).format(new Date(Date.now() + 7 * 24 * 3_600_000));
    expect(subjects(person).at(-1)).toBe(`Your 10% code expires on ${expiry}`);
    expect(await newestLinks(person)).toContain(`voucher=${code}`);
    expect(subjects(person)).toHaveLength(3);
    await stop(journey);
  });

  it('sends no further email once the customer orders (AC-F19-87)', async () => {
    const journey = await setUp('abandoned_cart');
    await publish(journey);
    const person = await m.customer();
    const checkout = await abandon(person);
    expect(subjects(person)).toHaveLength(1);
    await signal(person, 'order.created', crypto.randomUUID(), { checkout_id: checkout });
    await run();
    await afterDays(1);
    await afterDays(5);
    expect(subjects(person)).toEqual(['You left something behind']);
    await stop(journey);
  });

  it('keeps edited emails on a changed setup, and drops the code without a discount', async () => {
    const journey = await setUp('abandoned_cart');
    const before = (await states())[0]!;
    const updated = ok<Journey>(
      await t.call('POST', `/journey/${journey.id}/recipe-settings-update`, {
        settings: { ...before.settings, discount: false, second_wait_days: 2 },
      }),
    );
    expect(updated.recipe_detached).toBe(false);
    const draft = ok<{ graph: { nodes: { type: string; id: string }[] } }>(
      await t.call('GET', `/journey/${journey.id}/draft-get`),
    );
    expect(draft.graph.nodes.map((node) => node.type)).not.toContain('issue_coupon');
    expect((await states())[0]!.templates['reminder']).toBe(before.templates['reminder']);
    await publish(updated);

    // Moving cards is not a change of the steps.
    const moved = await t.call('PATCH', `/journey/${journey.id}`, {
      layout: { start: { x: 40, y: 0 } },
    });
    expect(ok<Journey>(moved).recipe_detached).toBe(false);

    // A change of the steps by hand ends the simple setup.
    ok(
      await t.call('POST', `/journey/${journey.id}/draft-save`, {
        graph: draft.graph,
      }),
    );
    expect((await states())[0]!.journey!.recipe_detached).toBe(true);
    const locked = await t.call('POST', `/journey/${journey.id}/recipe-settings-update`, {
      settings: before.settings,
    });
    expect(locked.status).toBe(409);
    await stop(journey);
  });
});

describe('the other ready-made automations', () => {
  it.each([
    ['welcome_series', {}],
    ['welcome_series', { discount: true }],
    ['post_purchase_thank_you', {}],
    ['win_back', {}],
    ['win_back', { discount: true }],
  ])('%s %o can be turned on as set up', async (key, settings) => {
    const journey = await setUp(key, settings);
    await expect(publish(journey)).resolves.toMatchObject({ status: 'active' });
    const validation = ok<{ errors: unknown[] }>(
      await t.call('GET', `/journey/${journey.id}/validate`),
    );
    expect(validation.errors).toEqual([]);
    await stop(journey);
  });

  it('welcomes a new subscriber once', async () => {
    const journey = await setUp('welcome_series', { discount: true });
    await publish(journey);
    const person = await m.customer();
    await signal(person, 'messaging.consent.changed', person.id, {
      channel: 'email',
      new_status: 'subscribed',
    });
    await run();
    expect(subjects(person)).toEqual(["Welcome, here's 10% off"]);
    expect(mailsTo(person)[0]!.html).toContain('HELLO-');
    await afterDays(3);
    expect(subjects(person).at(-1)).toBe('Something you might like');
    await stop(journey);
  });

  it('saves the lapsed buyers as an audience for win back', async () => {
    const journey = await setUp('win_back', { lapsed_days: 120 });
    const audiences = ok<{ items: { name: string; definition: unknown }[] }>(
      await t.call('GET', '/segment'),
    ).items;
    // Audiences of earlier set-ups are still there, so each one has a name of its own.
    const made = audiences.filter((a) => a.name.startsWith('win_back'));
    expect(made).toHaveLength(3); // two from the tests above
    expect(JSON.stringify(made.map((a) => a.definition))).toContain('"value":120');
    // A draft that is not wanted is archived, so the next test can set the recipe up again.
    ok(await t.call('POST', `/journey/${journey.id}/archive`, {}));
  });

  it('answers a setup that is not filled in correctly', async () => {
    const bad = await t.call('POST', '/journey/create-from-recipe', {
      recipe_key: 'post_purchase_thank_you',
      name: 'Bad',
      settings: { wait_days: 400 },
    });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('RECIPE_SETTINGS_INVALID');
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- the end of the file */
