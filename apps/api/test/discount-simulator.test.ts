import { newId, db, eq, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.11 hints, trace and simulator over the API: the cart's near-miss hints
 * (`checkout.discount_hints`, AC-F13-09), `discount.simulate` with `at` and drafts
 * (AC-F13-37), `discount.simulate_checkout` and the support composite `discount.explain_checkout`.
 */

type Result = { status: number; body: Json };
type Hint = Json & {
  kind: string;
  message: string;
  missing_amount: { amount: string } | null;
  source: { type: string; id: string };
};
type Trace = {
  source: { id: string; name: string; simulated_status?: string };
  status: string;
  reasons: { code: string }[];
};
type Simulation = Json & {
  trace: Trace[];
  hints: Hint[];
  totals: { subtotal: string; discounts: string; shipping: string; discounted_total: string };
};

let app: CatalogApp;
let writer: string;
let reader: string;
let pk: string;
let pl: { uuid: string; id: string };
let productType: string;
let ip = 10;
let sequence = 0;
let variantId: string;
let tiered: string;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const errorOf = (result: Result) => (result.body['errors'] as { code: string }[] | undefined)?.[0];

async function sf(method: 'GET' | 'POST', path: string, body?: Json): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

async function variant(price: string): Promise<string> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: productType,
    name: uniqueName('Ball'),
    status: 'active',
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: ago(5),
        available_for_purchase_at: ago(1),
      },
    ],
    variants: [
      {
        sku: `SIM-${String((sequence += 1))}-${String(Date.now())}`,
        channel_listings: [{ channel: pl.id, price }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return (made.body['variants'] as { id: string }[])[0]?.id as string;
}

/** An order promotion, 10 % off in PL; `activate` with an optional future start. */
async function orderPromotion(activate: { startsAt?: string } | null): Promise<string> {
  const made = ok<{ id: string }>(
    await app.call(writer, 'POST', '/promotion', {
      name: uniqueName('Weekend'),
      type: 'order',
      ...(activate?.startsAt ? { starts_at: activate.startsAt } : {}),
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          channels: [{ channel_id: pl.id, reward_value: '10' }],
        },
      ],
    }),
    201,
  );
  if (activate) ok(await app.call(writer, 'POST', `/promotion/${made.id}/activate`));
  return made.id;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'discount-simulator',
    products: {
      settings: {
        read: () =>
          Promise.resolve({
            skuRequired: false,
            trackInventoryDefault: false,
            weightUnit: 'kg',
            requireCategoryOnPublish: false,
            omnibusMode: 'off',
          }),
      },
    },
  });
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Olymp', timezone: 'Europe/Warsaw', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db
      .insert(schema.channelCountry)
      .values({ environment_id: app.env.id, channel_id: pl.uuid, country_code: 'PL' });
  });
  writer = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'taxes:read',
    'taxes:write',
    'channels:read',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
  ]);
  reader = await app.seedKey(['discounts:read', 'checkouts:read']);
  ok(await app.call(writer, 'POST', '/tax-rate/prefill-eu', { overwrite: true }));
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
  const type = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Balls'),
    has_variants: true,
    is_shipping_required: false,
  });
  productType = type.body['id'] as string;
  variantId = await variant('170.00');
  const made = ok<{ id: string }>(
    await app.call(writer, 'POST', '/promotion', {
      name: uniqueName('Spend 200'),
      type: 'tiered',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'fixed',
          tier_basis: 'subtotal',
          tier_mode: 'all_units',
          channels: [
            { channel_id: pl.id, tiers: [{ threshold: '200', value_type: 'fixed', value: '20' }] },
          ],
        },
      ],
    }),
    201,
  );
  ok(await app.call(writer, 'POST', `/promotion/${made.id}/activate`));
  tiered = made.id;
}, 180_000);
afterAll(() => app.stop());

async function cart(): Promise<string> {
  const made = ok<{ id: string }>(
    await sf('POST', '/checkout', {
      channel: 'pl',
      email: 'anna@example.com',
      lines: [{ variant_id: variantId, quantity: 1 }],
    }),
    201,
  );
  return made.id;
}

describe('near-miss hints of a cart (AC-F13-09)', () => {
  it('returns "add 30 more" for a 170 cart and nothing once the tier is reached', async () => {
    const checkout = await cart();
    const { hints } = ok<{ hints: Hint[] }>(
      await sf('GET', `/checkout/${checkout}/discount-hints`),
    );
    expect(hints).toHaveLength(1);
    expect(hints[0]).toMatchObject({
      kind: 'subtotal_threshold',
      missing_amount: { amount: '30.00', currency: 'PLN' },
      source: { type: 'promotion', id: tiered },
    });
    expect(hints[0]?.message).toContain('30.00');

    ok(
      await sf('POST', `/checkout/${checkout}/lines`, {
        lines: [{ variant_id: variantId, quantity: 1 }],
      }),
    );
    expect(
      ok<{ hints: Hint[] }>(await sf('GET', `/checkout/${checkout}/discount-hints`)).hints,
    ).toEqual([]);
  });
});

describe('discount.simulate (AC-F13-37)', () => {
  it('refuses a quantity no cart can hold, with its field', async () => {
    const refused = await app.call(reader, 'POST', '/discount/simulate', {
      channel: pl.id,
      lines: [{ variant_id: variantId, quantity: 1_000_000 }],
    });
    expect(refused.status).toBe(422);
    expect(refused.body['errors']).toMatchObject([
      { code: 'OUT_OF_RANGE', field: 'lines[0].quantity' },
    ]);
  });

  it('evaluates drafts and scheduled promotions as live at `at`, labelled in the trace', async () => {
    const friday = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const draft = await orderPromotion(null);
    const scheduled = await orderPromotion({
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    const body = {
      channel: pl.id,
      lines: [{ variant_id: variantId, quantity: 1 }],
      at: friday,
      include_drafts: true,
      promotion_ids_only: [draft, scheduled],
    };
    const result = ok<Simulation>(await app.call(reader, 'POST', '/discount/simulate', body));
    const byId = new Map(result.trace.map((entry) => [entry.source.id, entry]));
    expect(byId.get(draft)?.source.simulated_status).toBe('draft');
    expect(byId.get(scheduled)?.source.simulated_status).toBe('scheduled');
    expect(result.trace.some((entry) => entry.status === 'applied')).toBe(true);
    expect(result.totals.subtotal).toBe('170.00');
    // Both 10 % order promotions apply, the second on what the first left: 17.00 + 15.30.
    expect(result.totals.discounts).toBe('32.30');
    expect(result.totals.discounted_total).toBe('137.70');

    // Without drafts and now: the draft is not a candidate, the scheduled one is not live.
    const now = ok<Simulation>(
      await app.call(reader, 'POST', '/discount/simulate', {
        ...body,
        at: undefined,
        include_drafts: false,
      }),
    );
    expect(now.trace.find((entry) => entry.source.id === draft)).toBeUndefined();
    const notLive = now.trace.find((entry) => entry.source.id === scheduled);
    expect(notLive?.status).toBe('not_applied');
    expect(notLive?.source.simulated_status).toBeUndefined();
    expect(now.totals.discounts).toBe('0.00');
  });

  it('needs discounts:read', async () => {
    const other = await app.seedKey(['checkouts:read']);
    const refused = await app.call(other, 'POST', '/discount/simulate', {
      channel: pl.id,
      lines: [{ variant_id: variantId, quantity: 1 }],
    });
    expect(refused.status).toBe(403);
  });
});

describe('discount.simulate_checkout and discount.explain_checkout', () => {
  it('simulates a real cart and explains it in sentences', async () => {
    const checkout = await cart();
    const simulation = ok<Simulation>(
      await app.call(reader, 'POST', '/discount/simulate-checkout', { checkout_id: checkout }),
    );
    const entry = simulation.trace.find((candidate) => candidate.source.id === tiered);
    expect(entry?.status).toBe('not_applied');
    expect(simulation.hints[0]?.source.id).toBe(tiered);
    expect(simulation.totals.subtotal).toBe('170.00');

    const explained = ok<{ explanation: string[]; simulation: Simulation }>(
      await app.call(reader, 'POST', '/discount/explain-checkout', { checkout_id: checkout }),
    );
    expect(explained.explanation.some((text) => text.includes('did not apply'))).toBe(true);
    expect(explained.explanation).toContain(simulation.hints[0]?.message);

    const missing = await app.call(reader, 'POST', '/discount/simulate-checkout', {
      checkout_id: 'chk_0000000000000000000000',
    });
    expect(missing.status).toBe(404);
    expect(errorOf(missing)?.code).toBe('NOT_FOUND');
  });
});
