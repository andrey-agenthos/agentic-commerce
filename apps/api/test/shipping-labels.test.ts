import { decodePublicId, type ShipmentLabel } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseAuditWriter } from '../src/audit/writer.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { createAsset } from '../src/media/index.js';
import type { LabelFileInput, LabelFiles } from '../src/shipping/labels/ports.js';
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
 * F17.10 shipping labels against a mock InPost adapter (no carrier API): purchase onto an F18
 * fulfillment (AC-F17-24), idempotency (AC-F17-25), void rules (AC-F17-26), the permission
 * (AC-F17-30), a refused purchase, quotes, download and bulk purchase.
 */

const fake = {
  fail: false,
  purchases: [] as Record<string, unknown>[],
  voids: 0,
  sequence: 0,
};

const mockInpost: Adapter = {
  call(method, _context, input) {
    switch (method) {
      case 'test_connection':
        return Promise.resolve({ ok: true, account: { id: 'acc-1', name: 'Shop' }, warnings: [] });
      case 'get_capabilities':
        return Promise.resolve({
          capabilities: ['rates.quote', 'labels.purchase', 'labels.void', 'cod'],
        });
      case 'list_services':
        return Promise.resolve({
          services: [
            { code: 'inpost_courier_standard', name: 'Kurier InPost', type: 'courier' },
            { code: 'inpost_courier_express', name: 'Kurier Express', type: 'courier' },
          ],
        });
      case 'get_rates':
        return Promise.resolve({
          rates: [
            {
              service_code: 'inpost_courier_standard',
              amount: { amount: '14.50', currency: 'PLN' },
              estimated_days: { min: 1, max: 2 },
              carrier_reference: 'rate-1',
            },
            {
              service_code: 'inpost_courier_express',
              amount: { amount: '25.00', currency: 'PLN' },
            },
          ],
        });
      case 'purchase_label': {
        fake.purchases.push(input as Record<string, unknown>);
        if (fake.fail) {
          return Promise.resolve({
            error: {
              code: 'ADDRESS_INVALID',
              message: 'recipient.phone is required',
              retryable: false,
            },
          });
        }
        fake.sequence += 1;
        const number = `62001234567890${String(fake.sequence).padStart(8, '0')}`;
        return Promise.resolve({
          carrier_shipment_id: `shp-${String(fake.sequence)}`,
          tracking_numbers: [number],
          tracking_url: `https://inpost.pl/sledzenie-przesylek?number=${number}`,
          labels: [
            {
              package_index: 0,
              document: { content_type: 'application/pdf', data_base64: 'JVBERi0xLjQ=' },
            },
          ],
          cost: { amount: '14.50', currency: 'PLN' },
        });
      }
      case 'void_label':
        fake.voids += 1;
        return Promise.resolve({
          voided: true,
          refund_expected: { amount: '14.50', currency: 'PLN' },
        });
      default:
        return Promise.resolve({ error: { code: 'UNSUPPORTED', message: 'no', retryable: false } });
    }
  },
};

/** Stores label files as asset rows (F09 has no byte store contract yet) and signs fake URLs. */
class MemoryLabelFiles implements LabelFiles {
  readonly stored = new Map<string, LabelFileInput>();
  async store(input: LabelFileInput, context: OperationContext): Promise<string> {
    const asset = await createAsset(
      {
        kind: 'document',
        source: 'upload',
        status: 'ready',
        visibility: 'private',
        name: input.filename,
      },
      context,
      new DatabaseAuditWriter(),
    );
    this.stored.set(asset.id, input);
    return asset.id;
  }
  signedUrl(assetId: string, filename: string) {
    return Promise.resolve({
      url: `https://files.test/${assetId}/${filename}`,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    });
  }
}

const payments = new MemoryPayments();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
};
const files = new MemoryLabelFiles();

let app: CatalogApp;
let admin: string;
let noLabels: string;
let world: ReturnType<typeof orderWorld>;
let account: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

const SHIPPING_ADDRESS = {
  first_name: 'Ana',
  last_name: 'Kovač',
  street_address_1: 'Gundulićeva 5',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
  phone: '+38765111222',
};

type FulfillmentBody = {
  id: string;
  status: string;
  tracking_number: string | null;
  carrier: string | null;
};

/** A paid order of 2 units with one fulfillment in `fulfilled`. */
async function fulfilledOrder(settings: Json = {}) {
  const wh = await world.warehouse();
  const channel = await world.channel([wh], settings);
  const variant = await world.variant();
  await world.setStock(variant, wh.id, 10);
  const order = await world.order(
    channel,
    [{ variantId: decodePublicId('var', variant) as string, quantity: 2, unitGross: '40.0000' }],
    true,
    { shippingAddress: SHIPPING_ADDRESS },
  );
  payments.charge(order.uuid, '80.00');
  const body = ok<{ fulfillments: FulfillmentBody[] }>(
    await post(`/order/${order.id}/fulfill`, {
      lines: [{ order_line_id: order.lines[0], quantity: 2 }],
    }),
  );
  const fulfillment = body.fulfillments[0] as FulfillmentBody;
  return { order, fulfillment };
}

const fulfillmentOf = async (orderId: string, id: string) =>
  ok<{ fulfillments: FulfillmentBody[] }>(await get(`/order/${orderId}`)).fulfillments.find(
    (entry) => entry.id === id,
  ) as FulfillmentBody;

const purchase = (fulfillmentId: string, extra: Json = {}) =>
  post('/shipment-label/purchase', {
    fulfillment_id: fulfillmentId,
    carrier_account_id: account,
    service_code: 'inpost_courier_standard',
    ...extra,
  });

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-labels',
    kind: 'staging',
    orders: deps,
    integrations: { adapters: new AdapterRegistry().register('inpost', mockInpost) },
    shipping: { labelFiles: files },
  });
  const shipping = [
    'shipping:read',
    'shipping:write',
    'shipping:carriers',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ];
  admin = await app.seedKey([...ORDER_TEST_PERMISSIONS, ...shipping, 'shipping:labels']);
  noLabels = await app.seedKey([...ORDER_TEST_PERMISSIONS, ...shipping]);
  world = orderWorld(app, () => admin, deps);
  const connection = ok<{ id: string }>(
    await post('/integration-connection', {
      name: 'InPost sandbox',
      definition_key: 'inpost',
      credentials: { api_token: 'token-123456', organization_id: 'org-1' },
    }),
    201,
  ).id;
  account = ok<{ id: string; capabilities: { labels: boolean } }>(
    await post('/carrier-account', {
      name: 'InPost labels',
      integration_connection_id: connection,
    }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('shipment_label.purchase (§8.14)', () => {
  it('AC-F17-30: without shipping:labels the purchase is PERMISSION_DENIED', async () => {
    const { fulfillment } = await fulfilledOrder();
    const result = await app.call(noLabels, 'POST', '/shipment-label/purchase', {
      fulfillment_id: fulfillment.id,
      carrier_account_id: account,
      service_code: 'inpost_courier_standard',
    });
    expect(result.status).toBe(403);
    expect(errorOf(result)?.code).toBe('PERMISSION_DENIED');
  });

  it('AC-F17-24: a purchased label sets the fulfillment tracking, ships it and emits the event', async () => {
    const { order, fulfillment } = await fulfilledOrder();
    const before = fake.purchases.length;
    const label = ok<ShipmentLabel>(await purchase(fulfillment.id));
    expect(label).toMatchObject({
      status: 'purchased',
      carrier: 'inpost',
      service_code: 'inpost_courier_standard',
      service_name: 'Kurier InPost',
      fulfillment_id: fulfillment.id,
      order_id: order.id,
      cost: { amount: '14.5000', currency: 'PLN' },
      has_label_file: true,
      tracking_status: 'label_created',
      label_format: 'pdf',
    });
    expect(label.tracking_number).toMatch(/^62001234567890/);
    expect(label.parcels).toHaveLength(1);
    expect(label.parcels[0]).toMatchObject({
      index: 1,
      tracking_number: label.tracking_number,
      reference: `#${order.number}-1/1`,
    });
    expect(label.recipient_address).toMatchObject({ city: 'Banja Luka', last_name: 'Kovač' });
    expect(label.sender_address).toMatchObject({ street_address_1: 'Kralja Petra I 12' });
    expect(fake.purchases.length).toBe(before + 1);
    expect(fake.purchases.at(-1)).toMatchObject({
      service_code: 'inpost_courier_standard',
      reference_text: `#${order.number}-1`,
      label_format: 'pdf',
      recipient: { phone: '+38765111222' },
    });

    const after = await fulfillmentOf(order.id, fulfillment.id);
    expect(after).toMatchObject({
      tracking_number: label.tracking_number,
      carrier: 'inpost',
      status: 'shipped',
    });
    const events = await app.eventsOf('shipment.label.purchased');
    const mine = events.filter((event) => event.subject_id === decodePublicId('lbl', label.id));
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data).toMatchObject({
      tracking_number: label.tracking_number,
      parcels_count: 1,
    });

    const download = ok<{ url: string; format: string }>(
      await get(`/shipment-label/${label.id}/download`),
    );
    expect(download.format).toBe('pdf');
    expect(download.url).toContain('https://files.test/');
  });

  it('AC-F17-25: the same idempotency key returns the same label without calling the carrier again', async () => {
    const { fulfillment } = await fulfilledOrder({ mark_shipped_on_label_purchase: false });
    const first = ok<ShipmentLabel>(await purchase(fulfillment.id, { idempotency_key: 'key-25' }));
    const calls = fake.purchases.length;
    const second = ok<ShipmentLabel>(await purchase(fulfillment.id, { idempotency_key: 'key-25' }));
    expect(second.id).toBe(first.id);
    expect(fake.purchases.length).toBe(calls);
  });

  it('refuses a second label without allow_additional (BR-F17-36) and buys one with it', async () => {
    const { order, fulfillment } = await fulfilledOrder({ mark_shipped_on_label_purchase: false });
    ok(await purchase(fulfillment.id));
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('fulfilled');
    const again = await purchase(fulfillment.id);
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('LABEL_ALREADY_EXISTS');
    const extra = ok<ShipmentLabel>(await purchase(fulfillment.id, { allow_additional: true }));
    expect(extra.status).toBe('purchased');
    const listed = ok<{ items: ShipmentLabel[] }>(
      await get(
        `/shipment-label?filter=${encodeURIComponent(JSON.stringify({ fulfillment_id: { eq: fulfillment.id } }))}`,
      ),
    );
    expect(listed.items).toHaveLength(2);
  });

  it('records a failed label when the carrier refuses (CARRIER_VALIDATION) and retries it by key', async () => {
    const { fulfillment } = await fulfilledOrder();
    fake.fail = true;
    const refused = await purchase(fulfillment.id, { idempotency_key: 'key-fail' });
    fake.fail = false;
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('CARRIER_VALIDATION');
    const listed = ok<{ items: ShipmentLabel[] }>(
      await get(
        `/shipment-label?filter=${encodeURIComponent(JSON.stringify({ fulfillment_id: { eq: fulfillment.id } }))}`,
      ),
    );
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      status: 'failed',
      error: { code: 'CARRIER_VALIDATION' },
    });
    const failed = await app.eventsOf('shipment.label.failed');
    expect(
      failed.some((event) => event.subject_id === decodePublicId('lbl', listed.items[0]?.id ?? '')),
    ).toBe(true);
    const retried = ok<ShipmentLabel>(
      await purchase(fulfillment.id, { idempotency_key: 'key-fail' }),
    );
    expect(retried.id).toBe(listed.items[0]?.id);
    expect(retried.status).toBe('purchased');
  });

  it('refuses a cancelled fulfillment (FULFILLMENT_STATE_INVALID)', async () => {
    const { fulfillment } = await fulfilledOrder();
    ok(await post(`/fulfillment/${fulfillment.id}/cancel`, { restock: true }));
    const refused = await purchase(fulfillment.id);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('FULFILLMENT_STATE_INVALID');
  });
});

describe('shipment_label.void (BR-F17-38)', () => {
  it('voids a label that has not moved and clears the fulfillment tracking', async () => {
    const { order, fulfillment } = await fulfilledOrder({ mark_shipped_on_label_purchase: false });
    const label = ok<ShipmentLabel>(await purchase(fulfillment.id));
    const voided = ok<ShipmentLabel>(
      await post(`/shipment-label/${label.id}/void`, { reason: 'wrong size' }),
    );
    expect(voided).toMatchObject({ status: 'voided', void_refund_status: 'pending' });
    expect((await fulfillmentOf(order.id, fulfillment.id)).tracking_number).toBeNull();
    const events = await app.eventsOf('shipment.label.voided');
    expect(events.some((event) => event.subject_id === decodePublicId('lbl', label.id))).toBe(true);
    const again = await post(`/shipment-label/${label.id}/void`);
    expect(errorOf(again)?.code).toBe('VOID_NOT_ALLOWED');
  });

  it('AC-F17-26: a label in transit cannot be voided', async () => {
    const { fulfillment } = await fulfilledOrder();
    const label = ok<ShipmentLabel>(await purchase(fulfillment.id));
    await app.inEnvironment(() =>
      db.execute(
        sql`update shipment_label set tracking_status = 'in_transit' where id = ${decodePublicId('lbl', label.id)}::uuid`,
      ),
    );
    const calls = fake.voids;
    const refused = await post(`/shipment-label/${label.id}/void`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({
      code: 'VOID_NOT_ALLOWED',
      details: { reason: 'in_transit' },
    });
    expect(fake.voids).toBe(calls);
  });
});

describe('quotes and bulk purchase', () => {
  it('quotes the services of label accounts with the packed parcels', async () => {
    const { fulfillment } = await fulfilledOrder();
    const quoted = ok<{
      quotes: { service_code: string; amount: string; currency: string }[];
      parcels: unknown[];
      failures: unknown[];
      customer_paid: { currency: string };
    }>(await post('/shipment-label/quote', { fulfillment_id: fulfillment.id }));
    expect(quoted.failures).toEqual([]);
    expect(quoted.parcels).toHaveLength(1);
    expect(quoted.quotes.map((quote) => quote.service_code)).toEqual([
      'inpost_courier_standard',
      'inpost_courier_express',
    ]);
    expect(quoted.quotes[0]).toMatchObject({ amount: '14.50', currency: 'PLN' });
    expect(quoted.customer_paid.currency).toBe('BAM');
  });

  it('dry-runs then buys labels for several fulfillments', async () => {
    const a = await fulfilledOrder();
    const b = await fulfilledOrder();
    const items = [a, b].map(({ fulfillment }) => ({
      fulfillment_id: fulfillment.id,
      carrier_account_id: account,
      service_code: 'inpost_courier_standard',
    }));
    const calls = fake.purchases.length;
    const dry = ok<{ dry_run: boolean; totals: { amount: string }[]; succeeded: number }>(
      await post('/shipment-label/bulk-purchase', { items, dry_run: true }),
    );
    expect(dry).toMatchObject({ dry_run: true, succeeded: 2, totals: [{ amount: '29.0000' }] });
    expect(fake.purchases.length).toBe(calls);
    const bought = ok<{ succeeded: number; failed: number; items: { label: ShipmentLabel }[] }>(
      await post('/shipment-label/bulk-purchase', { items }),
    );
    expect(bought).toMatchObject({ succeeded: 2, failed: 0 });
    expect(bought.items.every((item) => item.label.status === 'purchased')).toBe(true);
    expect(fake.purchases.length).toBe(calls + 2);
  });
});
