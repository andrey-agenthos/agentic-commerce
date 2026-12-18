import { encodePublicId } from '@commerce/contracts';
import { db, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/integrations/adapters.js';
import {
  BIH_COURIERS,
  createBihCourierAdapter,
  type CourierApi,
  type CourierShipmentRequest,
} from '../src/integrations/connectors/bih-couriers.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F24.12 acceptance through F17 (§16 "F17 acceptance"): a BEX Express connection with a contract
 * price table, its carrier account, a quote and a label for a Banja Luka order, over a fake BEX API
 * (the real one waits for the carrier's API pack, F24 §9.9.2).
 */

const created: CourierShipmentRequest[] = [];
const fakeBex: CourierApi = {
  verify: () => Promise.resolve({ account_id: 'client-7', name: 'Olymp Sport' }),
  createShipment: (_context, request) => {
    created.push(request);
    return Promise.resolve({
      shipment_id: `S-${String(created.length)}`,
      tracking_numbers: [`BX${String(1000 + created.length)}`],
      label_pdf_base64: Buffer.from('%PDF-1.4 bex').toString('base64'),
    });
  },
  cancelShipment: () => Promise.resolve(),
  track: () => Promise.resolve([]),
};

let app: CatalogApp;
let staff: string;
let accountId: string;
let fulfillment: string;

const post = (url: string, body: Json = {}) => app.call(staff, 'POST', url, body);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'bih-couriers',
    integrations: {
      adapters: new AdapterRegistry().register(
        'bex_express',
        createBihCourierAdapter(BIH_COURIERS.bex_express, fakeBex),
      ),
    },
    media: { storage: new InMemoryMediaStorage() },
  });
  await app.inEnvironment(() => provisionMedia());
  const channel = await app.seedChannel('BA', 'BAM');
  staff = await app.seedKey([
    'shipping:read',
    'shipping:carriers',
    'shipping:labels',
    'orders:read',
    'orders:fulfill',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  const orderId = newId();
  const fulfillmentId = newId();
  await app.inEnvironment(async () => {
    await db
      .insert(schema.storeSettings)
      .values({
        environment_id: app.env.id,
        store_name: 'Olymp',
        default_country: 'BA',
        timezone: 'Europe/Sarajevo',
      })
      .onConflictDoNothing();
    const [warehouse] = await db
      .insert(schema.warehouse)
      .values({
        environment_id: app.env.id,
        name: 'Banja Luka',
        slug: 'banja-luka',
        address: {
          company_name: 'Olymp Sport',
          street_address_1: 'Jevrejska 10',
          city: 'Banja Luka',
          postal_code: '78000',
          country: 'BA',
          phone: '+38751000000',
        },
        timezone: 'Europe/Sarajevo',
      } as typeof schema.warehouse.$inferInsert)
      .returning({ id: schema.warehouse.id });
    await db.insert(schema.salesOrder).values({
      id: orderId,
      environment_id: app.env.id,
      number: '3001',
      public_token: `token-${orderId}`,
      status: 'partially_fulfilled',
      origin: 'checkout',
      channel_id: channel.uuid,
      customer_email: 'ana@example.com',
      customer_phone: '+38765000000',
      customer_locale: 'bs',
      billing_address: {
        first_name: 'Ana',
        last_name: 'Kupac',
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        country: 'BA',
      },
      shipping_address: {
        first_name: 'Ana',
        last_name: 'Kupac',
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
        phone: '+38765000000',
      },
      requires_shipping: true,
      currency: 'BAM',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      total_gross_amount: '50',
      placed_at: new Date(),
      confirmed_at: new Date(),
    });
    await db.insert(schema.orderFulfillment).values({
      id: fulfillmentId,
      environment_id: app.env.id,
      order_id: orderId,
      number: '3001-1',
      sequence: 1,
      status: 'fulfilled',
      warehouse_id: (warehouse as { id: string }).id,
      delivery_type: 'shipping',
      source: 'manual',
    } as typeof schema.orderFulfillment.$inferInsert);
  });
  fulfillment = encodePublicId('ful', fulfillmentId);

  const connection = await post('/integration-connection', {
    name: 'BEX',
    definition_key: 'bex_express',
    mode: 'live',
    credentials: { api_token: 'token', client_id: 'client-7' },
    settings: {
      price_table: {
        currency: 'BAM',
        bands: [
          { max_weight_grams: 2000, amount: '7.00' },
          { max_weight_grams: 10_000, amount: '10.00' },
        ],
        cod_fee: '2.00',
        estimated_days: { min: 1, max: 2 },
      },
    },
  });
  expect(connection.status, JSON.stringify(connection.body)).toBe(201);
  const account = await post('/carrier-account', {
    name: 'BEX main',
    integration_connection_id: (connection.body as { id: string }).id,
  });
  expect(account.status, JSON.stringify(account.body)).toBe(201);
  accountId = (account.body as { id: string }).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('BEX Express through F17 (F24.12)', () => {
  it('binds the connection with rates, labels, void, tracking polls and COD', async () => {
    const account = await app.call(staff, 'GET', `/carrier-account/${accountId}`);
    expect(account.body).toMatchObject({
      carrier: 'bex_express',
      capabilities: {
        rates: true,
        labels: true,
        void: true,
        tracking_poll: true,
        cod: true,
        insurance: false,
        return_labels: false,
      },
      services: [{ code: 'standard', name: 'BEX Express', supports_cod: true }],
    });
  });

  it('quotes from the contract table and buys a COD label for the order', async () => {
    const quoted = await post('/shipment-label/quote', {
      fulfillment_id: fulfillment,
      parcels: [{ length_mm: 300, width_mm: 200, height_mm: 100, weight_grams: 3000 }],
    });
    expect(quoted.status, JSON.stringify(quoted.body)).toBe(200);
    expect(quoted.body).toMatchObject({
      quotes: [{ service_code: 'standard', amount: '10.00', currency: 'BAM' }],
    });

    const bought = await post('/shipment-label/purchase', {
      fulfillment_id: fulfillment,
      carrier_account_id: accountId,
      service_code: 'standard',
      parcels: [{ length_mm: 300, width_mm: 200, height_mm: 100, weight_grams: 3000 }],
      cod_amount: '50.00',
    });
    expect(bought.status, JSON.stringify(bought.body)).toBe(200);
    expect(bought.body).toMatchObject({
      status: 'purchased',
      tracking_number: 'BX1001',
      external_shipment_id: 'S-1',
    });
    expect(created[0]).toMatchObject({
      reference: expect.stringContaining('3001') as string,
      sender: { name: 'Olymp Sport', city: 'Banja Luka' },
      recipient: { name: 'Ana Kupac', phone: '+38765000000', postal_code: '78000' },
      cod_amount: '50.00',
    });
  });
});
