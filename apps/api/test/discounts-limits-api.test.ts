import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiscountCustomers } from '../src/discounts/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.8 over the API: live usage read from `promotion_redemption` — a per-customer limit across
 * the normalized email (AC-F13-18), reservations of other checkouts counting while the checkout's
 * own and expired ones do not (BR-F13-18) — and customer facts resolved through the customer port
 * when the caller leaves them out (F14 groups, F18 prior orders; AC-F13-20).
 */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let shirt: { variants: { id: string }[] };
const memberId = newId();
const groupId = newId();

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const minutes = (n: number) => new Date(Date.now() + n * 60_000);

type Result = {
  applied_discounts: { source_id: string | null; amount: string }[];
  trace: { source: { id: string }; reasons: { code: string; detail?: string }[] }[] | null;
};

const customers: DiscountCustomers = {
  groupsOf: (id) => Promise.resolve(id === memberId ? [groupId] : []),
  segmentsOf: () => Promise.resolve([]),
  loyaltyTierOf: () => Promise.resolve(null),
  priorOrders: (_id, email) => Promise.resolve(email === 'repeat@example.ba' ? 2 : 0),
};

async function promotion(body: Json): Promise<string> {
  const made = ok<{ id: string }>(
    await call('POST', '/promotion', {
      name: uniqueName('Limit'),
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 10,
          channels: [{ channel_id: pl.id }],
        },
      ],
      ...body,
    }),
    201,
  );
  return ok<{ id: string }>(await call('POST', `/promotion/${made.id}/activate`)).id;
}

const evaluate = async (body: Json): Promise<Result> =>
  ok<Result>(
    await call('POST', '/discount/evaluate', {
      channel: pl.id,
      lines: [{ line_id: 'l1', variant_id: shirt.variants[0]?.id, quantity: 2 }],
      trace: true,
      ...body,
    }),
  );

const reasonsOf = (result: Result, promotionId: string) =>
  result.trace?.find((entry) => entry.source.id === promotionId)?.reasons ?? [];

async function redemption(
  promotionId: string,
  values: Partial<typeof schema.promotionRedemption.$inferInsert>,
) {
  await app.inEnvironment(() =>
    db.insert(schema.promotionRedemption).values({
      promotion_id: decodePublicId('prm', promotionId) as string,
      channel_id: pl.uuid,
      currency: 'PLN',
      discount_amount: '10',
      ...values,
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-limits', discounts: { customers } });
  pl = await app.seedChannel('PL', 'PLN');
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'checkouts:write',
  ]);
  const productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  const categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Shirts') }),
    201,
  ).id;
  shirt = ok(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName('Shirt'),
      status: 'active',
      primary_category: categoryId,
      channel_listings: [
        {
          channel: pl.id,
          is_published: true,
          published_at: minutes(-5).toISOString(),
          available_for_purchase_at: minutes(-1).toISOString(),
        },
      ],
      variants: [
        {
          sku: `LIM-${newId().slice(0, 8)}`,
          channel_listings: [{ channel: pl.id, price: '100.00' }],
        },
      ],
    }),
    201,
  );
}, 180_000);
afterAll(() => app.stop());

describe('per-customer limit over a normalized email (AC-F13-18)', () => {
  it('refuses the promotion to the same person under another spelling of the address', async () => {
    const id = await promotion({ max_redemptions_per_customer: 1 });
    // The guest order used `jan.kowalski+x@gmail.com`; commit stores the normalized address.
    await redemption(id, {
      customer_email: 'jankowalski@gmail.com',
      status: 'redeemed',
      redeemed_at: new Date(),
    });
    const same = await evaluate({ customer: { email: 'jankowalski@gmail.com' } });
    expect(same.applied_discounts.some((entry) => entry.source_id === id)).toBe(false);
    expect(reasonsOf(same, id).map((reason) => reason.code)).toEqual(['CUSTOMER_LIMIT_REACHED']);
    const dotted = await evaluate({ customer: { email: 'Jan.Kowalski+other@googlemail.com' } });
    expect(reasonsOf(dotted, id).map((reason) => reason.code)).toEqual(['CUSTOMER_LIMIT_REACHED']);
    const other = await evaluate({ customer: { email: 'ana@example.ba' } });
    expect(other.applied_discounts.some((entry) => entry.source_id === id)).toBe(true);
  });
});

describe('live reservations (BR-F13-18)', () => {
  it("counts another checkout's live reservation, not its own and not an expired one", async () => {
    const id = await promotion({ max_redemptions: 1 });
    const mine = newId();
    await redemption(id, { status: 'reserved', reserved_until: minutes(-1), checkout_id: newId() });
    expect((await evaluate({})).applied_discounts.some((e) => e.source_id === id)).toBe(true);

    await redemption(id, { status: 'reserved', reserved_until: minutes(30), checkout_id: mine });
    const own = await evaluate({ checkout_id: encodePublicId('chk', mine) });
    expect(own.applied_discounts.some((entry) => entry.source_id === id)).toBe(true);
    const another = await evaluate({ checkout_id: encodePublicId('chk', newId()) });
    expect(another.applied_discounts.some((entry) => entry.source_id === id)).toBe(false);
    expect(reasonsOf(another, id).map((reason) => reason.code)).toEqual([
      'REDEMPTION_LIMIT_REACHED',
    ]);
  });
});

describe('customer facts from the customer port', () => {
  it('resolves groups (F14) when the caller does not give them', async () => {
    const id = await promotion({ eligible_customer_group_ids: [encodePublicId('cgr', groupId)] });
    const member = await evaluate({
      customer: { id: encodePublicId('cus', memberId), is_authenticated: true },
    });
    expect(member.applied_discounts.some((entry) => entry.source_id === id)).toBe(true);
    const stranger = await evaluate({
      customer: { id: encodePublicId('cus', newId()), is_authenticated: true },
    });
    expect(reasonsOf(stranger, id)).toEqual([{ code: 'CUSTOMER_NOT_ELIGIBLE', detail: 'group' }]);
    // Given groups win over the port.
    const given = await evaluate({
      customer: { id: encodePublicId('cus', memberId), is_authenticated: true, group_ids: [] },
    });
    expect(given.applied_discounts.some((entry) => entry.source_id === id)).toBe(false);
  });

  it('reads prior orders (F18) for first-order promotions (AC-F13-20)', async () => {
    const id = await promotion({ first_order_only: true });
    const repeat = await evaluate({ customer: { email: 'repeat@example.ba' } });
    expect(reasonsOf(repeat, id)).toEqual([
      { code: 'CUSTOMER_NOT_ELIGIBLE', detail: 'first_order' },
    ]);
    const first = await evaluate({ customer: { email: 'first@example.ba' } });
    expect(first.applied_discounts.some((entry) => entry.source_id === id)).toBe(true);
  });
});
