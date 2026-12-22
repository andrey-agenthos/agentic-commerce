import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dispatchTick,
  enqueueMessage,
  MessageDispatcher,
  systemActor,
} from '../src/automations/sending.js';
import { resolveAutomationDependencies } from '../src/automations/ports.js';
import { BroadcastsModule } from '../src/broadcasts/broadcasts.module.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import { fakeMessaging, MESSAGING_PERMISSIONS, ok, setUpMessaging } from './support/journey-app.js';
import {
  MemoryPayments,
  numbering,
  ObservedReleases,
  orderWorld,
  ORDER_TEST_PERMISSIONS,
} from './support/order-fixtures.js';

/**
 * F19.19 one-time emails and F19.20 results (part 1): AC-F19-92 and 93, sending exactly once,
 * pause and cancel while sending, cancellations and refunds, currencies and tenant isolation.
 */

const BATCH = 200;
const START = new Date('2026-12-10T10:00:00Z');
const messaging = fakeMessaging(START);
const { clock, sends } = messaging;
const payments = new MemoryPayments();
const orderDeps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => clock.now,
  payments,
  discounts: new ObservedReleases(),
};

type Revenue = { currency: string; gross: string; net: string };
type Stats = {
  recipients: number;
  waiting: number;
  sent: number;
  clicked: number;
  skipped: number;
  skipped_by_reason: { reason: string; count: number }[];
  orders: number;
  revenue: Revenue[];
  attribution: { click_window_hours: number; open_window_hours: number };
};
type Preview = {
  count: number;
  will_receive: number;
  skipped: number;
  skipped_by_reason: { reason: string; count: number }[];
};
type Broadcast = { id: string; status: string; recipient_count: number | null };

let app: CatalogApp;
let admin: string;
let shop: Awaited<ReturnType<typeof setUpMessaging>>;
let world: ReturnType<typeof orderWorld>;
let template: string;
let channel: { id: string; uuid: string };

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const post = <T = Json>(url: string, body: Json = {}, status = 200) =>
  call('POST', url, body).then((result) => ok<T>(result, status));
const get = <T = Json>(url: string) => call('GET', url).then((result) => ok<T>(result));
const errorCode = (result: { body: Json }) =>
  (result.body['errors'] as { code: string }[] | undefined)?.[0]?.code;

const stats = (id: string) => get<Stats>(`/broadcast/${id}/stats`);
const broadcast = (id: string) => get<Broadcast>(`/broadcast/${id}`);
const module_ = () => app.app.get(BroadcastsModule, { strict: false });
const advance = () => module_().advance();
const attribute = () => module_().attribute();
const dispatcher = () => app.app.get(MessageDispatcher, { strict: false });
const later = (ms: number) => (clock.now = new Date(clock.now.getTime() + ms));
const DAY = 24 * 60 * 60 * 1000;
/** The next morning. The clock only moves forward, as the send rate limit counts on. */
function freshDay() {
  const next = new Date(clock.now.getTime() + DAY);
  next.setUTCHours(10, 0, 0, 0);
  clock.now = next;
}

const due = () =>
  app.inEnvironment(async () => {
    const found = await db.execute<{ n: string }>(
      sql`select count(*) as n from message m where m.status = 'queued' and not exists
            (select 1 from broadcast b where b.id = m.broadcast_id and b.status = 'paused')`,
    );
    return Number(found.rows[0]?.n ?? 0);
  });

/**
 * Sends everything that is queued. The provider's rate limit puts emails off by a second at a
 * time, so the clock moves with it.
 */
async function dispatchAll() {
  for (let i = 0; i < 120; i += 1) {
    await dispatchTick(dispatcher(), clock.now);
    if ((await due()) === 0) return;
    later(1000);
  }
  throw new Error('emails are still queued');
}

/** Queues and sends until the one-time email has nothing left to do. */
async function run(id: string) {
  for (let i = 0; i < 60; i += 1) {
    await advance();
    await dispatchAll();
    if ((await broadcast(id)).status !== 'sending') return;
  }
}

const tagged = (tag: string) => ({
  type: 'attribute',
  attribute: 'custom.tags',
  operator: 'contains_any',
  value: [tag],
});
async function audience(tag: string): Promise<string> {
  const definition = { version: 1, root: { type: 'group', op: 'and', conditions: [tagged(tag)] } };
  return (await post<{ id: string }>('/segment', { name: `Tag ${tag}`, definition }, 201)).id;
}

async function people(count: number, tags: string[]) {
  const made: { id: string; uuid: string; email: string }[] = [];
  for (let start = 0; start < count; start += 20) {
    made.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(20, count - start) }, async () => {
          const one = await shop.customer();
          ok(await call('PATCH', `/customer/${one.id}`, { tags }));
          return one;
        }),
      )),
    );
  }
  return made;
}

const draft = (name: string, segment: string, extra: Json = {}) =>
  post<Broadcast>(
    '/broadcast',
    { name, audience: { include_segment_ids: [segment] }, template_id: template, ...extra },
    201,
  );

const sentTo = (email: string) =>
  sends.filter((sent) => (sent.input['to'] as { email: string }[])[0]?.email === email);

/** Follows the tracked link of the last email to the address. */
async function click(email: string) {
  const html = String(sentTo(email).at(-1)?.input['html']);
  const link = /https:\/\/t\.platform\.test(\/c\/[^"]+)/.exec(html)?.[1] ?? '';
  const response = await app.app.inject({
    method: 'GET',
    url: link,
    remoteAddress: '203.0.113.5',
    headers: {
      host: 't.platform.test',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
    },
  });
  expect(response.statusCode).toBe(302);
}

/** What the worker's consumer stores for an order event. */
const orderEvent = (orderUuid: string, type: string) =>
  app.inEnvironment(() =>
    db.execute(sql`
      insert into attribution_signal (environment_id, event_id, event_type, order_id, occurred_at)
      values (${app.env.id}::uuid, ${newId()}::uuid, ${type}, ${orderUuid}::uuid, ${clock.now})`),
  );

async function placeOrder(
  customer: { uuid: string; email: string },
  amount: string,
  on = channel,
  currency = 'BAM',
) {
  const order = await world.order(on, [{ quantity: 1, unitGross: amount }], false, {
    customerId: customer.uuid,
    customerEmail: customer.email,
    currency,
  });
  await orderEvent(order.uuid, 'order.created');
  await attribute();
  return order;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'broadcasts',
    ...messaging.options,
    orders: orderDeps,
    broadcasts: { batchSize: BATCH },
  });
  admin = await app.seedKey([
    ...ORDER_TEST_PERMISSIONS,
    ...MESSAGING_PERMISSIONS,
    'segments:read',
    'segments:write',
    'segments:delete',
    'messages:send_broadcast',
    'payments:write',
    'payments:mark_as_paid',
    'payments:refund',
  ]);
  shop = await setUpMessaging(app, admin);
  await app.inEnvironment(() =>
    db.update(schema.messagingChannelConfig).set({ rate_limit_per_second: '1000' }),
  );
  template = await shop.template('news', '<a href="https://shop.test/sale">Sale</a>');
  world = orderWorld(app, () => admin, orderDeps);
  channel = await world.channel([]);
  await post(
    '/payment-gateway',
    {
      name: 'Cash on delivery',
      kind: 'manual',
      manual_settings: {
        method_type: 'cash_on_delivery',
        instructions_markdown: 'Pay the courier on delivery.',
      },
    },
    201,
  );
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('results of a one-time email (AC-F19-93)', () => {
  it('counts an order on day 4 for an email clicked on day 1, reduced by a refund', async () => {
    freshDay();
    const [buyer, opener, late] = await people(3, ['results']);
    if (!buyer || !opener || !late) throw new Error('no customers');
    const made = await draft('Sale', await audience('results'));
    await post(`/broadcast/${made.id}/send-now`);
    await run(made.id);
    expect((await broadcast(made.id)).status).toBe('sent');

    later(DAY);
    await click(buyer.email);
    await click(late.email);
    later(3 * DAY);
    const order = await placeOrder(buyer, '80.0000');
    // Opening alone does not count.
    await placeOrder(opener, '15.0000');
    // Ordered once only, however often the event comes.
    await orderEvent(order.uuid, 'order.paid');
    await orderEvent(order.uuid, 'order.created');
    await attribute();

    let result = await stats(made.id);
    expect(result).toMatchObject({ recipients: 3, sent: 3, clicked: 2, orders: 1 });
    expect(result.revenue).toEqual([{ currency: 'BAM', gross: '80.00', net: '80.00' }]);
    expect(result.attribution).toEqual({ click_window_hours: 120, open_window_hours: 0 });

    const paid = await post<{ id: string }>('/payment-transaction/create-manual', {
      order_id: order.id,
      method_type: 'cash_on_delivery',
      amount: '80.00',
      reason: 'Test payment',
    });
    payments.pay(order.uuid, '80.00', 'Visa', decodePublicId('txn', paid.id));
    await post(
      '/order-refund',
      {
        order_id: order.id,
        adjustment_amount: '30',
        reason_code: 'goodwill',
      },
      201,
    );
    await orderEvent(order.uuid, 'order.refunded');
    await attribute();
    result = await stats(made.id);
    expect(result.revenue).toEqual([{ currency: 'BAM', gross: '80.00', net: '50.00' }]);

    // Six days after the click is outside the window.
    later(3 * DAY);
    await placeOrder(late, '99.0000');
    expect((await stats(made.id)).orders).toBe(1);

    const list = await get<{ items: { id: string; summary: { orders: number } }[] }>('/broadcast');
    expect(list.items.find((item) => item.id === made.id)?.summary.orders).toBe(1);
  }, 120_000);

  it('takes a cancelled order out, and keeps currencies apart', async () => {
    freshDay();
    const [one, two] = await people(2, ['cancelled-order']);
    if (!one || !two) throw new Error('no customers');
    const made = await draft('Cancel', await audience('cancelled-order'));
    await post(`/broadcast/${made.id}/send-now`);
    await run(made.id);
    later(60 * 60_000);
    await click(one.email);
    await click(two.email);
    later(DAY);
    const euro = await app.seedChannel('EU1', 'EUR');
    const first = await placeOrder(one, '40.0000');
    await placeOrder(two, '25.0000', euro, 'EUR');
    expect((await stats(made.id)).revenue).toEqual([
      { currency: 'BAM', gross: '40.00', net: '40.00' },
      { currency: 'EUR', gross: '25.00', net: '25.00' },
    ]);

    await post(`/order/${first.id}/cancel`, { reason: 'customer_request' });
    await orderEvent(first.uuid, 'order.cancelled');
    await attribute();
    const result = await stats(made.id);
    expect(result.orders).toBe(1);
    expect(result.revenue).toEqual([{ currency: 'EUR', gross: '25.00', net: '25.00' }]);
  }, 120_000);

  it('gives the numbers of an automation and of each step', async () => {
    freshDay();
    const [shopper] = await people(1, ['journey']);
    if (!shopper) throw new Error('no customer');
    const journey = await post<{ id: string }>(
      '/journey',
      { name: 'Welcome', trigger_config: { type: 'event', event: 'order.created' } },
      201,
    );
    const journeyUuid = decodePublicId('jrn', journey.id) ?? '';
    await app.inEnvironment(async () => {
      const { row } = await enqueueMessage(
        resolveAutomationDependencies({ ...messaging.options.automations }),
        systemActor(),
        app.env.id,
        {
          channel: 'email',
          messageClass: 'marketing',
          sourceType: 'journey',
          customerId: shopper.uuid,
          templateId: decodePublicId('tpl', template) ?? '',
          topicId: decodePublicId('stp', shop.promotions) ?? '',
          journeyId: journeyUuid,
          nodeId: 'n_email',
          idempotencyKey: 'journey-step',
        },
      );
      return row;
    });
    await dispatchAll();
    later(60 * 60_000);
    await click(shopper.email);
    later(DAY);
    await placeOrder(shopper, '12.5000');

    const result = await get<{ total: Stats; steps: (Stats & { node_id: string })[] }>(
      `/journey/${journey.id}/results`,
    );
    expect(result.total).toMatchObject({ sent: 1, clicked: 1, orders: 1 });
    expect(result.steps).toEqual([expect.objectContaining({ node_id: 'n_email', orders: 1 })]);
    const { items } = await post<{ items: Stats[] }>('/journey/results-list', {
      journey_ids: [journey.id],
    });
    expect(items).toEqual([expect.objectContaining({ orders: 1, sent: 1 })]);
  }, 120_000);
});

describe('sending a one-time email', () => {
  it('schedules, refuses a time too soon and starts at the time', async () => {
    freshDay();
    await people(2, ['schedule']);
    const made = await draft('Later', await audience('schedule'));
    const soon = await call('POST', `/broadcast/${made.id}/schedule`, {
      send_at: new Date(clock.now.getTime() + 60_000).toISOString(),
    });
    expect(errorCode(soon)).toBe('BROADCAST_SCHEDULE_TOO_SOON');
    await post(`/broadcast/${made.id}/schedule`, {
      send_at: new Date(clock.now.getTime() + 3_600_000).toISOString(),
    });
    await advance();
    expect((await broadcast(made.id)).status).toBe('scheduled');
    later(3_600_000);
    await run(made.id);
    expect(await broadcast(made.id)).toMatchObject({ status: 'sent', recipient_count: 2 });
    expect(await app.eventsOf('broadcast.completed')).not.toHaveLength(0);
  }, 120_000);

  it('sends once to each customer with two workers at once, and never again after a crash', async () => {
    freshDay();
    const customers = await people(5, ['once']);
    const made = await draft('Once', await audience('once'));
    await post(`/broadcast/${made.id}/send-now`);
    await Promise.all([advance(), advance()]);

    // A worker dies between claiming an email and hearing from the provider.
    const [stuck] = (
      await app.inEnvironment(() =>
        db.execute<{ id: string; customer_id: string }>(
          sql`select id, customer_id from message
              where broadcast_id = ${decodePublicId('bct', made.id)}::uuid limit 1`,
        ),
      )
    ).rows;
    await app.inEnvironment(() =>
      dispatcher().dispatchOne(
        { id: app.env.id, organizationId: app.orgId, kind: 'production' },
        stuck?.id ?? '',
        systemActor(),
        () => undefined,
      ),
    );
    await Promise.all([
      dispatchTick(dispatcher(), clock.now),
      dispatchTick(dispatcher(), clock.now),
    ]);
    later(20 * 60_000);
    await run(made.id);
    expect((await broadcast(made.id)).status).toBe('sent');
    for (const customer of customers) {
      expect(sentTo(customer.email)).toHaveLength(customer.uuid === stuck?.customer_id ? 0 : 1);
    }
    expect(await stats(made.id)).toMatchObject({ recipients: 5, sent: 4, waiting: 0 });
  }, 120_000);

  it('pauses and resumes, and cancels what is left', async () => {
    freshDay();
    const customers = await people(4, ['pause']);
    const segment = await audience('pause');
    const made = await draft('Pause', segment);
    await post(`/broadcast/${made.id}/send-now`);
    await advance();
    await post(`/broadcast/${made.id}/pause`);
    const before = sends.length;
    await advance();
    await dispatchAll();
    expect(sends.length).toBe(before);
    later(2 * DAY);
    await post(`/broadcast/${made.id}/resume`);
    await run(made.id);
    expect(sends.length).toBe(before + customers.length);
    expect((await broadcast(made.id)).status).toBe('sent');

    const second = await draft('Cancel me', segment);
    await post(`/broadcast/${second.id}/send-now`);
    await advance();
    await post(`/broadcast/${second.id}/cancel`);
    await advance();
    await dispatchAll();
    expect(sends.length).toBe(before + customers.length);
    const result = await stats(second.id);
    expect(result).toMatchObject({ recipients: 4, sent: 0, waiting: 0, skipped: 4 });
    expect(result.skipped_by_reason).toEqual([{ reason: 'broadcast_cancelled', count: 4 }]);
    expect(errorCode(await call('POST', `/broadcast/${second.id}/resume`, {}))).toBe(
      'BROADCAST_STATE',
    );
  }, 120_000);

  it('is not readable or changeable from another environment', async () => {
    const counts = await runInScope(
      { kind: 'environment', organizationId: app.orgId, environmentId: newId() },
      async () =>
        Promise.all(
          [
            schema.broadcast,
            schema.broadcastRecipient,
            schema.conversionAttribution,
            schema.attributionSignal,
          ].map(async (table) => (await db.select().from(table)).length),
        ),
    );
    expect(counts).toEqual([0, 0, 0, 0]);
    const unknown = encodePublicId('bct', newId());
    expect((await call('GET', `/broadcast/${unknown}/stats`)).status).toBe(404);
  }, 120_000);

  it('keeps an audience a scheduled email uses', async () => {
    freshDay();
    await people(1, ['kept']);
    const segment = await audience('kept');
    const made = await draft('Kept', segment);
    await post(`/broadcast/${made.id}/schedule`, {
      send_at: new Date(clock.now.getTime() + DAY).toISOString(),
    });
    expect(errorCode(await call('DELETE', `/segment/${segment}`))).toBe('DEPENDENCY');
    await post(`/broadcast/${made.id}/unschedule`);
    expect((await call('DELETE', `/segment/${segment}`)).status).toBe(200);
  }, 120_000);
});

describe('who is skipped (AC-F19-92)', () => {
  it('says 150 of 1,000 will be skipped for the limit, and the results list them', async () => {
    freshDay();
    await people(150, ['all', 'first']);
    await people(850, ['all']);
    const first = await draft('Earlier', await audience('first'));
    await post(`/broadcast/${first.id}/send-now`);
    await run(first.id);
    await post(
      '/frequency-cap-policy',
      { name: 'One a week', channel: 'email', max_messages: 1, window_seconds: 7 * 24 * 3600 },
      201,
    ).catch(() => undefined);
    later(DAY);

    const everyone = await audience('all');
    const preview = await post<Preview>('/broadcast/preview-audience', {
      audience: { include_segment_ids: [everyone] },
    });
    expect(preview).toMatchObject({ count: 1000, will_receive: 850, skipped: 150 });
    expect(preview.skipped_by_reason).toEqual([{ reason: 'frequency_cap', count: 150 }]);

    const made = await draft('Everyone', everyone);
    await post(`/broadcast/${made.id}/send-now`);
    await run(made.id);
    const result = await stats(made.id);
    expect(result).toMatchObject({ recipients: 1000, sent: 850, skipped: 150, waiting: 0 });
    expect(result.skipped_by_reason).toEqual([{ reason: 'frequency_cap', count: 150 }]);
  }, 600_000);
});
