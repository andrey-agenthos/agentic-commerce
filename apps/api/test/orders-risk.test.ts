import { riskLevelOf } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RiskAppAssessment } from '../src/orders/ports.js';
import { resolveOrderDependencies } from '../src/orders/ports.js';
import { builtInScore, reachesHold, riskService } from '../src/orders/risk.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import {
  MemoryPayments,
  ObservedRefunds,
  ObservedReleases,
  ORDER_TEST_PERMISSIONS,
  numbering,
  ok,
  orderWorld,
} from './support/order-fixtures.js';

/**
 * F18.15 risk and holds (§8.15): the built-in score and levels, the hold threshold
 * (AC-F18-35 with the risk app), the fail-open app path, and `order.place_hold` /
 * `order.release_hold` with their effects (BR-F18-17, BR-F18-19).
 */

/** The channel risk app, scripted per test (null = no answer, fail-open). */
const riskApp = {
  answer: null as RiskAppAssessment | null,
  calls: [] as { appId: string; request: Record<string, unknown> }[],
  assess(appId: string, request: Record<string, unknown>) {
    this.calls.push({ appId, request });
    return Promise.resolve(this.answer);
  },
};
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments: new MemoryPayments(),
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
  riskApps: riskApp,
};
const risk = riskService(resolveOrderDependencies(deps));

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

type OrderBody = {
  status: string;
  is_on_hold: boolean;
  hold: { reason: string; note: string | null } | null;
  risk: { level: string; score: string | null; signals: { code: string; source: string }[] };
  available_actions: string[];
};

const get = (url: string) => app.call(admin, 'GET', url);
const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const assessAll = () =>
  app.inEnvironment(() =>
    risk.runEnvironment({
      organizationId: app.orgId,
      storeId: app.env.storeId,
      environmentId: app.env.id,
    }),
  );
const eventsFor = async (type: string, orderUuid: string) =>
  (await app.eventsOf(type)).filter((event) => event.subject_id === orderUuid);
const line = [{ quantity: 1, unitGross: '25.0000' }];

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-risk', orders: deps });
  admin = await app.seedKey(ORDER_TEST_PERMISSIONS);
  world = orderWorld(app, () => admin, deps);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('§8.15 score (pure)', () => {
  it('sums the weights up to 100 and maps levels', () => {
    expect(builtInScore([])).toBe(0);
    expect(builtInScore(['disposable_email'])).toBe(25);
    expect(
      builtInScore(['velocity_email', 'velocity_ip', 'freight_forwarder', 'po_box_high_value']),
    ).toBe(100);
    expect([riskLevelOf(29), riskLevelOf(30), riskLevelOf(69), riskLevelOf(70)]).toEqual([
      'low',
      'medium',
      'medium',
      'high',
    ]);
    expect(reachesHold('medium', 'high')).toBe(false);
    expect(reachesHold('high', 'high')).toBe(true);
    expect(reachesHold('medium', 'medium')).toBe(true);
    expect(reachesHold('high', 'none')).toBe(false);
  });
});

describe('built-in assessment', () => {
  it('a disposable email is a low risk; nothing is held', async () => {
    const channel = await world.channel([], { hold_risk_level: 'high' });
    const order = await world.order(channel, line, false, {
      customerEmail: 'someone@mailinator.com',
    });
    await assessAll();
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.risk).toMatchObject({ level: 'low', score: '25.00' });
    expect(body.risk.signals.map((s) => s.code)).toEqual(['disposable_email']);
    expect(body.is_on_hold).toBe(false);
    const assessed = await eventsFor('order.risk_assessed', order.uuid);
    expect(assessed[0]?.data).toMatchObject({ level: 'low', provider: 'built_in' });
    // Assessed once.
    await assessAll();
    expect(await eventsFor('order.risk_assessed', order.uuid)).toHaveLength(1);
  });

  it('velocity reaches the medium threshold: the order is held for risk review', async () => {
    const channel = await world.channel([], { hold_risk_level: 'medium' });
    const orders = [];
    for (let i = 0; i < 4; i += 1) {
      orders.push(await world.order(channel, line, false, { customerEmail: 'fast@example.com' }));
    }
    await assessAll();
    const last = orders[3] as (typeof orders)[number];
    const body = ok<OrderBody>(await get(`/order/${last.id}`));
    expect(body.risk.level).toBe('medium');
    expect(body.risk.signals.map((s) => s.code)).toContain('velocity_email');
    expect(body).toMatchObject({ is_on_hold: true, hold: { reason: 'risk_review' } });
    expect(body.available_actions).not.toContain('fulfill');
    expect(await eventsFor('order.hold_placed', last.uuid)).toHaveLength(1);
    // BR-F18-19: a hold blocks fulfillment.
    expect(
      errorOf(
        await post(`/order/${last.id}/fulfill`, {
          lines: [{ order_line_id: last.lines[0], quantity: 1 }],
        }),
      )?.code,
    ).toBe('ORDER_ON_HOLD');
  });
});

describe('risk app (order.assess_risk)', () => {
  it('AC-F18-35: a high answer at hold_risk_level high holds the order', async () => {
    const channel = await world.channel([], { hold_risk_level: 'high' });
    const appId = '0190a0a0-0000-7000-8000-000000000001';
    await app.inEnvironment(() =>
      db.execute(
        sql`update channel_order_settings set risk_app_id = ${appId}::uuid where channel_id = ${channel.uuid}`,
      ),
    );
    riskApp.answer = {
      level: 'high',
      score: 88,
      signals: [{ code: 'card_bin_mismatch', label: 'BIN country differs', severity: 'high' }],
      recommendation: 'accept',
    };
    const order = await world.order(channel, line, false);
    await assessAll();
    riskApp.answer = null;
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.risk).toMatchObject({ level: 'high', score: '88.00' });
    expect(body.risk.signals[0]).toMatchObject({ code: 'card_bin_mismatch', source: 'app' });
    expect(body).toMatchObject({ is_on_hold: true, hold: { reason: 'risk_review' } });
    const call = riskApp.calls.find((entry) => (entry.request['order'] as Json)['id'] === order.id);
    expect(call?.appId).toBe(appId);
  });

  it('fail-open: no answer falls back to the built-in score', async () => {
    const channel = await world.channel([], { hold_risk_level: 'high' });
    await app.inEnvironment(() =>
      db.execute(
        sql`update channel_order_settings set risk_app_id = gen_random_uuid() where channel_id = ${channel.uuid}`,
      ),
    );
    const order = await world.order(channel, line, false);
    await assessAll();
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.risk.level).toBe('low');
    expect((await eventsFor('order.risk_assessed', order.uuid))[0]?.data).toMatchObject({
      provider: 'built_in',
    });
  });
});

describe('order.place_hold / order.release_hold', () => {
  it('holds block confirmation; releasing needs orders:release_hold and resumes auto-confirm', async () => {
    const channel = await world.channel([], { auto_confirm_orders: false });
    const order = await world.order(channel, line, false);
    const held = ok<OrderBody>(
      await post(`/order/${order.id}/place-hold`, { reason: 'manual', note: 'Check address' }),
    );
    expect(held).toMatchObject({
      is_on_hold: true,
      hold: { reason: 'manual', note: 'Check address' },
    });
    expect(held.available_actions).not.toContain('confirm');
    expect(errorOf(await post(`/order/${order.id}/confirm`))?.code).toBe('ORDER_ON_HOLD');
    expect(errorOf(await post(`/order/${order.id}/place-hold`, { reason: 'manual' }))?.code).toBe(
      'STATE_TRANSITION',
    );
    expect(errorOf(await post(`/order/${order.id}/release-hold`))?.code).toBe('PERMISSION_DENIED');

    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/order-settings`, {
        auto_confirm_orders: true,
      }),
    );
    const releaser = await app.seedKey([...ORDER_TEST_PERMISSIONS, 'orders:release_hold']);
    const released = ok<OrderBody>(await post(`/order/${order.id}/release-hold`, {}, releaser));
    expect(released).toMatchObject({ is_on_hold: false, hold: null, status: 'unfulfilled' });
    expect(await eventsFor('order.hold_released', order.uuid)).toHaveLength(1);
    expect(await eventsFor('order.confirmed', order.uuid)).toHaveLength(1);
    expect(errorOf(await post(`/order/${order.id}/release-hold`, {}, releaser))?.code).toBe(
      'STATE_TRANSITION',
    );
  });
});
