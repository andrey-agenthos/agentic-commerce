import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoCheckoutStock } from '../src/checkout/ports.js';
import { generateToken } from '../src/api-keys/token.js';
import { NoTaxes } from '../src/checkout/pricing/steps.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F15.1 checkout core: create/get, lines add/update/delete with the §5.2 merge key and the
 * BR-F15-02..04 validation, email (BR-F15-10), metadata (BR-F15-09), activity, events, and
 * AC-F15-01 without tax (base prices only: totals = base).
 */

type Result = { status: number; body: Json };
type Line = {
  id: string;
  quantity: number;
  metadata: Json;
  variant: { id: string } | null;
  unit_price: { gross: string; net: string };
  total: { gross: string; net: string; tax: string };
  prior_unit_price: string | null;
};
type Checkout = {
  id: string;
  version: number;
  email: string | null;
  lines: Line[];
  totals: {
    subtotal: { gross: string; net: string };
    total: { gross: string; net: string };
    tax_total: string;
    amount_due: string;
    tax_status: string;
  };
  problems: { code: string; line_id: string | null; message: string; message_key: string }[];
  can_complete: boolean;
  metadata: Json;
  prices_expire_at: string | null;
  line_results?: { input_index: number; line_id: string; quantity_added: number }[];
};
type Made = { id: string; variants: { id: string }[] };

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let productType: string;
let categoryId: string;
let skus = 0;
let tee: Made;
let mug: Made;
let unlisted: Made;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);

async function sf(path: string, body?: Json, method: 'GET' | 'POST' = 'POST'): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: '198.51.100.7',
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Checkout>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

async function publishable(): Promise<string> {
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
  return generated.token;
}

async function product(name: string, price: string, listed = true): Promise<Made> {
  return ok<Made>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName(name),
      status: 'active',
      primary_category: categoryId,
      ...(listed
        ? {
            channel_listings: [
              {
                channel: pl.id,
                is_published: true,
                published_at: minutes(-5),
                available_for_purchase_at: minutes(-1),
              },
            ],
          }
        : {}),
      variants: [
        {
          sku: `CO-${String(++skus)}-${newId().slice(0, 8)}`,
          ...(listed ? { channel_listings: [{ channel: pl.id, price }] } : {}),
        },
      ],
    }),
    201,
  );
}

const variantOf = (made: Made) => made.variants[0]?.id as string;
const create = async (body: Json = {}) =>
  ok(await sf('/checkout', { channel: pl.id, ...body }), 201);

beforeAll(async () => {
  // AC-F15-01 without tax: the identity tax step (F15.4 binds F12 taxes; checkout-taxes.test.ts).
  app = await startCatalogApp({
    slug: 'checkout-core',
    checkout: { steps: { taxes: new NoTaxes() }, stock: new NoCheckoutStock() },
  });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`),
  );
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'checkouts:read',
  ]);
  pk = await publishable();
  productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Shirts') }),
    201,
  ).id;
  tee = await product('Tee', '99.00');
  mug = await product('Mug', '25.50');
  unlisted = await product('Hidden', '10.00', false);
}, 180_000);
afterAll(() => app.stop());

describe('AC-F15-01 without tax', () => {
  it('prices two units of a 99.00 variant at 198.00 with nothing to pay but the base', async () => {
    const empty = await create();
    expect(empty.lines).toEqual([]);
    expect(empty.problems.map((p) => p.code).sort()).toEqual([
      'BILLING_ADDRESS_REQUIRED',
      'EMAIL_REQUIRED',
      'EMPTY_CHECKOUT',
    ]);
    expect(empty.can_complete).toBe(false);

    const added = ok(
      await sf(`/checkout/${empty.id}/lines`, {
        lines: [{ variant_id: variantOf(tee), quantity: 2 }],
      }),
    );
    expect(added.lines).toHaveLength(1);
    const [line] = added.lines;
    expect(line?.quantity).toBe(2);
    expect(line?.unit_price.gross).toBe('99.00');
    expect(line?.total).toMatchObject({ gross: '198.00', net: '198.00', tax: '0.00' });
    expect(line?.prior_unit_price).toBe('99.00');
    expect(added.totals).toMatchObject({
      subtotal: { gross: '198.00', net: '198.00' },
      total: { gross: '198.00', net: '198.00' },
      tax_total: '0.00',
      amount_due: '198.00',
      tax_status: 'not_calculated',
    });
    // F15.3: the address problems join (checkout-customer.test.ts).
    expect(added.problems.map((p) => p.code)).toEqual([
      'EMAIL_REQUIRED',
      'SHIPPING_ADDRESS_REQUIRED',
      'BILLING_ADDRESS_REQUIRED',
      'DELIVERY_METHOD_REQUIRED',
    ]);
    expect(added.problems[0]?.message_key).toBe('checkout.problem.EMAIL_REQUIRED');
    expect(added.prices_expire_at).not.toBeNull();
    expect(added.version).toBe(empty.version + 1);
    expect(added.line_results).toEqual([{ input_index: 0, line_id: line?.id, quantity_added: 2 }]);

    // No stock reservation without email (01 §7).
    const touched = ok<{ reservation_expires_at: string | null }>(
      await sf(`/checkout/${empty.id}/touch`, {}),
    );
    expect(touched.reservation_expires_at).toBeNull();

    // The read returns the stored prices; the admin view shows the step-1 source.
    const read = ok(await sf(`/checkout/${empty.id}`, undefined, 'GET'));
    expect(read.totals.amount_due).toBe('198.00');
    const adminView = ok<{
      lines: { price_source: string; base_unit_price: string }[];
      pricing_version: number;
      origin: string;
    }>(await call('GET', `/checkout/${empty.id}`));
    expect(adminView.lines[0]).toMatchObject({ price_source: 'listing', base_unit_price: '99.00' });
    expect(adminView.origin).toBe('storefront');
    expect(adminView.pricing_version).toBeGreaterThan(0);
  });
});

describe('lines', () => {
  it('merges equal lines and keeps lines with other metadata or force_new_line apart', async () => {
    const c = await create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    const next = ok(
      await sf(`/checkout/${c.id}/lines`, {
        expected_version: c.version,
        lines: [
          { variant_id: variantOf(tee), quantity: 2 },
          { variant_id: variantOf(tee), quantity: 1, metadata: { engraving: 'A' } },
          { variant_id: variantOf(tee), quantity: 1, force_new_line: true },
          { variant_id: variantOf(mug), quantity: 3 },
          { variant_id: variantOf(mug), quantity: 1 },
        ],
      }),
    );
    expect(next.lines.map((l) => l.quantity)).toEqual([3, 1, 1, 4]);
    const results = next.line_results ?? [];
    expect(results[0]?.line_id).toBe(c.lines[0]?.id);
    expect(results[3]?.line_id).toBe(results[4]?.line_id);
    expect(next.totals.subtotal.gross).toBe('597.00'); // 5 × 99.00 + 4 × 25.50
  });

  it('rejects unavailable variants, invalid quantities and too many lines, all or nothing', async () => {
    const c = await create({ lines: [{ variant_id: variantOf(mug), quantity: 1 }] });
    const hidden = await sf(`/checkout/${c.id}/lines`, {
      lines: [
        { variant_id: variantOf(tee), quantity: 1 },
        { variant_id: variantOf(unlisted), quantity: 1 },
      ],
    });
    expect(hidden.status).toBe(422);
    expect(code(hidden)).toBe('VARIANT_NOT_AVAILABLE');

    const tooMany = await sf(`/checkout/${c.id}/lines`, {
      lines: [{ variant_id: variantOf(mug), quantity: 999 }],
    });
    expect(code(tooMany)).toBe('QUANTITY_INVALID');
    expect(errorOf(tooMany)?.details).toMatchObject({ max_quantity: 999 });

    await app.inEnvironment(() =>
      db
        .update(schema.channelCheckoutSettings)
        .set({ max_lines: 2 })
        .where(sql`${schema.channelCheckoutSettings.channel_id} = ${pl.uuid}`),
    );
    try {
      const full = await sf(`/checkout/${c.id}/lines`, {
        lines: [
          { variant_id: variantOf(tee), quantity: 1 },
          { variant_id: variantOf(tee), quantity: 1, force_new_line: true },
        ],
      });
      expect(code(full)).toBe('MAX_LINES_REACHED');
    } finally {
      await app.inEnvironment(() =>
        db
          .update(schema.channelCheckoutSettings)
          .set({ max_lines: 500 })
          .where(sql`${schema.channelCheckoutSettings.channel_id} = ${pl.uuid}`),
      );
    }
    const after = ok(await sf(`/checkout/${c.id}`, undefined, 'GET'));
    expect(after.lines.map((l) => l.quantity)).toEqual([1]);
  });

  it('updates quantity and metadata, removes with 0 and deletes lines', async () => {
    const c = await create({
      lines: [
        { variant_id: variantOf(tee), quantity: 1 },
        { variant_id: variantOf(mug), quantity: 2 },
      ],
    });
    const [teeLine, mugLine] = c.lines;
    const updated = ok(
      await sf(`/checkout/${c.id}/lines/update`, {
        lines: [
          { line_id: teeLine?.id, quantity: 4, metadata: { size: 'M' } },
          { line_id: mugLine?.id, quantity: 0 },
        ],
      }),
    );
    expect(updated.lines).toHaveLength(1);
    expect(updated.lines[0]).toMatchObject({ quantity: 4, metadata: { size: 'M' } });
    expect(updated.totals.subtotal.gross).toBe('396.00');

    const missing = await sf(`/checkout/${c.id}/lines/delete`, { line_ids: [mugLine?.id] });
    expect(code(missing)).toBe('LINE_NOT_FOUND');

    const other = await sf(`/checkout/${c.id}/lines/update`, {
      lines: [{ line_id: teeLine?.id, variant_id: variantOf(mug) }],
    });
    expect(code(other)).toBe('VARIANT_NOT_AVAILABLE');

    const emptied = ok(await sf(`/checkout/${c.id}/lines/delete`, { line_ids: [teeLine?.id] }));
    expect(emptied.lines).toEqual([]);
    expect(emptied.totals.amount_due).toBe('0.00');
    expect(emptied.problems.map((p) => p.code)).toContain('EMPTY_CHECKOUT');

    const events = (await app.eventsOf('checkout.updated'))
      .map((row) => row.data as { checkout: { id: string }; lines_changed: Json })
      .filter((data) => data.checkout.id === c.id);
    expect(events.at(-1)?.lines_changed).toEqual({
      added: [],
      removed: [teeLine?.id],
      quantity_changed: [],
    });
  });

  it('refuses a stale expected_version', async () => {
    const c = await create();
    const stale = await sf(`/checkout/${c.id}/lines`, {
      expected_version: c.version + 5,
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    expect(stale.status).toBe(409);
  });
});

describe('email and metadata', () => {
  it('normalizes the email and emits checkout.email_captured once (BR-F15-10)', async () => {
    const c = await create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    const first = ok(await sf(`/checkout/${c.id}/email`, { email: '  Anna@Example.COM ' }));
    expect(first.email).toBe('Anna@example.com');
    expect(first.problems.map((p) => p.code)).not.toContain('EMAIL_REQUIRED');
    ok(await sf(`/checkout/${c.id}/email`, { email: 'other@example.com' }));
    const captured = (await app.eventsOf('checkout.email_captured')).filter(
      (row) => (row.data as { checkout_id: string }).checkout_id === c.id,
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]?.data).toMatchObject({ email: 'Anna@example.com', total_gross: '99.00' });

    const invalid = await sf(`/checkout/${c.id}/email`, { email: 'not-an-email' });
    expect(code(invalid)).toBe('INVALID_EMAIL');
  });

  it('patches public metadata of the checkout and a line (BR-F15-09)', async () => {
    const c = await create({
      metadata: { a: 1, b: 2 },
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    const patched = ok(await sf(`/checkout/${c.id}/metadata`, { metadata: { b: null, c: 3 } }));
    expect(patched.metadata).toEqual({ a: 1, c: 3 });
    const line = ok(
      await sf(`/checkout/${c.id}/metadata`, {
        line_id: c.lines[0]?.id,
        metadata: { gift: 'yes' },
      }),
    );
    expect(line.lines[0]?.metadata).toEqual({ gift: 'yes' });
    const reserved = await sf(`/checkout/${c.id}/metadata`, { metadata: { _secret: 1 } });
    expect(code(reserved)).toBe('METADATA_LIMIT');
    const events = (await app.eventsOf('checkout.metadata_updated')).filter(
      (row) => (row.data as { checkout_id: string }).checkout_id === c.id,
    );
    expect(events).toHaveLength(2);
  });
});

describe('access and events', () => {
  it('emits checkout.created and answers NOT_FOUND for unknown ids', async () => {
    const c = await create({ email: 'buyer@example.com' });
    const created = (await app.eventsOf('checkout.created')).filter(
      (row) => (row.data as { checkout: { id: string } }).checkout.id === c.id,
    );
    expect(created).toHaveLength(1);
    const unknown = await sf(`/checkout/chk_${'0'.repeat(22)}`, undefined, 'GET');
    expect(unknown.status).toBe(404);
  });
});
