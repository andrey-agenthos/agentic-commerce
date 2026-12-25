import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F18.16 the shopper's returns (§9.11): eligibility with customer-selectable reasons, request,
 * list, get, label and cancel — for signed-in shoppers and guests with the order token — on the
 * F18.11 staff returns (`returns.ts`).
 */

type Result = { status: number; body: Json };

let app: CatalogApp;
let channel: { uuid: string; id: string };
let staff: string;
let pk: string;
let warehouse: string;
let ip = 0;
let sequence = 0;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: Result) =>
  (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];

async function sf(
  method: 'GET' | 'POST',
  path: string,
  body?: Json,
  customerToken?: string,
): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(customerToken === undefined ? {} : { 'x-customer-token': customerToken }),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

/** A shopper signed in through F14 (register, confirm). */
async function shopper(): Promise<{ token: string; customerId: string }> {
  const email = `self.${String((sequence += 1))}.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('POST', '/customer/register', {
      email,
      password: 'Plavi konj 2026!',
      channel: channel.id,
    }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('POST', '/customer/confirm-account', { token: requested?.['token'] }),
  );
  return {
    token: confirmed.tokens.token,
    customerId: decodePublicId('cus', made.customer.id) as string,
  };
}

async function settings(values: Partial<schema.ChannelOrderSettingsRow>): Promise<void> {
  await app.inEnvironment(async () => {
    await db
      .insert(schema.channelOrderSettings)
      .values({ channel_id: channel.uuid, environment_id: app.env.id, ...values })
      .onConflictDoUpdate({ target: schema.channelOrderSettings.channel_id, set: values });
  });
}

type Seeded = { id: string; uuid: string; token: string; email: string; line: string };

/** An order of the shopper (or a guest): placed `placedMinutesAgo`, delivered when `delivered`. */
async function seedOrder(options: {
  customerId?: string;
  placedMinutesAgo: number;
  delivered?: boolean;
  partlyFulfilled?: boolean;
}): Promise<Seeded> {
  sequence += 1;
  const id = newId();
  const lineId = newId();
  const token = `self-${String(sequence)}-${id}`;
  const email = `guest${String(sequence)}@example.com`;
  const placedAt = new Date(Date.now() - options.placedMinutesAgo * MINUTE);
  const fulfilled = options.delivered === true ? 2 : options.partlyFulfilled === true ? 1 : 0;
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id,
      environment_id: app.env.id,
      number: String(8000 + sequence),
      public_token: token,
      status:
        options.delivered === true
          ? 'fulfilled'
          : options.partlyFulfilled === true
            ? 'partially_fulfilled'
            : 'unfulfilled',
      origin: 'checkout',
      channel_id: channel.uuid,
      customer_id: options.customerId ?? null,
      customer_email: email,
      customer_locale: 'en',
      billing_address: {
        first_name: 'Ana',
        last_name: 'Buyer',
        street_address_1: 'Ulica 1',
        city: 'Mostar',
        country: 'BA',
      },
      requires_shipping: true,
      currency: 'BAM',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_gross_amount: '0',
      shipping_net_amount: '0',
      total_gross_amount: '100.00',
      total_tax_amount: '14.53',
      amount_due: '0',
      confirmed_at: placedAt,
      placed_at: placedAt,
      shipment_status: options.delivered === true ? 'delivered' : 'none',
    });
    await db.insert(schema.orderLine).values({
      id: lineId,
      environment_id: app.env.id,
      order_id: id,
      product_type_kind: 'standard',
      product_name: 'Trail shoe',
      variant_name: '43',
      sku: `SELF-${String(sequence)}`,
      is_shipping_required: true,
      quantity: 2,
      quantity_fulfilled: fulfilled,
      undiscounted_unit_price_net_amount: '43.59',
      undiscounted_unit_price_gross_amount: '50.00',
      undiscounted_total_price_net_amount: '87.18',
      undiscounted_total_price_gross_amount: '100.00',
      base_unit_price_amount: '50.00',
      unit_price_net_amount: '43.59',
      unit_price_gross_amount: '50.00',
      line_subtotal_net_amount: '87.18',
      line_subtotal_gross_amount: '100.00',
      total_price_net_amount: '85.47',
      total_price_gross_amount: '100.00',
      tax_amount: '14.53',
    });
    if (fulfilled > 0) {
      const fulfillmentId = newId();
      const delivered = new Date(Date.now() - DAY);
      await db.insert(schema.orderFulfillment).values({
        id: fulfillmentId,
        environment_id: app.env.id,
        order_id: id,
        number: `${String(8000 + sequence)}-F1`,
        sequence: 1,
        status: options.delivered === true ? 'delivered' : 'shipped',
        warehouse_id: decodePublicId('wh', warehouse),
        delivery_type: 'shipping',
        fulfilled_at: delivered,
        shipped_at: delivered,
        ...(options.delivered === true ? { delivered_at: delivered } : {}),
      });
      await db.insert(schema.orderFulfillmentLine).values({
        environment_id: app.env.id,
        fulfillment_id: fulfillmentId,
        order_line_id: lineId,
        quantity: fulfilled,
      });
    }
  });
  return {
    id: encodePublicId('ord', id),
    uuid: id,
    token,
    email,
    line: encodePublicId('orl', lineId),
  };
}

type ReturnOut = {
  id: string;
  number: string;
  status: string;
  label_available: boolean;
  available_actions: string[];
  lines: { quantity_requested: number; reason: { code: string } | null; resolution: string }[];
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'order-return-shopper' });
  channel = await app.seedChannel('BAS', 'BAM');
  staff = await app.seedKey([
    'orders:read',
    'returns:read',
    'returns:settings',
    'warehouses:read',
    'warehouses:write',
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
  warehouse = ok<{ id: string }>(
    await app.call(staff, 'POST', '/warehouse', {
      name: uniqueName('Self WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  await settings({
    customer_cancel_window_minutes: 30,
    default_return_warehouse_id: decodePublicId('wh', warehouse) as string,
  });
}, 240_000);
afterAll(() => app.stop());

describe('shopper returns', () => {
  it('eligibility, request with reason rules, list, get, label and cancel', async () => {
    const anna = await shopper();
    const eve = await shopper();
    const order = await seedOrder({
      customerId: anna.customerId,
      placedMinutesAgo: 3 * 24 * 60,
      delivered: true,
    });
    const eligibility = ok<{
      reasons: { code: string; requires_comment: boolean }[];
      lines: { order_line_id: string; returnable_quantity: number; variant_name: string | null }[];
      return_methods: string[];
      allowed_resolutions: string[];
    }>(await sf('POST', '/return/eligibility-mine', { order_id: order.id }, anna.token));
    // Store credit lives on the customer's account (BR-F18-66); a guest is offered the refund only.
    expect(eligibility.allowed_resolutions).toEqual(['refund', 'store_credit']);
    expect(eligibility.lines).toEqual([
      expect.objectContaining({
        order_line_id: order.line,
        returnable_quantity: 2,
        variant_name: '43',
      }),
    ]);
    const codes = eligibility.reasons.map((reason) => reason.code);
    expect(codes).toContain('size_too_small');
    expect(codes).not.toContain('goodwill');
    expect(eligibility.reasons.find((reason) => reason.code === 'other')?.requires_comment).toBe(
      true,
    );
    expect(eligibility.return_methods).toEqual(['label', 'own_shipping']);

    // A reason staff keep for themselves cannot be chosen by the shopper.
    await app.inEnvironment(() =>
      db
        .update(schema.returnReason)
        .set({ is_customer_selectable: false })
        .where(
          and(
            eq(schema.returnReason.environment_id, app.env.id),
            eq(schema.returnReason.code, 'wrong_item_sent'),
          ),
        ),
    );
    const line = (reason: string, extra: Json = {}) => ({
      order_id: order.id,
      lines: [{ order_line_id: order.line, quantity: 1, reason_code: reason, ...extra }],
    });
    expect(
      errorOf(await sf('POST', '/return/request-mine', line('wrong_item_sent'), anna.token)),
    ).toMatchObject({ code: 'NOT_FOUND', field: 'lines.0.reason_code' });
    expect(errorOf(await sf('POST', '/return/request-mine', line('other'), anna.token))?.code).toBe(
      'RETURN_REASON_DETAILS_REQUIRED',
    );
    expect(
      errorOf(
        await sf(
          'POST',
          '/return/request-mine',
          {
            ...line('size_too_small'),
            lines: [{ order_line_id: order.line, quantity: 3, reason_code: 'size_too_small' }],
          },
          anna.token,
        ),
      )?.code,
    ).toBe('RETURN_NOT_ALLOWED');

    // A photo reason needs a description: shoppers cannot upload photos yet (F09).
    expect(
      eligibility.reasons.find((reason) => reason.code === 'defective')?.requires_comment,
    ).toBe(true);
    expect(
      errorOf(await sf('POST', '/return/request-mine', line('defective'), anna.token))?.code,
    ).toBe('RETURN_REASON_DETAILS_REQUIRED');
    const defective = ok<ReturnOut>(
      await sf(
        'POST',
        '/return/request-mine',
        line('defective', { comment: 'The sole came off' }),
        anna.token,
      ),
      201,
    );
    ok(await sf('POST', '/return/cancel-mine', { id: defective.id }, anna.token));

    const requested = ok<ReturnOut>(
      await sf(
        'POST',
        '/return/request-mine',
        { ...line('size_too_small'), comment: 'One size up please' },
        anna.token,
      ),
      201,
    );
    expect(requested).toMatchObject({
      status: 'requested',
      label_available: false,
      available_actions: ['cancel'],
      lines: [{ quantity_requested: 1, reason: { code: 'size_too_small' }, resolution: 'refund' }],
    });
    const stored = await app.inEnvironment(async () => {
      const [found] = await db
        .select()
        .from(schema.orderReturn)
        .where(eq(schema.orderReturn.id, decodePublicId('ret', requested.id) as string));
      return found;
    });
    expect(stored).toMatchObject({
      requested_by: 'customer',
      customer_comment: 'One size up please',
    });

    const mine = ok<{ items: ReturnOut[] }>(await sf('POST', '/return/list-mine', {}, anna.token));
    expect(mine.items.map((item) => item.id)).toContain(requested.id);
    expect(
      ok<{ items: ReturnOut[] }>(await sf('POST', '/return/list-mine', {}, eve.token)).items,
    ).toEqual([]);
    expect(
      ok<{ items: ReturnOut[] }>(
        await sf('POST', '/return/list-mine', { token: order.token }),
      ).items.map((item) => item.id),
    ).toEqual([requested.id, defective.id]);
    expect(
      ok<ReturnOut>(await sf('POST', '/return/get-mine', { id: requested.id }, anna.token)).number,
    ).toBe(requested.number);
    expect((await sf('POST', '/return/get-mine', { id: requested.id }, eve.token)).status).toBe(
      404,
    );
    expect(
      errorOf(await sf('POST', '/return/get-label', { id: requested.id }, anna.token))?.code,
    ).toBe('LABEL_NOT_AVAILABLE');

    expect((await sf('POST', '/return/cancel-mine', { id: requested.id }, eve.token)).status).toBe(
      404,
    );
    const cancelled = ok<ReturnOut>(
      await sf('POST', '/return/cancel-mine', { id: requested.id }, anna.token),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', available_actions: [] });
    expect(
      errorOf(await sf('POST', '/return/cancel-mine', { id: requested.id }, anna.token))?.code,
    ).toBe('STATE_TRANSITION');
  });

  it('a guest requests with the order token and its email', async () => {
    const order = await seedOrder({ placedMinutesAgo: 3 * 24 * 60, delivered: true });
    const body = {
      token: order.token,
      lines: [{ order_line_id: order.line, quantity: 2, reason_code: 'changed_mind' }],
    };
    expect(errorOf(await sf('POST', '/return/request-mine', body))?.code).toBe('INVALID');
    expect(
      (await sf('POST', '/return/request-mine', { ...body, email: 'eve@example.com' })).status,
    ).toBe(404);
    const made = ok<ReturnOut>(
      await sf('POST', '/return/request-mine', { ...body, email: order.email }),
      201,
    );
    expect(made.lines[0]?.quantity_requested).toBe(2);
    expect(
      ok<ReturnOut>(await sf('POST', '/return/get-mine', { id: made.id, token: order.token })).id,
    ).toBe(made.id);
  });
});
