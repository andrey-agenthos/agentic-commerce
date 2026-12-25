import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dispatchTick, MessageDispatcher } from '../src/automations/sending.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InventoryModule } from '../src/inventory/inventory.module.js';
import type { NotificationService } from '../src/inventory/notifications.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { errorOf, startCatalogApp, uniqueName, type CatalogApp } from './support/catalog-app.js';
import { fakeMessaging, MESSAGING_PERMISSIONS, ok, setUpMessaging } from './support/journey-app.js';

/**
 * F10.12 notify-me through the real F19 pipeline: requests wait while no email can go out, then
 * the notification `stock.back_in_stock` brings the product's name, picture and link in the
 * request's language; the admin list masks contact details, the summary shows what waits.
 */

const messaging = fakeMessaging(new Date());
const { clock, sends } = messaging;
let app: CatalogApp;
let admin: string;
let viewer: string;
let channel: { id: string; uuid: string };
let warehouse: string;
let typeId: string;
let service: NotificationService;

type Request = {
  id: string;
  status: string;
  email: string | null;
  customer_id: string | null;
  customer_name: string | null;
  product_name: string;
  message_id: string | null;
};
type Summary = {
  email_delivery: string;
  items: {
    variant_id: string;
    product_name: string;
    thumbnail: string | null;
    state: string | null;
    quantity_sellable: number;
    pending_count: number;
  }[];
};

const post = (url: string, body: Record<string, unknown> = {}) =>
  app.call(admin, 'POST', url, body);
const requests = async (variant: string, key = admin) =>
  ok<{ items: Request[] }>(
    await app.call(key, 'GET', `/stock-notification-request?variant_id=${variant}`),
  ).items;
const summary = async () =>
  ok<Summary>(await post('/stock-notification-request/summary', { channel_id: channel.id }));

/** A product with a picture and a Bosnian name, out of stock. */
async function product() {
  const name = uniqueName('Kettlebell');
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', {
      product_type: typeId,
      name,
      primary_category: encodePublicId('cat', randomUUID()),
      variants: [{ sku: `KB-${randomUUID().slice(0, 8)}` }],
    }),
    201,
  );
  const id = decodePublicId('prd', made.id) ?? '';
  const slug = `girja-${randomUUID().slice(0, 8)}`;
  await app.inEnvironment(async () => {
    const [asset] = await db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'kettlebell',
        extension: 'jpg',
        mime_type: 'image/jpeg',
        width: 1200,
        height: 1200,
      })
      .returning();
    if (!asset) throw new Error('no asset');
    await db
      .insert(schema.productMedia)
      .values({ product_id: id, asset_id: asset.id, role: 'gallery' });
    await db
      .insert(schema.productTranslation)
      .values({ product_id: id, locale: 'bs', name: `Girja ${slug}`, slug, source_hash: 'x' });
  });
  return { variant: made.variants[0]?.id ?? '', name, localName: `Girja ${slug}`, slug };
}

const ask = async (variant: string, to: Record<string, unknown>) =>
  ok<Request>(
    await post('/stock-notification-request', {
      variant_id: variant,
      channel_id: channel.id,
      consent: { source: 'admin_phone' },
      ...to,
    }),
    201,
  );
const restock = async (variant: string) =>
  ok(
    await post('/inventory/adjust', {
      items: [{ variant_id: variant, warehouse_id: warehouse, delta: 5, reason_code: 'found' }],
    }),
  );
const deliver = () =>
  dispatchTick(app.app.get(MessageDispatcher, { strict: false }), (clock.now = new Date()));

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'notify-me-messages', ...messaging.options });
  admin = await app.seedKey([
    ...MESSAGING_PERMISSIONS,
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:write_notifications',
    'channels:read',
    'channels:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  viewer = await app.seedKey(['inventory:read']);
  service = app.app.get(InventoryModule, { strict: false }).notifications;
  channel = await app.seedChannel('NMM', 'BAM');
  await app.inEnvironment(async () => {
    await provisionMedia();
    await db.insert(schema.environmentLocale).values({ locale: 'bs', sort_order: 1 });
    await db
      .update(schema.channel)
      .set({
        storefront_base_url: 'https://shop.test',
        url_templates: { product: '{base_url}/p/{product_slug}' },
      })
      .where(sql`${schema.channel.id} = ${channel.uuid}`);
  });
  warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Notify WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: [warehouse],
    }),
  );
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('back-in-stock messages (F10.12)', () => {
  it('keeps requests waiting until email is set up, then sends the product in the language of the request', async () => {
    const item = await product();
    await ask(item.variant, { email: 'guest@example.com', locale: 'bs' });
    const waiting = (await summary()).items.find((row) => row.variant_id === item.variant);
    expect(waiting).toMatchObject({ product_name: item.name, pending_count: 1 });
    expect(waiting?.thumbnail).toMatch(/^ast_/);
    expect((await summary()).email_delivery).toBe('not_configured');

    await restock(item.variant);
    await service.tick();
    expect((await requests(item.variant))[0]).toMatchObject({ status: 'pending' });

    await setUpMessaging(app, admin);
    expect((await summary()).email_delivery).toBe('ready');
    await service.tick();
    const [sent] = await requests(item.variant);
    expect(sent).toMatchObject({ status: 'notified', product_name: item.name });
    expect(sent?.message_id).toMatch(/^msg_/);
    const [message] = await app.inEnvironment(() =>
      db.select({ data: schema.message.render_data }).from(schema.message),
    );
    expect(message?.data).toMatchObject({
      product: { name: item.localName, url: `https://shop.test/p/${item.slug}` },
      variant: { id: item.variant },
    });
    ok(await app.call(admin, 'GET', `/message/${sent?.message_id ?? ''}`));

    await deliver();
    expect(sends).toHaveLength(1);
    const email = sends[0]?.input as { to: { email: string }[]; subject: string; html: string };
    expect(email.to[0]?.email).toBe('guest@example.com');
    expect(email.subject).toContain(item.localName);
    expect(email.html).toContain('<img src="');
    // Each request is answered once.
    await service.tick();
    await deliver();
    expect(sends).toHaveLength(1);
  });

  it('waits while the notification is off', async () => {
    const item = await product();
    await ask(item.variant, { email: 'off@example.com' });
    await restock(item.variant);
    const set = (is_enabled: boolean) =>
      app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'stock.back_in_stock',
        channel: 'email',
        is_enabled,
      });
    ok(await set(false));
    expect((await summary()).email_delivery).toBe('off');
    await service.tick();
    expect((await requests(item.variant))[0]?.status).toBe('pending');
    ok(await set(true));
    await service.tick();
    expect((await requests(item.variant))[0]?.status).toBe('notified');
  });

  it('writes to the address of the request, not to the one of the account', async () => {
    const item = await product();
    const customer = ok<{ id: string }>(
      await post('/customer', { email: 'account@example.com', first_name: 'Ana', last_name: 'K' }),
      201,
    ).id;
    await ask(item.variant, { customer_id: customer });
    await ask(item.variant, { customer_id: customer, email: 'other@example.com' });
    await restock(item.variant);
    await service.tick();
    sends.length = 0;
    await deliver();
    expect(sends.map((sent) => (sent.input['to'] as { email: string }[])[0]?.email).sort()).toEqual(
      expect.arrayContaining(['account@example.com', 'other@example.com']),
    );

    const mine = await app.inEnvironment(() =>
      service.handlers.listMine({}, {
        customer: { customerId: decodePublicId('cus', customer) },
      } as unknown as OperationContext),
    );
    expect(mine.items).toHaveLength(2);
    expect(mine.items[0]).toMatchObject({ product_name: item.name, status: 'notified' });
    expect(mine.items[0]?.image_url).toMatch(/^https?:/);
  });

  it('masks contact details without customers:read and refuses to look a person up', async () => {
    const item = await product();
    const customer = ok<{ id: string }>(
      await post('/customer', { email: 'mira@example.com', first_name: 'Mira' }),
      201,
    ).id;
    await ask(item.variant, { customer_id: customer });
    expect((await requests(item.variant))[0]).toMatchObject({
      email: 'mira@example.com',
      customer_name: 'Mira',
    });
    expect((await requests(item.variant, viewer))[0]).toMatchObject({
      email: 'm***@example.com',
      customer_name: null,
    });
    const lookup = await app.call(
      viewer,
      'GET',
      '/stock-notification-request?email=mira@example.com',
    );
    expect(errorOf(lookup)?.code).toBe('PERMISSION_DENIED');
    const later = new Date(Date.now() + 60_000).toISOString();
    const filtered = ok<{ items: Request[] }>(
      await app.call(
        admin,
        'GET',
        `/stock-notification-request?variant_id=${item.variant}&created_from=${later}`,
      ),
    );
    expect(filtered.items).toHaveLength(0);
  });
});
