/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { decodePublicId, phraseByKey, type Journey } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dispatchTick, MessageDispatcher } from '../src/automations/sending.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import { JourneysModule } from '../src/journeys/journeys.module.js';
import { recordSignal, type Signal } from '../src/journeys/router.js';
import { couponStep } from '../src/journeys/steps/coupon.js';
import type { StepInput } from '../src/journeys/steps/types.js';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';
import { fakeMessaging, MESSAGING_PERMISSIONS, ok, setUpMessaging } from './support/journey-app.js';

/**
 * F19.14 and F19.15 part 1 end to end: an abandoned cart through the engine, the message pipeline
 * and F13. AC-F19-20, 87, 96, 98, 99, one code per step and no email twice.
 */

const messaging = fakeMessaging(new Date());
const { clock, sends } = messaging;

let t: CheckoutTestApp;
let m: Awaited<ReturnType<typeof setUpMessaging>>;
let tee: Made;
let voucher: string;
const templates = { first: '', offer: '', reminder: '', plain: '' };

const engine = () => t.app.app.get(JourneysModule, { strict: false }).engine;
const dispatcher = () => t.app.app.get(MessageDispatcher, { strict: false });
const environment = () => ({ organizationId: t.app.orgId, environmentId: t.app.env.id });

/** The engine, then the message dispatcher, as the two jobs would. */
async function run(): Promise<void> {
  await engine().tick();
  await dispatchTick(dispatcher(), clock.now);
}
async function after(amount: number, unit: 'hour' | 'day'): Promise<void> {
  clock.now = new Date(clock.now.getTime() + amount * (unit === 'hour' ? 1 : 24) * 3_600_000);
  await run();
}
/** Marketing email waits for sending hours; tests move to mid-morning of the store. */
function morning(): void {
  const next = new Date(clock.now.getTime() + 24 * 3_600_000);
  next.setUTCHours(9, 0, 0, 0);
  clock.now = next;
}

type Person = Awaited<ReturnType<Awaited<ReturnType<typeof setUpMessaging>>['customer']>>;

const rawId = (id: Signal['subject_id']) =>
  (id && (decodePublicId('chk', id) ?? decodePublicId('ord', id) ?? decodePublicId('cus', id))) ||
  id;

async function signal(person: Person, type: string, subject: Signal['subject_id'], data: Json) {
  await recordSignal(environment(), {
    event_id: crypto.randomUUID(),
    event_type: type,
    subject_type: type.split('.')[0]!,
    // The outbox names the subject by its UUID.
    subject_id: rawId(subject),
    channel_id: t.ba.uuid,
    data: { customer_id: person.id, email: person.email, ...data },
    occurred_at: clock.now.toISOString(),
  });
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

const email = (id: string, template: string) => ({
  id,
  type: 'send_email',
  config: { template_id: template, topic_id: m.promotions, track_clicks: false },
});
const delay = (id: string, amount: number, unit: 'hour' | 'day') => ({
  id,
  type: 'delay',
  config: { mode: 'duration', duration: { amount, unit } },
});

async function automation(
  nodes: object[],
  edges: [string, string, string][],
  draft: Json = {},
): Promise<Journey> {
  const journey = ok<Journey>(
    await t.call('POST', '/journey', {
      name: uniqueName('Carts'),
      trigger_config: { type: 'event', event: 'checkout.abandoned' },
    }),
    201,
  );
  ok(
    await t.call('POST', `/journey/${journey.id}/draft-save`, {
      graph: {
        schema_version: 1,
        nodes: [{ id: 'start', type: 'trigger', config: {} }, ...nodes],
        edges: edges.map(([from, port, to]) => ({ from, port, to })),
      },
      ...draft,
    }),
  );
  ok(await t.call('POST', `/journey/${journey.id}/publish`, {}));
  return journey;
}
const stop = async (journey: Journey) =>
  ok(await t.call('POST', `/journey/${journey.id}/stop`, { mode: 'exit_all' }));

const couponGraph = (): [object[], [string, string, string][]] => [
  [
    {
      id: 'code',
      key: 'discount',
      type: 'issue_coupon',
      config: { voucher_id: voucher, validity_days: 5, min_days_between_codes: 90 },
    },
    email('offer', templates.offer),
    delay('wait', 1, 'day'),
    email('again', templates.reminder),
    email('plain', templates.plain),
  ],
  [
    ['start', 'next', 'code'],
    ['code', 'next', 'offer'],
    ['code', 'limited', 'plain'],
    ['code', 'failure', 'plain'],
    ['offer', 'next', 'wait'],
    ['wait', 'next', 'again'],
  ],
];

const enrollments = (journey: Journey, person: Person) =>
  t.app.inEnvironment(async () => {
    const found = await db.execute<{
      status: string;
      exit_reason: string | null;
      context: { coupons: Record<string, { code: string; voucher_code_id: string }> };
    }>(sql`
      select status, exit_reason, context from journey_enrollment
       where journey_id = ${decodePublicId('jrn', journey.id)}::uuid and customer_id = ${person.uuid}::uuid
       order by entered_at`);
    return found.rows;
  });
const mailsTo = (person: Person) =>
  sends
    .filter((sent) => (sent.input['to'] as { email: string }[])[0]?.email === person.email)
    .map((sent) => ({ subject: sent.input['subject'], html: String(sent.input['html']) }));
const subjectsTo = (person: Person) => mailsTo(person).map((mail) => mail.subject);

beforeAll(async () => {
  t = await startCheckoutApp('journey-steps', messaging.options, [
    ...MESSAGING_PERMISSIONS,
    'channels:read',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:issue_codes',
    'orders:read',
  ]);
  m = await setUpMessaging(t.app, t.admin);
  tee = await t.product('Tee', '49.00');
  voucher = ok<{ id: string }>(
    await t.call('POST', '/voucher', {
      name: uniqueName('Cart'),
      type: 'entire_order',
      reward_value_type: 'percentage',
      reward_value: '10',
      channel_listings: [{ channel_id: t.ba.id }],
      personal_code_settings: {
        prefix: 'CART-',
        length: 10,
        max_codes_per_customer: 10,
        reuse_existing: false,
      },
      activate: true,
    }),
    201,
  ).id;
  const cart = '<a href="{{ checkout.recovery_url }}">Cart</a>';
  const code = '<p>{{ coupons.discount.code }}</p>';
  templates.first = await m.template('first', cart);
  templates.offer = await m.template('offer', code + cart);
  templates.reminder = await m.template('reminder', code + cart);
  templates.plain = await m.template('plain', cart);
  morning();
}, 300_000);

afterAll(async () => {
  await t.app.stop();
});

describe('Abandoned cart', () => {
  it('sends no further email once the customer orders (AC-F19-87), once only (AC-F19-20)', async () => {
    const journey = await automation(
      [email('one', templates.first), delay('wait', 1, 'day'), email('two', templates.plain)],
      [
        ['start', 'next', 'one'],
        ['one', 'next', 'wait'],
        ['wait', 'next', 'two'],
      ],
      { re_entry_policy: 'never' },
    );
    const person = await m.customer();
    const checkout = await abandon(person);
    expect(subjectsTo(person)).toEqual(['first']);
    // Another tick and another dispatch send nothing again.
    await run();
    expect(subjectsTo(person)).toEqual(['first']);

    await signal(person, 'order.created', crypto.randomUUID(), { checkout_id: checkout });
    await run();
    await after(2, 'day');
    expect(subjectsTo(person)).toEqual(['first']);
    expect(await enrollments(journey, person)).toMatchObject([
      { status: 'exited', exit_reason: 'exit_condition' },
    ]);

    await abandon(person);
    expect(await enrollments(journey, person)).toHaveLength(1);
    const stats = ok<{ entry_rejections: Record<string, number> }>(
      await t.call('GET', `/journey/${journey.id}/stats`),
    );
    expect(stats.entry_rejections).toMatchObject({ re_entry: 1 });
    await stop(journey);
  });

  it('gives one code, shows it in the cart link, and none again for 90 days (AC-F19-96)', async () => {
    morning();
    const journey = await automation(...couponGraph(), { re_entry_policy: 'always' });
    const person = await m.customer();
    await abandon(person);

    const [first] = await enrollments(journey, person);
    const issued = first!.context.coupons['discount']!.code;
    expect(mailsTo(person)).toHaveLength(1);
    expect(mailsTo(person)[0]!.html).toContain(issued);
    expect(mailsTo(person)[0]!.html).toContain(`voucher=${issued}`);

    // A repeat of the step returns the same code (the step key is the issue reference).
    const again = await t.app.inEnvironment(async () => {
      const handler = couponStep(t.app.app.get(OperationHandlers, { strict: false }), {
        byId: () => Promise.resolve(null),
      });
      const [row] = (
        await db.execute<{ id: string; key: string; journey_id: string }>(sql`
          select e.id, s.idempotency_key as key, e.journey_id from journey_step_execution s
            join journey_enrollment e on e.id = s.enrollment_id
           where e.customer_id = ${person.uuid}::uuid and s.node_id = 'code'`)
      ).rows;
      return handler({
        key: row!.key,
        organization_id: t.app.orgId,
        environment_id: t.app.env.id,
        enrollment_id: row!.id,
        journey: { id: row!.journey_id },
        node: couponGraph()[0][0],
        customer_id: person.uuid,
        is_test: false,
        now: clock.now.toISOString(),
      } as unknown as StepInput);
    });
    expect(again.coupon?.code).toBe(issued);

    await after(1, 'day');
    expect(subjectsTo(person)).toEqual(['offer', 'reminder']);

    await after(30, 'day');
    morning();
    await abandon(person);
    expect(subjectsTo(person).slice(2)).toEqual(['plain']);
    expect(mailsTo(person)[2]!.html).not.toContain('voucher=');

    await after(60, 'day');
    morning();
    await abandon(person);
    expect(subjectsTo(person).slice(3)).toEqual(['offer']);
    const runs = await enrollments(journey, person);
    expect(runs.at(-1)!.context.coupons['discount']!.code).not.toBe(issued);
    await stop(journey);
  });

  it('does not send an email whose code was switched off, and says why (AC-F19-98)', async () => {
    morning();
    const journey = await automation(...couponGraph());
    const person = await m.customer();
    await abandon(person);
    const [run1] = await enrollments(journey, person);
    const code = run1!.context.coupons['discount']!.voucher_code_id;
    ok(await t.call('PATCH', `/voucher-code/${code}`, { is_active: false }));

    await after(1, 'day');
    expect(subjectsTo(person)).toEqual(['offer']);
    const skipped = await t.app.inEnvironment(() =>
      db.execute<{ skip_reason: string }>(sql`
        select s.skip_reason from journey_step_execution s
          join journey_enrollment e on e.id = s.enrollment_id
         where e.customer_id = ${person.uuid}::uuid and s.node_id = 'again'`),
    );
    expect(skipped.rows).toEqual([{ skip_reason: 'coupon_inactive' }]);
    expect((await enrollments(journey, person))[0]!.status).toBe('completed');
    await stop(journey);
  });

  it('checks the cart again when a deferred email leaves (BR-F19-160)', async () => {
    morning();
    const journey = await automation(
      [email('one', templates.first), delay('wait', 1, 'day'), email('two', templates.plain)],
      [
        ['start', 'next', 'one'],
        ['one', 'next', 'wait'],
        ['wait', 'next', 'two'],
      ],
    );
    const person = await m.customer();
    const checkout = await abandon(person);
    clock.now = new Date(clock.now.getTime() + 24 * 3_600_000);
    await engine().tick();
    // Queued and not yet sent: then the cart is completed.
    await t.app.inEnvironment(() =>
      db.execute(sql`
        update checkout set status = 'expired' where id = ${decodePublicId('chk', checkout)}::uuid`),
    );
    await dispatchTick(dispatcher(), clock.now);
    expect(subjectsTo(person)).toEqual(['first']);
    const [message] = await t.app.inEnvironment(() =>
      db
        .select({ status: schema.message.status, reason: schema.message.drop_reason })
        .from(schema.message)
        .where(sql`customer_id = ${person.uuid}::uuid and node_id = 'two'`),
    );
    expect(message).toEqual({ status: 'dropped', reason: 'skip_condition' });
    expect((await enrollments(journey, person))[0]!.exit_reason).not.toBeNull();
    await stop(journey);
  });

  it('never sends a message twice when the process dies around the provider call', async () => {
    morning();
    const journey = await automation([email('one', templates.first)], [['start', 'next', 'one']]);
    const person = await m.customer();
    await t.create({ email: person.email });
    const checkout = await t.create({
      email: person.email,
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    await signal(person, 'checkout.abandoned', checkout.id, { checkout_id: checkout.id });
    await engine().tick();
    const [queued] = await t.app.inEnvironment(() =>
      db
        .select({ id: schema.message.id })
        .from(schema.message)
        .where(sql`customer_id = ${person.uuid}::uuid`),
    );
    const target = {
      id: t.app.env.id,
      organizationId: t.app.orgId,
      kind: 'production' as const,
    };
    let send: (() => Promise<unknown>) | undefined;
    await t.app.inEnvironment(() =>
      dispatcher().dispatchOne(target, queued!.id, undefined, (next) => {
        send = next;
      }),
    );
    // The provider takes the message and the process dies before the result is saved.
    await expect(
      t.app.inEnvironment(async () => {
        await send!();
        throw new Error('the process died');
      }),
    ).rejects.toThrow('died');
    await dispatchTick(dispatcher(), clock.now);
    await dispatchTick(dispatcher(), new Date(clock.now.getTime() + 3_600_000));
    expect(subjectsTo(person)).toEqual(['first']);
    await stop(journey);
  });

  it('warns that a code would run out before the email that shows it (AC-F19-99)', async () => {
    const journey = ok<Journey>(
      await t.call('POST', '/journey', {
        name: uniqueName('Late'),
        trigger_config: { type: 'event', event: 'checkout.abandoned' },
      }),
      201,
    );
    ok(
      await t.call('POST', `/journey/${journey.id}/draft-save`, {
        graph: {
          schema_version: 1,
          nodes: [
            { id: 'start', type: 'trigger', config: {} },
            {
              id: 'code',
              key: 'discount',
              type: 'issue_coupon',
              config: { voucher_id: voucher, validity_days: 3 },
            },
            delay('wait', 5, 'day'),
            email('late', templates.offer),
          ],
          edges: [
            { from: 'start', port: 'next', to: 'code' },
            { from: 'code', port: 'next', to: 'wait' },
            { from: 'wait', port: 'next', to: 'late' },
          ],
        },
      }),
    );
    const checked = ok<{ warnings: { code: string; node_id: string | null }[] }>(
      await t.call('GET', `/journey/${journey.id}/validate`),
    );
    expect(checked.warnings.map((warning) => warning.code)).toContain('JRN_COUPON_EXPIRES_EARLY');
  });
});

describe('the `coupon` variable: the code issued last', () => {
  const cart = '<a href="{{ checkout.recovery_url }}">Cart</a>';
  const guarded =
    "{% unless coupon.code %}{% abort_message 'no_discount_code' %}{% endunless %}" +
    '<p>last:{{ coupon.code }}</p>';
  const codeStep = (id: string, key: string) => ({
    id,
    key,
    type: 'issue_coupon',
    config: { voucher_id: voucher, validity_days: 5 },
  });
  const skipsOf = (person: Person) =>
    t.app.inEnvironment(async () => {
      const found = await db.execute<{ node_id: string; skip_reason: string | null }>(sql`
        select s.node_id, s.skip_reason from journey_step_execution s
          join journey_enrollment e on e.id = s.enrollment_id
         where e.customer_id = ${person.uuid}::uuid and s.skip_reason is not null`);
      return found.rows;
    });

  async function oneCodeThenTwoEmails(templateId: string) {
    morning();
    return automation(
      [
        codeStep('code', 'discount'),
        email('one', templateId),
        delay('wait', 1, 'day'),
        email('two', templateId),
      ],
      [
        ['start', 'next', 'code'],
        ['code', 'next', 'one'],
        ['one', 'next', 'wait'],
        ['wait', 'next', 'two'],
      ],
      { re_entry_policy: 'always' },
    );
  }

  it('shows it, puts it in the cart link, and is not sent once it expired', async () => {
    const journey = await oneCodeThenTwoEmails(await m.template('last', guarded + cart));
    const person = await m.customer();
    await abandon(person);
    const [run1] = await enrollments(journey, person);
    const issued = run1!.context.coupons['discount']!;
    expect(mailsTo(person)[0]!.html).toContain(`last:${issued.code}`);
    expect(mailsTo(person)[0]!.html).toContain(`voucher=${issued.code}`);

    await t.app.inEnvironment(() =>
      db.execute(sql`
        update voucher_code set expires_at = now() - interval '1 minute'
         where code = ${issued.code}`),
    );
    await after(1, 'day');
    expect(mailsTo(person)).toHaveLength(1);
    expect(await skipsOf(person)).toEqual([{ node_id: 'two', skip_reason: 'coupon_expired' }]);
    await stop(journey);
  });

  it('a visual email replaces the code of the cart link; the check reads the cart value', async () => {
    morning();
    const made = ok<{ id: string }>(
      await t.call('POST', '/template', {
        name: 'visual-offer',
        key: 'visual-offer',
        channel: 'email',
        category: 'marketing',
        editor: 'visual',
      }),
      201,
    );
    ok(
      await t.call('POST', `/template/${made.id}/draft-save`, {
        default_locale: 'en',
        contents: {
          en: {
            subject: 'visual',
            preheader: null,
            text: null,
            body: {
              type: 'visual',
              blocks: [
                {
                  id: 'd',
                  type: 'discount_code',
                  title: [{ type: 'text', value: 'For you' }],
                  // Not the code issued last, which the step puts on the link first.
                  step_key: 'early',
                  show_expiry: false,
                  expiry_label: 'Until',
                },
                { id: 'b', type: 'button', label: 'Open', target: { kind: 'cart' } },
                {
                  id: 'f',
                  type: 'footer',
                  text: [],
                  unsubscribe_label: 'Unsubscribe',
                  preferences_label: 'Settings',
                },
              ],
            },
          },
        },
      }),
    );
    ok(await t.call('POST', `/template/${made.id}/publish`, {}));
    const worth = (id: string, amount: string) => ({
      id,
      type: 'condition',
      config: {
        conditions: {
          type: 'group',
          op: 'and',
          conditions: [
            phraseByKey('check.cart_value')!.compile({ amount: { amount, currency: 'BAM' } }),
          ],
        },
      },
    });
    const journey = await automation(
      [
        codeStep('a', 'early'),
        codeStep('b', 'late'),
        worth('small', '20.00'),
        worth('large', '5000.00'),
        email('mail', made.id),
        email('never', templates.plain),
      ],
      [
        ['start', 'next', 'a'],
        ['a', 'next', 'b'],
        ['b', 'next', 'small'],
        ['small', 'true', 'large'],
        ['small', 'false', 'never'],
        ['large', 'true', 'never'],
        ['large', 'false', 'mail'],
      ],
    );
    const person = await m.customer();
    await abandon(person);
    const [run1] = await enrollments(journey, person);
    const { early, late } = run1!.context.coupons;
    expect(subjectsTo(person)).toEqual(['visual']);
    const html = mailsTo(person)[0]!.html;
    expect(html.match(/voucher=[^"&]*/g)).toEqual([`voucher=${early!.code}`]);
    expect(html).not.toContain(late!.code);
    await stop(journey);
  });

  it('is the second of two codes; `coupons[...]` still reads the first', async () => {
    morning();
    // Stored as jsonb the shorter key sorts first, so key order would name the wrong code.
    const both =
      guarded + "<p>first:{{ coupons['earlier_one'].code }}</p><p>by-key:{{ coupons.z.code }}</p>";
    const template = await m.template('both', both + cart);
    const journey = await automation(
      [codeStep('a', 'earlier_one'), codeStep('b', 'z'), email('mail', template)],
      [
        ['start', 'next', 'a'],
        ['a', 'next', 'b'],
        ['b', 'next', 'mail'],
      ],
    );
    const person = await m.customer();
    await abandon(person);
    const [run1] = await enrollments(journey, person);
    const first = run1!.context.coupons['earlier_one']!.code;
    const second = run1!.context.coupons['z']!.code;
    const html = mailsTo(person)[0]!.html;
    expect(html).toContain(`last:${second}`);
    expect(html).toContain(`first:${first}`);
    expect(html).toContain(`by-key:${second}`);
    expect(html).toContain(`voucher=${second}`);
    await stop(journey);
  });

  it('checks a code read only as coupons[...]', async () => {
    const journey = await oneCodeThenTwoEmails(
      await m.template('bracket', "<p>{{ coupons['discount'].code }}</p>" + cart),
    );
    const person = await m.customer();
    await abandon(person);
    const [run1] = await enrollments(journey, person);
    const issued = run1!.context.coupons['discount']!;
    expect(mailsTo(person)[0]!.html).toContain(`voucher=${issued.code}`);
    ok(await t.call('PATCH', `/voucher-code/${issued.voucher_code_id}`, { is_active: false }));
    await after(1, 'day');
    expect(await skipsOf(person)).toEqual([{ node_id: 'two', skip_reason: 'coupon_inactive' }]);
    await stop(journey);
  });

  // Publishing needs a code step before an email that shows a code (BR-F19-172); at run time a
  // code can still be missing, when the step fails and `failure` is not connected.
  it('without a code: a template that needs one aborts, another goes out without it', async () => {
    morning();
    const paused = ok<{ id: string }>(
      await t.call('POST', '/voucher', {
        name: uniqueName('Paused'),
        type: 'entire_order',
        reward_value_type: 'percentage',
        reward_value: '10',
        channel_listings: [{ channel_id: t.ba.id }],
        personal_code_settings: {
          prefix: 'GONE-',
          length: 10,
          max_codes_per_customer: 10,
          reuse_existing: false,
        },
        activate: true,
      }),
      201,
    ).id;
    const needs = await m.template('needs', guarded + cart);
    const optional = await m.template(
      'optional',
      '{% if coupon.code %}<p>{{ coupon.code }}</p>{% endif %}' + cart,
    );
    const journey = await automation(
      [
        { id: 'code', type: 'issue_coupon', config: { voucher_id: paused, validity_days: 5 } },
        email('one', needs),
        email('two', optional),
      ],
      [
        ['start', 'next', 'code'],
        ['code', 'next', 'one'],
        ['one', 'next', 'two'],
      ],
    );
    ok(await t.call('POST', `/voucher/${paused}/pause`, {}));
    const person = await m.customer();
    await abandon(person);
    await run();
    expect(subjectsTo(person)).toEqual(['optional']);
    expect(mailsTo(person)[0]!.html).not.toContain('voucher=');
    const dropped = await t.app.inEnvironment(() =>
      db.execute<{ drop_reason: string }>(sql`
        select drop_reason from message
         where customer_id = ${person.uuid}::uuid and status = 'dropped'`),
    );
    expect(dropped.rows).toEqual([{ drop_reason: 'aborted_by_template' }]);
    await stop(journey);
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- the end of the file */
