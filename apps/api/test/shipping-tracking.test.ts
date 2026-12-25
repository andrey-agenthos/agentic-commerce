import { decodePublicId, type Shipment, type ShipmentLabel } from '@commerce/contracts';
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
 * F17.11 tracking against a mock InPost adapter (no carrier API): pushed events drive the label
 * and the F18 fulfillment (AC-F17-27), out-of-order events (AC-F17-28), the first in-transit scan
 * ships the fulfillment, a forced poll and its rate limit, manual events without a label, and an
 * exception on the order timeline.
 */

const fake = {
  fail: false,
  purchases: [] as Record<string, unknown>[],
  voids: 0,
  sequence: 0,
  polls: 0,
  trackingEvents: [] as Record<string, unknown>[],
};

const mockInpost: Adapter = {
  call(method, _context, input) {
    switch (method) {
      case 'test_connection':
        return Promise.resolve({ ok: true, account: { id: 'acc-1', name: 'Shop' }, warnings: [] });
      case 'get_capabilities':
        return Promise.resolve({
          capabilities: ['rates.quote', 'labels.purchase', 'labels.void', 'cod', 'tracking.poll'],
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
      case 'poll_tracking': {
        fake.polls += 1;
        const numbers = (input as { tracking_numbers: string[] }).tracking_numbers;
        return Promise.resolve({
          results: numbers.map((number) => ({
            tracking_number: number,
            events: fake.trackingEvents,
            estimated_delivery: '2026-12-20',
          })),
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
    slug: 'shipping-tracking',
    kind: 'staging',
    orders: deps,
    integrations: {
      adapters: new AdapterRegistry()
        .register('inpost', mockInpost)
        .register('dhl_express', mockInpost),
    },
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
  admin = await app.seedKey([
    ...ORDER_TEST_PERMISSIONS,
    ...shipping,
    'shipping:labels',
    'shipping:tracking_ingest',
  ]);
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

type TrackingEvent = {
  status: string;
  tracking_number: string;
  source: string;
  is_latest: boolean;
};

const ingest = (events: Json[]) =>
  post('/shipment-tracking/ingest', { carrier_account_id: account, events });

const labelOf = async (id: string) => ok<ShipmentLabel>(await get(`/shipment-label/${id}`));

/** A fulfilled order with a purchased label that did not ship the fulfillment. */
async function labelled() {
  const { order, fulfillment } = await fulfilledOrder();
  const label = ok<ShipmentLabel>(await purchase(fulfillment.id, { mark_as_shipped: false }));
  return { order, fulfillment, label, number: label.tracking_number as string };
}

describe('shipment tracking (§8.11)', () => {
  it('AC-F17-27: a delivered event delivers the label and the fulfillment once, even twice pushed', async () => {
    const { order, fulfillment, label, number } = await labelled();
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('fulfilled');
    const delivered = {
      tracking_number: number,
      status: 'delivered',
      raw_status_code: 'delivered',
      occurred_at: '2026-12-10T14:00:00.000Z',
    };
    const first = ok<{ ingested: number; duplicates: number; unmatched: number }>(
      await ingest([
        delivered,
        {
          tracking_number: 'unknown-1',
          status: 'in_transit',
          occurred_at: '2026-12-10T10:00:00.000Z',
        },
      ]),
    );
    expect(first).toEqual({ ingested: 1, duplicates: 0, unmatched: 1 });
    const second = ok<{ ingested: number; duplicates: number }>(await ingest([delivered]));
    expect(second).toMatchObject({ ingested: 0, duplicates: 1 });

    const after = await labelOf(label.id);
    expect(after).toMatchObject({ tracking_status: 'delivered' });
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('delivered');
    const events = (await app.eventsOf('shipment.delivered')).filter(
      (event) => event.subject_id === decodePublicId('lbl', label.id),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      tracking_number: number,
      status: 'delivered',
      delivered_at: '2026-12-10T14:00:00.000Z',
    });
  });

  it('AC-F18-17: delivered tracking delivers the fulfillment, emits it and moves the order shipment status', async () => {
    const { order, fulfillment, number } = await labelled();
    ok(
      await ingest([
        { tracking_number: number, status: 'in_transit', occurred_at: '2026-12-12T08:00:00.000Z' },
      ]),
    );
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('shipped');
    expect(ok<{ shipment_status: string }>(await get(`/order/${order.id}`)).shipment_status).toBe(
      'shipped',
    );
    ok(
      await ingest([
        { tracking_number: number, status: 'delivered', occurred_at: '2026-12-12T15:00:00.000Z' },
      ]),
    );
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('delivered');
    expect(ok<{ shipment_status: string }>(await get(`/order/${order.id}`)).shipment_status).toBe(
      'delivered',
    );
    const delivered = (await app.eventsOf('order.fulfillment.delivered')).filter(
      (event) => event.subject_id === order.uuid,
    );
    expect(delivered).toHaveLength(1);
  });

  it('AC-F17-28: an older in-transit scan after delivered keeps the label delivered', async () => {
    const { label, number } = await labelled();
    ok(
      await ingest([
        { tracking_number: number, status: 'delivered', occurred_at: '2026-12-11T12:00:00.000Z' },
      ]),
    );
    ok(
      await ingest([
        {
          tracking_number: number,
          status: 'in_transit',
          raw_status_code: 'taken_by_courier',
          occurred_at: '2026-12-11T08:00:00.000Z',
        },
      ]),
    );
    expect((await labelOf(label.id)).tracking_status).toBe('delivered');
    const list = ok<{ events: TrackingEvent[] }>(
      await get(`/shipment-tracking/events?label_id=${label.id}`),
    ).events;
    expect(list.map((event) => event.status)).toEqual(['delivered', 'in_transit']);
    expect(list.filter((event) => event.is_latest).map((event) => event.status)).toEqual([
      'delivered',
    ]);
  });

  it('BR-F17-42: the first in-transit scan ships the fulfillment and emits shipment.in_transit', async () => {
    const { order, fulfillment, label, number } = await labelled();
    ok(
      await ingest([
        {
          tracking_number: number,
          raw_status_code: 'collected_from_sender',
          status: 'in_transit',
          occurred_at: '2026-12-12T09:00:00.000Z',
        },
      ]),
    );
    expect((await labelOf(label.id)).tracking_status).toBe('in_transit');
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('shipped');
    const moving = (await app.eventsOf('shipment.in_transit')).filter(
      (event) => event.subject_id === decodePublicId('lbl', label.id),
    );
    expect(moving).toHaveLength(1);
    // A second in-transit scan is no new "in transit" announcement.
    ok(
      await ingest([
        {
          tracking_number: number,
          status: 'in_transit',
          raw_status_code: 'sent_from_sorting_center',
          occurred_at: '2026-12-12T15:00:00.000Z',
        },
      ]),
    );
    const again = (await app.eventsOf('shipment.in_transit')).filter(
      (event) => event.subject_id === decodePublicId('lbl', label.id),
    );
    expect(again).toHaveLength(1);
  });

  it('refresh polls the carrier, normalizes its statuses and is limited to once a minute', async () => {
    // DHL Express is polled (InPost pushes webhooks and cannot be polled).
    const connection = ok<{ id: string }>(
      await post('/integration-connection', {
        name: 'DHL Express',
        definition_key: 'dhl_express',
        credentials: { api_key: 'key-123456' },
      }),
      201,
    ).id;
    const polled = ok<{ id: string; capabilities: { tracking_poll: boolean } }>(
      await post('/carrier-account', {
        name: 'DHL Express',
        integration_connection_id: connection,
      }),
      201,
    );
    expect(polled.capabilities.tracking_poll).toBe(true);
    const { fulfillment } = await fulfilledOrder();
    const label = ok<ShipmentLabel>(
      await purchase(fulfillment.id, { carrier_account_id: polled.id, mark_as_shipped: false }),
    );
    expect(
      (await post('/shipment-tracking/refresh', { label_id: (await labelled()).label.id })).status,
    ).toBe(422);
    fake.trackingEvents = [
      {
        carrier_status_code: 'transit',
        occurred_at: '2026-12-13T08:00:00.000Z',
      },
      {
        status: 'out_for_delivery',
        carrier_status_code: 'WC',
        occurred_at: '2026-12-13T09:00:00.000Z',
      },
    ];
    const before = fake.polls;
    const refreshed = ok<{ label: ShipmentLabel; ingested: number }>(
      await post('/shipment-tracking/refresh', { label_id: label.id }),
    );
    expect(fake.polls).toBe(before + 1);
    expect(refreshed.ingested).toBe(2);
    expect(refreshed.label.tracking_status).toBe('out_for_delivery');
    const limited = await post('/shipment-tracking/refresh', { label_id: label.id });
    expect(limited.status).toBe(429);
    expect(errorOf(limited)?.code).toBe('RATE_LIMITED');
    fake.trackingEvents = [];
  });

  it('an exception lands on the order timeline and emits shipment.exception', async () => {
    const { order, label, number } = await labelled();
    ok(
      await ingest([
        {
          tracking_number: number,
          raw_status_code: 'avizo',
          status: 'exception',
          exception_reason: 'recipient_unavailable',
          occurred_at: '2026-12-14T11:00:00.000Z',
        },
      ]),
    );
    expect((await labelOf(label.id)).tracking_status).toBe('exception');
    const events = (await app.eventsOf('shipment.exception')).filter(
      (event) => event.subject_id === decodePublicId('lbl', label.id),
    );
    expect(events[0]?.data).toMatchObject({ exception_reason: 'recipient_unavailable' });
    const timeline = ok<{ items: { type: string }[] }>(await get(`/order/${order.id}/timeline`));
    expect(timeline.items.map((entry) => entry.type)).toContain('shipment_exception');
  });

  it('a manual delivered event on a fulfillment without a label delivers it', async () => {
    const { order, fulfillment } = await fulfilledOrder();
    const event = ok<TrackingEvent>(
      await post('/shipment-tracking/add-event', {
        fulfillment_id: fulfillment.id,
        status: 'delivered',
        occurred_at: '2026-12-15T10:00:00.000Z',
        description: 'Own van',
      }),
    );
    expect(event).toMatchObject({ status: 'delivered', source: 'manual', is_latest: true });
    expect((await fulfillmentOf(order.id, fulfillment.id)).status).toBe('delivered');
  });

  it('rejects an exception reason without the exception status', async () => {
    const { label } = await labelled();
    const result = await post('/shipment-tracking/add-event', {
      label_id: label.id,
      status: 'in_transit',
      exception_reason: 'lost',
      occurred_at: '2026-12-15T10:00:00.000Z',
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('INVALID');
  });
});

describe('shipments list (§12.10)', () => {
  const SORT = encodeURIComponent(JSON.stringify([{ field: 'last_update_at' }]));
  const list = async (filter: Json | null, extra = '') =>
    ok<{ items: Shipment[]; total_count: number }>(
      await get(
        `/shipment?include_total=true${filter ? `&filter=${encodeURIComponent(JSON.stringify(filter))}` : ''}${extra}`,
      ),
    );

  it('lists a label once, with its order, fulfillment, cost and tracking', async () => {
    const { order, fulfillment, label, number } = await labelled();
    ok(
      await ingest([
        { tracking_number: number, status: 'exception', occurred_at: new Date().toISOString() },
      ]),
    );
    const found = await list({ order_id: { eq: order.id } });
    expect(found.total_count).toBe(1);
    expect(found.items[0]).toMatchObject({
      id: label.id,
      kind: 'label',
      order: { id: order.id },
      fulfillment: { id: fulfillment.id },
      carrier_account: { id: account, name: 'InPost labels' },
      service_name: 'Kurier InPost',
      tracking_number: number,
      parcels_count: 1,
      label_status: 'purchased',
      tracking_status: 'exception',
      is_stuck: false,
      is_return: false,
    });
    expect(Number(found.items[0]?.cost?.amount)).toBe(14.5);
    const exceptions = await list({ tracking_status: { in: ['exception'] } });
    expect(exceptions.items.map((item) => item.id)).toContain(label.id);
    const byNumber = await list(null, `&search=${number}`);
    expect(byNumber.items.map((item) => item.id)).toEqual([label.id]);
  });

  it('lists a tracking number added by hand and follows its fulfillment and events', async () => {
    const { order, fulfillment } = await fulfilledOrder();
    const mine = async () => (await list({ order_id: { eq: order.id } })).items;
    expect(await mine()).toEqual([]);
    ok(
      await post(`/fulfillment/${fulfillment.id}/set-tracking`, {
        tracking_number: 'BH123',
        carrier: 'euroexpress',
      }),
    );
    expect(await mine()).toMatchObject([
      {
        id: fulfillment.id,
        kind: 'manual',
        carrier: 'euroexpress',
        carrier_account: null,
        tracking_number: 'BH123',
        label_status: null,
        tracking_status: null,
        parcels_count: null,
      },
    ]);
    ok(await post(`/fulfillment/${fulfillment.id}/mark-shipped`));
    expect(await mine()).toMatchObject([{ tracking_status: 'in_transit' }]);
    ok(
      await post('/shipment-tracking/add-event', {
        fulfillment_id: fulfillment.id,
        status: 'exception',
        exception_reason: 'refused',
        occurred_at: new Date().toISOString(),
      }),
    );
    expect(await mine()).toMatchObject([{ tracking_status: 'exception' }]);
    ok(await post(`/fulfillment/${fulfillment.id}/mark-delivered`));
    const [delivered] = await mine();
    expect(delivered).toMatchObject({ tracking_status: 'delivered', is_stuck: false });
    expect(delivered?.delivered_at).not.toBeNull();
  });

  it('marks a shipment without an update for 3 days as stuck and pages by last update', async () => {
    const { label, number } = await labelled();
    ok(
      await ingest([
        {
          tracking_number: number,
          status: 'in_transit',
          occurred_at: '2026-11-02T08:00:00.000Z',
        },
      ]),
    );
    const stuck = await list({ is_stuck: { eq: true } });
    expect(stuck.items.map((item) => item.id)).toContain(label.id);
    expect(stuck.items.every((item) => item.is_stuck)).toBe(true);

    const all = await list(null, `&sort=${SORT}`);
    const paged: string[] = [];
    let after = '';
    do {
      const page = ok<{
        items: Shipment[];
        page_info: { end_cursor: string; has_next_page: boolean };
      }>(await get(`/shipment?first=2&sort=${SORT}${after}`));
      paged.push(...page.items.map((item) => item.id));
      after = page.page_info.has_next_page
        ? `&after=${encodeURIComponent(page.page_info.end_cursor)}`
        : '';
    } while (after !== '');
    expect(paged).toEqual(all.items.map((item) => item.id));
    expect(all.items[0]?.id).toBe(label.id);
  });
});
