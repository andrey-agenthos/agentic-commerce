import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoFulfillment } from '../src/orders/auto-fulfill.js';
import { recomputePayment } from '../src/orders/payment-status.js';
import { resolveOrderDependencies } from '../src/orders/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';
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
 * F18.7 automatic fulfillments (§8.10): a paid digital line is fulfilled and delivered with a
 * download link (AC-F18-15); a hold defers it; service lines follow `auto_fulfill_services`.
 */

const payments = new MemoryPayments();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
};
const resolved = resolveOrderDependencies(deps);
const auto = autoFulfillment(resolved);

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);

async function variantOf(kind: 'digital' | 'service') {
  const type = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName(kind),
      kind,
      has_variants: true,
      is_shipping_required: false,
    }),
    201,
  ).id;
  const made = await post('/product', {
    product_type: type,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `AF-${randomUUID().slice(0, 8)}` }],
  });
  const variant = (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
  if (kind === 'digital') {
    ok(
      await app.call(admin, 'PUT', `/digital-content/${variant}`, {
        external_url: 'https://files.example.com/book.epub',
      }),
    );
  }
  return variant;
}

/** A paid order of one line of `kind` on a fresh channel with `settings`. */
async function paidOrder(kind: 'digital' | 'service', settings: Json = {}) {
  const variant = await variantOf(kind);
  const channel = await world.channel([], settings);
  const order = await world.order(
    channel,
    [
      {
        variantId: decodePublicId('var', variant) as string,
        productTypeKind: kind,
        isShippingRequired: false,
        quantity: 1,
        unitGross: '12.0000',
      },
    ],
    false,
  );
  payments.charge(order.uuid, '12.00');
  await app.inEnvironment(() =>
    db.transaction(() =>
      recomputePayment(
        resolved,
        { requestId: 'req_test', principal: { actor: { type: 'system', id: null } } },
        order.uuid,
      ),
    ),
  );
  return order;
}

const fulfillmentsOf = (orderUuid: string) =>
  app.inEnvironment(
    async () =>
      (
        await db.execute<{ status: string; source: string; delivery_type: string }>(sql`
        select status, source, delivery_type from order_fulfillment where order_id = ${orderUuid}::uuid`)
      ).rows,
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-auto-fulfill', orders: deps });
  admin = await app.seedKey([...ORDER_TEST_PERMISSIONS, 'orders:release_hold']);
  world = orderWorld(app, () => admin, deps);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('automatic fulfillments (F18.7)', () => {
  it('AC-F18-15: a paid digital line is fulfilled, delivered and gets a download link', async () => {
    const order = await paidOrder('digital');
    expect(await auto.tick()).toBeGreaterThanOrEqual(1);
    expect(await fulfillmentsOf(order.uuid)).toEqual([
      { status: 'delivered', source: 'auto_digital', delivery_type: 'digital' },
    ]);
    const view = ok<{ status: string }>(await app.call(admin, 'GET', `/order/${order.id}`));
    expect(view.status).toBe('fulfilled');
    const links = ok<{ items: { status: string }[] }>(
      await app.call(admin, 'GET', `/digital-download-link?order_id=${order.id}`),
    );
    expect(links.items).toEqual([expect.objectContaining({ status: 'active' })]);
    // Nothing is left: a second run does not fulfil again.
    await auto.tick();
    expect(await fulfillmentsOf(order.uuid)).toHaveLength(1);
  });

  it('a hold defers it; services follow auto_fulfill_services', async () => {
    const held = await paidOrder('digital');
    ok(await post(`/order/${held.id}/place-hold`, { reason: 'manual', note: 'Check' }));
    await auto.tick();
    expect(await fulfillmentsOf(held.uuid)).toEqual([]);
    ok(await post(`/order/${held.id}/release-hold`, {}));
    await auto.tick();
    expect(await fulfillmentsOf(held.uuid)).toHaveLength(1);

    const off = await paidOrder('service');
    await auto.tick();
    expect(await fulfillmentsOf(off.uuid)).toEqual([]);

    const on = await paidOrder('service', { auto_fulfill_services: true });
    await auto.tick();
    expect(await fulfillmentsOf(on.uuid)).toEqual([
      { status: 'delivered', source: 'auto_service', delivery_type: 'none' },
    ]);
  });
});
