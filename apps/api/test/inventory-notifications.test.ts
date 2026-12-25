import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { notificationService } from '../src/inventory/notifications.js';
import {
  resolveInventoryDependencies,
  type BackInStockDelivery,
  type BackInStockMessage,
  type BackInStockOutcome,
  type BackInStockSender,
} from '../src/inventory/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.12 notify-me: AC-F10-30 (100 waiting, ratio 3, 5 sellable → the 15 oldest are notified, the
 * rest wait; after the cooldown another wave), AC-F10-31 (subscribing again answers the pending
 * request), ALREADY_AVAILABLE, the summary and staff cancellation.
 */

class FakeSender implements BackInStockSender {
  readonly configured = true;
  readonly sent: BackInStockMessage[] = [];
  delivery(): Promise<BackInStockDelivery> {
    return Promise.resolve('ready');
  }
  send(
    _environmentId: string,
    _actor: unknown,
    message: BackInStockMessage,
  ): Promise<BackInStockOutcome> {
    this.sent.push(message);
    return Promise.resolve({ status: 'queued', messageId: randomUUID() });
  }
  recordConsent(): Promise<string | null> {
    return Promise.resolve('back_in_stock:subscribed');
  }
}

const sender = new FakeSender();
let app: CatalogApp;
let admin: string;
let pk: string;
let typeId: string;
let ip = 10;
let sequence = 0;

type Result = { status: number; body: Json };
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
async function sf(path: string, body: Json): Promise<Result> {
  const response = await app.app.inject({
    method: 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    payload: body,
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const query = <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
  app.inEnvironment(() => db.execute<T>(text));

async function setup() {
  const wh = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Notify WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;
  const channel = await app.seedChannel(`NM${String((sequence += 1))}`, 'BAM');
  ok(await post('/channel-warehouse/assign', { channel_id: channel.id, warehouse_ids: [wh] }));
  ok(
    await app.call(admin, 'PATCH', `/channel-inventory-settings/${channel.id}`, {
      stock_notification_batch_ratio: 3,
      stock_notification_cooldown_minutes: 1,
    }),
  );
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `NM-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  const variant = (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
  return { wh, channel, variant };
}

const statuses = async (variant: string) =>
  (
    await query<{ status: string; n: number }>(sql`
      select status, count(*)::int as n from stock_notification_request
      where variant_id = ${decodePublicId('var', variant) ?? ''} group by status`)
  ).rows.reduce<Record<string, number>>((all, row) => ({ ...all, [row.status]: row.n }), {});

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'inventory-notifications',
    inventory: { backInStock: sender },
  });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'inventory:write_notifications',
    'customers:read',
    'channels:read',
    'channels:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('notify-me (F10.12)', () => {
  it('dispatches FIFO waves sized by sellable × ratio (AC-F10-30, AC-F10-31)', async () => {
    const { wh, channel, variant } = await setup();
    const subscribe = (email: string) =>
      sf('/stock-notification/subscribe', {
        variant_id: variant,
        channel: channel.id,
        email,
        consent_text_version: 'v1',
      });
    const first = ok<{ id: string; status: string }>(await subscribe('first@example.com'));
    expect(first.status).toBe('pending');
    // AC-F10-31: the same address answers the pending request.
    expect(ok<{ id: string }>(await subscribe('FIRST@example.com')).id).toBe(first.id);

    // 99 more, oldest first.
    const variantId = decodePublicId('var', variant) ?? '';
    const product = await query<{ product_id: string }>(
      sql`select product_id from product_variant where id = ${variantId}`,
    );
    const base = Date.now() - 60 * 60 * 1000;
    await app.inEnvironment(() =>
      db.insert(schema.stockNotificationRequest).values(
        Array.from({ length: 99 }, (_, index) => ({
          variant_id: variantId,
          product_id: product.rows[0]?.product_id ?? '',
          channel_id: channel.uuid,
          email: `waiting-${String(index)}@example.com`,
          locale: 'en',
          source: 'api' as const,
          expires_at: new Date(Date.now() + 86_400_000),
          cancel_token_hash: 'x',
          created_at: new Date(base + index * 1000),
        })),
      ),
    );
    expect((await statuses(variant))['pending']).toBe(100);

    ok(
      await post('/inventory/adjust', {
        items: [{ variant_id: variant, warehouse_id: wh, delta: 5, reason_code: 'found' }],
      }),
    );
    const service = notificationService(resolveInventoryDependencies({ backInStock: sender }));
    await service.tick();
    expect(await statuses(variant)).toMatchObject({ notified: 15, pending: 85 });
    const firstWave = sender.sent.filter(
      (message) => (message.data['variant'] as { id: string }).id === variant,
    );
    expect(firstWave).toHaveLength(15);
    expect(firstWave[0]?.email).toBe('waiting-0@example.com');

    // Within the cooldown nothing more goes out; after it another wave is computed.
    await service.tick();
    expect((await statuses(variant))['notified']).toBe(15);
    await query(sql`update stock_notification_request set queued_at = now() - interval '2 minutes'
      where variant_id = ${variantId} and queued_at is not null`);
    await service.tick();
    expect(await statuses(variant)).toMatchObject({ notified: 30, pending: 70 });

    // Purchasable now: new requests are refused.
    const refused = await subscribe('late@example.com');
    expect(errorOf(refused)?.code).toBe('ALREADY_AVAILABLE');
    const dispatched = await app.eventsOf('inventory.stock_notification.dispatched');
    expect(
      dispatched.filter((e) => (e.data as { variant_id: string }).variant_id === variant),
    ).toHaveLength(2);
  });

  it('summarizes demand and lets staff cancel requests', async () => {
    const { channel, variant } = await setup();
    const created = ok<{ id: string; status: string }>(
      await post('/stock-notification-request', {
        variant_id: variant,
        channel_id: channel.id,
        email: 'phone-call@example.com',
        consent: { source: 'admin_phone' },
      }),
      201,
    );
    const summary = ok<{ items: { variant_id: string; pending_count: number }[] }>(
      await post('/stock-notification-request/summary', { channel_id: channel.id }),
    );
    expect(summary.items.find((item) => item.variant_id === variant)?.pending_count).toBe(1);
    const cancelled = ok<{ results: { status: string | null; error: string | null }[] }>(
      await post('/stock-notification-request/cancel', { ids: [created.id] }),
    );
    expect(cancelled.results[0]).toMatchObject({ status: 'cancelled', error: null });
    const listed = ok<{ items: { id: string; status: string }[] }>(
      await app.call(admin, 'GET', `/stock-notification-request?channel_id=${channel.id}`),
    );
    expect(listed.items.find((item) => item.id === created.id)?.status).toBe('cancelled');
  });
});
