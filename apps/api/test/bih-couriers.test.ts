import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../src/integrations/adapters.js';
import {
  BIH_COURIERS,
  CourierApiError,
  createBihCourierAdapter,
  pendingCourierApi,
  type CourierApi,
  type CourierShipmentRequest,
} from '../src/integrations/connectors/bih-couriers.js';
import { defaultAdapters } from '../src/integrations/ports.js';

/** F24.12 BH Pošta Express and BEX Express as F24 §9.6.3 carriers, over a fake carrier API. */

const PRICE_TABLE = {
  currency: 'BAM',
  bands: [
    { max_weight_grams: 5000, amount: '9.00' },
    { max_weight_grams: 2000, amount: '7.00' },
    { max_weight_grams: 10_000, amount: '12.50' },
  ],
  cod_fee: '2.00',
  estimated_days: { min: 1, max: 2 },
};

const context = (settings: Record<string, unknown> = { price_table: PRICE_TABLE }) =>
  ({
    connectionId: 'c1',
    environmentId: 'e1',
    organizationId: 'o1',
    definitionKey: 'bex_express',
    mode: 'live',
    settings,
    credentials: { api_token: 'secret', client_id: 'client-7' },
    deadlineAt: Date.now() + 30_000,
    idempotencyKey: 'idem-1',
    requestId: 'req-1',
  }) satisfies AdapterContext;

function fakeApi() {
  const created: CourierShipmentRequest[] = [];
  const cancelled: string[] = [];
  const api: CourierApi = {
    verify: () => Promise.resolve({ account_id: 'client-7', name: 'Olymp Sport' }),
    createShipment: (_context, request) => {
      created.push(request);
      if (request.recipient.postal_code === '00000') {
        return Promise.reject(
          new CourierApiError('ADDRESS_INVALID', 'postal_code_unknown', false, {
            provider_code: '1004',
            field: 'recipient.postal_code',
          }),
        );
      }
      return Promise.resolve({
        shipment_id: 'S-1',
        tracking_numbers: ['BX123'],
        label_pdf_base64: 'JVBERi0=',
      });
    },
    cancelShipment: (_context, id) => {
      if (id === 'picked-up') {
        return Promise.reject(
          new CourierApiError('VOID_WINDOW_EXPIRED', 'picked_up', false, {
            provider_code: '1026',
          }),
        );
      }
      cancelled.push(id);
      return Promise.resolve();
    },
    track: (_context, numbers) =>
      Promise.resolve(
        numbers.map((number) => ({
          tracking_number: number,
          events: [
            {
              code: 'B',
              description: 'U dostavi',
              city: 'Banja Luka',
              occurred_at: '2026-12-02T09:00:00Z',
            },
            { code: 'A', description: 'Preuzeto', occurred_at: '2026-12-01T15:00:00Z' },
          ],
        })),
      ),
  };
  return { api, created, cancelled };
}

const profile = {
  ...BIH_COURIERS.bex_express,
  statuses: { A: 'pre_transit', B: 'out_for_delivery' } as const,
  trackingUrl: 'https://track.example.com/{number}',
};

const address = (extra: Record<string, string> = {}) => ({
  first_name: 'Ana',
  last_name: 'Kupac',
  street_address_1: 'Kralja Petra I 1',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
  phone: '+38765000000',
  ...extra,
});

const purchaseInput = (extra: Record<string, unknown> = {}) => ({
  shipment_ref: { fulfillment_id: 'ful_1', order_number: '1042' },
  service_code: 'standard',
  sender: address({ first_name: 'Olymp', last_name: 'Sport' }),
  recipient: address(),
  packages: [{ weight_grams: 1500, length_mm: 300, width_mm: 200, height_mm: 100 }],
  label_format: 'pdf',
  label_size: 'a6',
  idempotency_key: 'ful:1:1',
  ...extra,
});

describe('BiH couriers (F24.12)', () => {
  it('registers both couriers; without the API pack every carrier call is refused', async () => {
    const adapters = defaultAdapters();
    for (const key of ['bh_posta_express', 'bex_express']) {
      const adapter = adapters.get(key);
      expect(adapter).toBeDefined();
      expect(await adapter?.call('test_connection', context(), {})).toMatchObject({
        error: {
          code: 'UNAVAILABLE',
          message: 'api_pack_missing',
          provider_code: 'api_pack_missing',
          retryable: false,
        },
      });
    }
    const pending = createBihCourierAdapter(profile, pendingCourierApi());
    expect(await pending.call('purchase_label', context(), purchaseInput())).toMatchObject({
      error: { code: 'UNAVAILABLE' },
    });
  });

  it('proves the credentials and warns while the price table is missing', async () => {
    const adapter = createBihCourierAdapter(profile, fakeApi().api);
    expect(await adapter.call('test_connection', context(), {})).toEqual({
      ok: true,
      account: { id: 'client-7', name: 'Olymp Sport', country: 'BA', currency: 'BAM' },
      warnings: [],
    });
    expect(await adapter.call('test_connection', context({}), {})).toMatchObject({
      warnings: ['price_table_missing'],
    });
    expect(await adapter.call('list_services', context(), { origin_country: 'BA' })).toEqual({
      services: [{ code: 'standard', name: 'BEX Express', type: 'courier', supports: ['cod'] }],
    });
  });

  it('prices packages from the contract table, by weight band, plus the COD fee', async () => {
    const adapter = createBihCourierAdapter(profile, fakeApi().api);
    const rates = (packages: { weight_grams: number }[], extra: Record<string, unknown> = {}) =>
      adapter.call('get_rates', context(), {
        ship_from: address(),
        ship_to: address(),
        packages,
        declared_value: { amount: '50.00', currency: 'BAM' },
        ...extra,
      });
    expect(await rates([{ weight_grams: 1500 }])).toEqual({
      rates: [
        {
          service_code: 'standard',
          service_name: 'BEX Express',
          amount: { amount: '7.00', currency: 'BAM' },
          estimated_days: { min: 1, max: 2 },
        },
      ],
    });
    expect(
      await rates([{ weight_grams: 2000 }, { weight_grams: 2001 }], {
        cod: { amount: '50.00', currency: 'BAM' },
      }),
    ).toMatchObject({ rates: [{ amount: { amount: '18.00' } }] });
    expect(await rates([{ weight_grams: 10_001 }])).toMatchObject({
      error: { code: 'WEIGHT_LIMIT_EXCEEDED', message: 'weight_limit_exceeded', field: 'packages' },
    });
    expect(await rates([{ weight_grams: 100 }], { ship_to: address({ country: 'HR' }) })).toEqual({
      rates: [],
    });
    expect(await rates([{ weight_grams: 100 }], { services: ['other'] })).toEqual({ rates: [] });
    const noTable = await adapter.call('get_rates', context({}), {
      ship_from: address(),
      ship_to: address(),
      packages: [{ weight_grams: 100 }],
    });
    expect(noTable).toEqual({ rates: [] });
  });

  it('buys a label with COD in BAM and returns the PDF and the tracking page', async () => {
    const fake = fakeApi();
    const adapter = createBihCourierAdapter(profile, fake.api);
    const bought = await adapter.call(
      'purchase_label',
      context(),
      purchaseInput({ cod: { amount: '50', currency: 'BAM' } }),
    );
    expect(bought).toEqual({
      carrier_shipment_id: 'S-1',
      tracking_numbers: ['BX123'],
      tracking_url: 'https://track.example.com/BX123',
      labels: [
        {
          package_index: 0,
          document: { content_type: 'application/pdf', data_base64: 'JVBERi0=' },
        },
      ],
    });
    expect(fake.created[0]).toEqual({
      reference: '1042',
      service_code: 'standard',
      sender: {
        name: 'Olymp Sport',
        street: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
        phone: '+38765000000',
      },
      recipient: {
        name: 'Ana Kupac',
        street: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
        phone: '+38765000000',
      },
      packages: [{ weight_grams: 1500, length_mm: 300, width_mm: 200, height_mm: 100 }],
      cod_amount: '50.00',
      idempotency_key: 'ful:1:1',
    });
  });

  it('refuses what the couriers cannot do and passes carrier errors through', async () => {
    const fake = fakeApi();
    const adapter = createBihCourierAdapter(profile, fake.api);
    const refused = (extra: Record<string, unknown>) =>
      adapter.call('purchase_label', context(), purchaseInput(extra));
    expect(await refused({ service_code: 'x' })).toMatchObject({
      error: { code: 'SERVICE_UNAVAILABLE' },
    });
    expect(await refused({ label_format: 'zpl' })).toMatchObject({
      error: { code: 'INVALID_REQUEST', field: 'label_format' },
    });
    expect(await refused({ insurance: { amount: '100', currency: 'BAM' } })).toMatchObject({
      error: { code: 'UNSUPPORTED', field: 'insurance' },
    });
    expect(await refused({ cod: { amount: '10', currency: 'EUR' } })).toMatchObject({
      error: { code: 'COD_NOT_SUPPORTED' },
    });
    expect(await refused({ recipient: address({ phone: '' }) })).toMatchObject({
      error: {
        code: 'ADDRESS_INVALID',
        message: 'recipient_phone_required',
        field: 'recipient.phone',
      },
    });
    expect(await refused({ recipient: address({ city: '' }) })).toMatchObject({
      error: { code: 'ADDRESS_INVALID', field: 'recipient.city' },
    });
    expect(await refused({ recipient: address({ country: 'RS' }) })).toMatchObject({
      error: { code: 'ADDRESS_INVALID', field: 'recipient.country' },
    });
    expect(fake.created).toHaveLength(0);
    expect(await refused({ recipient: address({ postal_code: '00000' }) })).toEqual({
      error: {
        code: 'ADDRESS_INVALID',
        message: 'postal_code_unknown',
        retryable: false,
        provider_code: '1004',
        field: 'recipient.postal_code',
      },
    });
  });

  it('voids a label until the parcel is picked up', async () => {
    const fake = fakeApi();
    const adapter = createBihCourierAdapter(profile, fake.api);
    expect(await adapter.call('void_label', context(), { carrier_shipment_id: 'S-1' })).toEqual({
      voided: true,
    });
    expect(fake.cancelled).toEqual(['S-1']);
    expect(
      await adapter.call('void_label', context(), { carrier_shipment_id: 'picked-up' }),
    ).toMatchObject({ error: { code: 'VOID_WINDOW_EXPIRED', provider_code: '1026' } });
  });

  it('normalizes tracking events in time order; unmapped codes are unknown', async () => {
    const adapter = createBihCourierAdapter(profile, fakeApi().api);
    expect(await adapter.call('poll_tracking', context(), { tracking_numbers: ['BX123'] })).toEqual(
      {
        results: [
          {
            tracking_number: 'BX123',
            status: 'out_for_delivery',
            events: [
              {
                status: 'pre_transit',
                carrier_status_code: 'A',
                description: 'Preuzeto',
                occurred_at: '2026-12-01T15:00:00Z',
              },
              {
                status: 'out_for_delivery',
                carrier_status_code: 'B',
                description: 'U dostavi',
                location: { city: 'Banja Luka', country: 'BA' },
                occurred_at: '2026-12-02T09:00:00Z',
              },
            ],
          },
        ],
      },
    );
    const unmapped = createBihCourierAdapter(BIH_COURIERS.bex_express, fakeApi().api);
    expect(
      await unmapped.call('poll_tracking', context(), { tracking_numbers: ['BX123'] }),
    ).toMatchObject({ results: [{ status: 'unknown' }] });
    expect(await unmapped.call('schedule_pickup', context(), {})).toMatchObject({
      error: { code: 'UNSUPPORTED', message: 'method_not_supported' },
    });
  });
});
