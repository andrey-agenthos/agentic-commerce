import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { invoiceJob } from '../src/orders/invoice-job.js';
import { recomputePayment } from '../src/orders/payment-status.js';
import {
  resolveOrderDependencies,
  type InvoiceProviderAnswer,
  type InvoiceProviders,
  type OrdersModuleOptions,
} from '../src/orders/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';
import { MemoryPayments, numbering } from './support/order-fixtures.js';

/**
 * F18.13 invoices and credit notes (§5.13, §8.16, §9.7): the internal provider issues on payment
 * and corrects with a credit note on refund (AC-F18-34), one issued invoice per order
 * (BR-F18-68), the PDF of the internal renderer, uploads, invoice apps (`invoice.generate`), the
 * invoice job, sending and downloads.
 */

let app: CatalogApp;
let channel: { uuid: string; id: string };
let staff: string;
let clerk: string;
let warehouse: string;

const payments = new MemoryPayments();

let answer: InvoiceProviderAnswer | Error = new Error('down');
const generated: Record<string, unknown>[] = [];
const invoiceProviders: InvoiceProviders = {
  generate: (input) => {
    generated.push(input.payload);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  },
  createWithConnector: () => Promise.reject(new Error('no connectors')),
};

class Storage extends InMemoryMediaStorage {
  isDown = false;
  override copy(...input: Parameters<InMemoryMediaStorage['copy']>) {
    return this.isDown ? Promise.reject(new Error('storage down')) : super.copy(...input);
  }
  pdfs = () => [...this.objects.values()].filter((o) => o.contentType === 'application/pdf');
}
const storage = new Storage();

const orders: OrdersModuleOptions = {
  payments,
  invoiceProviders,
  numbering: { numbering: () => Promise.resolve(numbering) },
};
/** One run of the worker's `orders.invoices` job, `minutes` from now. */
const runJob = (minutes = 0) =>
  invoiceJob(resolveOrderDependencies(orders), app.handlers).tick(
    new Date(Date.now() + minutes * 60_000),
  );

const post = (url: string, body: Json = {}, key = staff) => app.call(key, 'POST', url, body);
const get = (url: string, key = staff) => app.call(key, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type InvoiceOut = {
  id: string;
  kind: string;
  number: string | null;
  status: string;
  provider: string;
  corrects_invoice_id: string | null;
  refund_id: string | null;
  total_gross_amount: string | null;
  sent_to: string | null;
  sent_count: number;
  has_document: boolean;
  external_url: string | null;
  error_message: string | null;
  available_actions: string[];
  content: {
    seller: Record<string, unknown>;
    lines: { name: string; quantity: number; gross: string; tax_rate: string }[];
    tax_summary: { tax_rate: string; gross: string }[];
    totals: { gross: string };
  } | null;
};

async function settings(values: Partial<schema.ChannelOrderSettingsRow>): Promise<void> {
  await app.inEnvironment(async () => {
    await db
      .insert(schema.channelOrderSettings)
      .values({ channel_id: channel.uuid, environment_id: app.env.id, ...values })
      .onConflictDoUpdate({ target: schema.channelOrderSettings.channel_id, set: values });
  });
}

let sequence = 0;
/** A fulfilled, not yet charged order of one line (2 × 50.00, 17 % tax). */
async function seedOrder(): Promise<{ id: string; uuid: string; line: string }> {
  sequence += 1;
  const id = newId();
  const lineId = newId();
  const fulfillmentId = newId();
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id,
      environment_id: app.env.id,
      number: String(8000 + sequence),
      public_token: `invoice-${String(sequence)}-${id}`,
      status: 'fulfilled',
      origin: 'checkout',
      channel_id: channel.uuid,
      customer_email: `invoice${String(sequence)}@example.com`,
      customer_locale: 'en',
      billing_address: {
        first_name: 'Ana',
        last_name: 'Buyer',
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        country: 'BA',
      },
      requires_shipping: true,
      currency: 'BAM',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_gross_amount: '0',
      shipping_net_amount: '0',
      total_net_amount: '85.47',
      total_gross_amount: '100.00',
      total_tax_amount: '14.53',
      confirmed_at: new Date(),
      placed_at: new Date(),
      shipment_status: 'delivered',
    });
    await db.insert(schema.orderLine).values({
      id: lineId,
      environment_id: app.env.id,
      order_id: id,
      product_type_kind: 'standard',
      product_name: 'Trail shoe',
      variant_name: '43',
      sku: `INV-${String(sequence)}`,
      is_shipping_required: true,
      quantity: 2,
      quantity_fulfilled: 2,
      undiscounted_unit_price_net_amount: '42.735',
      undiscounted_unit_price_gross_amount: '50',
      undiscounted_total_price_net_amount: '85.47',
      undiscounted_total_price_gross_amount: '100',
      base_unit_price_amount: '50',
      unit_price_net_amount: '42.735',
      unit_price_gross_amount: '50',
      line_subtotal_net_amount: '85.47',
      line_subtotal_gross_amount: '100',
      total_price_net_amount: '85.47',
      total_price_gross_amount: '100',
      tax_rate: '17',
      tax_amount: '14.53',
    });
    await db.insert(schema.orderFulfillment).values({
      id: fulfillmentId,
      environment_id: app.env.id,
      order_id: id,
      number: `${String(8000 + sequence)}-F1`,
      sequence: 1,
      status: 'delivered',
      warehouse_id: warehouse,
      delivery_type: 'shipping',
      fulfilled_at: new Date(),
      shipped_at: new Date(),
      delivered_at: new Date(),
    });
    await db.insert(schema.orderFulfillmentLine).values({
      environment_id: app.env.id,
      fulfillment_id: fulfillmentId,
      order_line_id: lineId,
      quantity: 2,
    });
  });
  return { id: encodePublicId('ord', id), uuid: id, line: encodePublicId('orl', lineId) };
}

async function charge(order: { id: string; uuid: string }, amount: string): Promise<void> {
  const made = ok<{ id: string }>(
    await post('/payment-transaction/create-manual', {
      order_id: order.id,
      method_type: 'cash_on_delivery',
      amount,
      reason: 'Test payment',
    }),
  );
  payments.pay(order.uuid, amount, 'Visa •4242', decodePublicId('txn', made.id));
  // F16 calls `order.on_payment_status_changed` after its recompute; the memory payments do not.
  await app.inEnvironment(() =>
    recomputePayment(
      {
        payments,
        now: () => new Date(),
      },
      SYSTEM,
      order.uuid,
    ),
  );
}

const SYSTEM = { requestId: 'invoice-test', principal: { actor: { type: 'system', id: null } } };

const invoicesOf = async (orderId: string) =>
  ok<{ items: InvoiceOut[] }>(await get(`/order-invoice?order_id=${orderId}&first=50`)).items;

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'order-invoices',
    media: { storage, pipelineIntervalMs: 100 },
    orders,
  });
  await app.inEnvironment(() => provisionMedia());
  channel = await app.seedChannel('INV', 'BAM');
  staff = await app.seedKey([
    'orders:read',
    'orders:write',
    'orders:refund',
    'payments:read',
    'payments:write',
    'payments:refund',
    'payments:mark_as_paid',
    'warehouses:read',
    'warehouses:write',
  ]);
  clerk = await app.seedKey(['orders:read']);
  ok(
    await post('/payment-gateway', {
      name: 'Cash on delivery',
      kind: 'manual',
      manual_settings: {
        method_type: 'cash_on_delivery',
        instructions_markdown: 'Pay the courier on delivery.',
      },
    }),
    201,
  );
  const created = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Invoice WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: { regular: { mon: [{ open: '09:00', close: '17:00' }] } },
    }),
    201,
  );
  warehouse = decodePublicId('wh', created.id) as string;
}, 240_000);
afterAll(() => app.stop());

describe('requesting invoices', () => {
  it('refuses without a provider, then issues with the internal numbering', async () => {
    await settings({ invoice_provider: 'none' });
    const order = await seedOrder();
    const refused = await post('/order-invoice', { order_id: order.id });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('INVOICE_PROVIDER_NOT_CONFIGURED');

    await settings({ invoice_provider: 'internal', auto_send_invoice: false });
    const issued = ok<InvoiceOut>(await post('/order-invoice', { order_id: order.id }), 201);
    expect(issued).toMatchObject({ kind: 'invoice', status: 'issued', provider: 'internal' });
    expect(issued.number).toMatch(/^FV\/\d+$/);
    expect(issued.sent_count).toBe(0);
    expect(issued.content?.lines).toEqual([
      expect.objectContaining({ name: 'Trail shoe — 43', quantity: 2, gross: '100.00' }),
    ]);
    expect(issued.content?.tax_summary).toEqual([
      expect.objectContaining({ tax_rate: '17.00', gross: '100.00' }),
    ]);
    expect(issued.available_actions).toEqual(['download', 'send', 'void']);

    // BR-F18-68: one issued invoice; voiding keeps the number and frees the order.
    const again = await post('/order-invoice', { order_id: order.id });
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('INVOICE_ALREADY_EXISTS');
    const voided = ok<InvoiceOut>(
      await post(`/order-invoice/${issued.id}/void`, { reason: 'Wrong buyer' }),
    );
    expect(voided).toMatchObject({ status: 'voided', number: issued.number });
    const second = ok<InvoiceOut>(await post('/order-invoice', { order_id: order.id }), 201);
    expect(second.number).not.toBe(issued.number);

    const sent = ok<InvoiceOut>(
      await post(`/order-invoice/${second.id}/send`, { to_email: 'books@example.com' }),
    );
    expect(sent).toMatchObject({ sent_to: 'books@example.com', sent_count: 1 });
    // The media pipeline checks the new file first.
    await vi.waitFor(
      async () => {
        expect((await get(`/order-invoice/${second.id}/download`)).status).toBe(200);
      },
      { timeout: 10_000, interval: 100 },
    );
    const file = ok<{ url: string; expires_at: string | null }>(
      await get(`/order-invoice/${second.id}/download`),
    );
    expect(file.url).toMatch(/^https?:/);
    expect(file.expires_at).not.toBeNull();
    expect(
      Buffer.from(storage.pdfs().at(-1)?.body ?? [])
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    // Mailed to the address it was sent to, with what the message says about the order.
    const [event] = (
      await app.eventsOf('order.invoice.sent', decodePublicId('oin', second.id))
    ).slice(-1);
    expect(event?.data).toMatchObject({
      sent_to: 'books@example.com',
      order: { id: order.id, customer_locale: 'en' },
    });
  });

  it('keeps the number when the PDF fails and draws it later (BR-F18-71)', async () => {
    await settings({ invoice_provider: 'internal', auto_send_invoice: false });
    const order = await seedOrder();
    storage.isDown = true;
    const issued = ok<InvoiceOut>(await post('/order-invoice', { order_id: order.id }), 201);
    expect(issued).toMatchObject({ status: 'issued', has_document: false });
    expect(issued.available_actions).toEqual(['send', 'void']);
    expect((await get(`/order-invoice/${issued.id}/download`)).status).toBe(404);
    storage.isDown = false;
    // Not at once after a failure.
    await runJob();
    expect((await invoicesOf(order.id))[0]?.has_document).toBe(false);
    await runJob(3);
    expect((await invoicesOf(order.id))[0]).toMatchObject({
      number: issued.number,
      has_document: true,
    });
  });

  it('AC-F18-34: issues on payment, sends it, and a refund creates a correcting credit note', async () => {
    await settings({
      invoice_provider: 'internal',
      auto_issue_invoice_on: 'order_paid',
      auto_send_invoice: true,
      credit_note_on_refund: 'auto',
    });
    const order = await seedOrder();
    expect(await invoicesOf(order.id)).toEqual([]);
    await charge(order, '100.00');
    const [invoice] = await invoicesOf(order.id);
    expect(invoice).toMatchObject({ kind: 'invoice', status: 'issued', sent_count: 1 });
    expect(invoice?.sent_to).toMatch(/^invoice\d+@example\.com$/);
    // Issued inside the payment's transaction; the job draws its PDF.
    expect(invoice?.has_document).toBe(false);
    await runJob();
    expect((await invoicesOf(order.id))[0]?.has_document).toBe(true);

    ok(
      await post('/order-refund', {
        order_id: order.id,
        lines: [{ order_line_id: order.line, quantity: 1 }],
      }),
      201,
    );
    const documents = await invoicesOf(order.id);
    const note = documents.find((document) => document.kind === 'credit_note');
    expect(note).toMatchObject({
      status: 'issued',
      corrects_invoice_id: invoice?.id,
      total_gross_amount: '-50.00',
    });
    expect(note?.number).toMatch(/^KOR\/\d+$/);
    expect(note?.refund_id).toMatch(/^rfd_/);
    expect(note?.content?.lines).toEqual([
      expect.objectContaining({ quantity: -1, gross: '-50.00' }),
    ]);
    // A credit note for the same refund again is a conflict.
    const twice = await post('/order-invoice/credit-note', {
      order_id: order.id,
      refund_id: note?.refund_id ?? '',
    });
    expect(twice.status).toBe(409);
    await settings({ auto_issue_invoice_on: 'never' });
  });

  it('a credit note needs an issued invoice (NO_INVOICE_TO_CORRECT)', async () => {
    await settings({ invoice_provider: 'internal', credit_note_on_refund: 'manual' });
    const order = await seedOrder();
    await charge(order, '100.00');
    const refund = ok<{ id: string }>(
      await post('/order-refund', {
        order_id: order.id,
        lines: [{ order_line_id: order.line, quantity: 1 }],
      }),
      201,
    );
    const refused = await post('/order-invoice/credit-note', {
      order_id: order.id,
      refund_id: refund.id,
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('NO_INVOICE_TO_CORRECT');
  });
});

describe('uploads and invoice apps', () => {
  it('records an uploaded invoice with its URL; the number is unique per kind', async () => {
    const order = await seedOrder();
    const number = `EXT-${String(Date.now())}`;
    const uploaded = ok<InvoiceOut>(
      await post('/order-invoice/upload', {
        order_id: order.id,
        number,
        external_url: 'https://books.example.com/inv/1.pdf',
        issued_on: '2026-12-01',
      }),
      201,
    );
    expect(uploaded).toMatchObject({ status: 'issued', provider: 'external_url', number });
    const download = ok<{ url: string }>(await get(`/order-invoice/${uploaded.id}/download`));
    expect(download.url).toBe('https://books.example.com/inv/1.pdf');
    const other = await seedOrder();
    const duplicate = await post('/order-invoice/upload', {
      order_id: other.id,
      number,
      external_url: 'https://books.example.com/inv/2.pdf',
      issued_on: '2026-12-01',
    });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate)?.code).toBe('UNIQUE');
  });

  it('takes a private file only', async () => {
    const order = await seedOrder();
    const media = await app.seedKey(['assets:read', 'assets:read_private', 'assets:write']);
    const file = async (visibility: 'private' | 'public') =>
      ok<{ asset: { id: string } }>(
        await post(
          '/asset/upload-inline',
          {
            filename: `${visibility}.pdf`,
            content_base64: Buffer.from(`%PDF-1.4 ${visibility}`).toString('base64'),
            declared_mime_type: 'application/pdf',
            intended_kind: 'document',
            visibility,
          },
          media,
        ),
      ).asset.id;
    const upload = async (assetId: string) =>
      post('/order-invoice/upload', {
        order_id: order.id,
        number: `PAPER-${assetId}`.slice(0, 64),
        asset_id: assetId,
        issued_on: '2026-12-01',
        total_gross_amount: '100.00',
      });
    const refused = await upload(await file('public'));
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID', field: 'asset_id' });

    const assetId = await file('private');
    const uploaded = ok<InvoiceOut>(await upload(assetId), 201);
    expect(uploaded).toMatchObject({
      provider: 'manual_upload',
      has_document: true,
      total_gross_amount: '100.00',
    });
    // The media library knows that the file is in use.
    const usage = await app.inEnvironment(() =>
      db.execute<{ n: number }>(sql`select count(*)::int as n from asset_usage
        where asset_id = ${decodePublicId('ast', assetId)}::uuid and entity_type = 'order_invoice'`),
    );
    expect(usage.rows[0]?.n).toBe(1);
  });

  it('the job hands an automatic invoice to the app and asks again three times', async () => {
    await settings({
      invoice_provider: 'app',
      invoice_app_id: newId(),
      auto_issue_invoice_on: 'order_paid',
    });
    const order = await seedOrder();
    await charge(order, '100.00');
    const current = async () => (await invoicesOf(order.id))[0];
    expect(await current()).toMatchObject({ status: 'requested', available_actions: ['update'] });
    answer = new Error('timeout');
    await runJob();
    expect(await current()).toMatchObject({ status: 'failed', error_message: 'timeout' });
    const calls = () =>
      generated.filter((payload) => (payload['order'] as { id: string }).id === order.id).length;
    expect(calls()).toBe(1);
    await runJob();
    expect(calls()).toBe(1);
    for (const minutes of [2, 6, 31, 600]) await runJob(minutes);
    expect(calls()).toBe(4);
    await settings({
      invoice_provider: 'internal',
      invoice_app_id: null,
      auto_issue_invoice_on: 'never',
    });
  });

  it('asks the invoice app; a failure can be retried', async () => {
    await settings({ invoice_provider: 'app', invoice_app_id: newId() });
    const order = await seedOrder();
    answer = new Error('timeout');
    const failed = ok<InvoiceOut>(await post('/order-invoice', { order_id: order.id }), 201);
    expect(failed).toMatchObject({ status: 'failed', provider: 'app' });
    expect(failed.available_actions).toEqual(['retry', 'update']);
    expect(generated.at(-1)).toMatchObject({ kind: 'invoice', invoice_id: failed.id });

    answer = { status: 'issued', number: 'APP-77', pdf_url: 'https://app.example.com/77.pdf' };
    const issued = ok<InvoiceOut>(await post(`/order-invoice/${failed.id}/retry`));
    expect(issued).toMatchObject({
      status: 'issued',
      number: 'APP-77',
      external_url: 'https://app.example.com/77.pdf',
      has_document: true,
    });

    // An asynchronous app answers `pending` and completes it with order_invoice.update.
    const later = await seedOrder();
    answer = { status: 'pending', external_id: 'job-9' };
    const pending = ok<InvoiceOut>(await post('/order-invoice', { order_id: later.id }), 201);
    expect(pending.status).toBe('requested');
    const completed = ok<InvoiceOut>(
      await app.call(staff, 'PATCH', `/order-invoice/${pending.id}`, {
        status: 'issued',
        number: 'APP-78',
        external_url: 'https://app.example.com/78.pdf',
      }),
    );
    expect(completed).toMatchObject({ status: 'issued', number: 'APP-78' });
    await settings({ invoice_provider: 'internal', invoice_app_id: null });
  });

  it('needs orders:write to request (PERMISSION_DENIED)', async () => {
    const order = await seedOrder();
    const denied = await post('/order-invoice', { order_id: order.id }, clerk);
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
  });
});
