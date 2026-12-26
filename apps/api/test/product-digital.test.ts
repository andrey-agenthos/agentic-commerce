import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';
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
 * F07.11 digital products: content only on digital variants (BR-F07-60), the publish gate
 * (BR-F07-54), a link per fulfilled digital line (§8.14, BR-F18-44), reissue and the counted
 * download that exhausts the link (§7.4).
 */

const payments = new MemoryPayments();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
};

let app: CatalogApp;
let admin: string;
let pk: string;
let world: ReturnType<typeof orderWorld>;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);

async function resolve(token: string) {
  const response = await app.app.inject({
    method: 'POST',
    url: '/storefront/api/digital-download/resolve',
    remoteAddress: '198.51.100.7',
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    payload: { token },
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function digitalVariant() {
  const type = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName('E-book'),
      kind: 'digital',
      has_variants: true,
      is_shipping_required: false,
    }),
    201,
  ).id;
  const made = await post('/product', {
    product_type: type,
    name: uniqueName('Guide'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `DG-${randomUUID().slice(0, 8)}` }],
  });
  return (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'product-digital', orders: deps });
  admin = await app.seedKey([...ORDER_TEST_PERMISSIONS]);
  world = orderWorld(app, () => admin, deps);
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
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('digital content (F07.11)', () => {
  it('BR-F07-60, BR-F07-54: content only on digital variants; the gate sees a missing one', async () => {
    const physical = await world.variant();
    expect(
      errorOf(
        await app.call(admin, 'PUT', `/digital-content/${physical}`, {
          external_url: 'https://files.example.com/guide.pdf',
        }),
      ),
    ).toMatchObject({ code: 'DIGITAL_CONTENT_NOT_ALLOWED' });

    const variant = await digitalVariant();
    const uuid = decodePublicId('var', variant) as string;
    const { DigitalPublishChecks } = await import('../src/products/digital.js');
    const checks = new DigitalPublishChecks();
    expect(await app.inEnvironment(() => checks.digitalContentMissing([uuid]))).toEqual([uuid]);

    const set = ok(
      await app.call(admin, 'PUT', `/digital-content/${variant}`, {
        external_url: 'https://files.example.com/guide.pdf',
        license_text: 'Personal use only.',
      }),
    );
    expect(set).toMatchObject({
      external_url: 'https://files.example.com/guide.pdf',
      use_default_settings: true,
      effective: { max_downloads: 5, url_valid_days: 30, automatic_fulfillment: true },
    });
    expect(await app.inEnvironment(() => checks.digitalContentMissing([uuid]))).toEqual([]);
  });

  it('§8.14: fulfilling a digital line issues a link; reissue answers a URL; downloads exhaust it', async () => {
    const variant = await digitalVariant();
    ok(
      await app.call(admin, 'PUT', `/digital-content/${variant}`, {
        external_url: 'https://files.example.com/course.zip',
        use_default_settings: false,
        max_downloads: 2,
        url_valid_days: 7,
      }),
    );
    const channel = await world.channel([]);
    const order = await world.order(
      channel,
      [
        {
          variantId: decodePublicId('var', variant) as string,
          productTypeKind: 'digital',
          isShippingRequired: false,
          quantity: 1,
          unitGross: '25.0000',
        },
      ],
      false,
    );
    payments.charge(order.uuid, '25.00');
    ok(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    const listed = ok<{ items: { id: string; status: string; max_downloads: number }[] }>(
      await app.call(admin, 'GET', `/digital-download-link?order_id=${order.id}`),
    );
    expect(listed.items).toHaveLength(1);
    const wrong = await app.call(
      admin,
      'GET',
      `/digital-download-link?order_id=prd_2KqX7mQ2nWc9RtYb1KzLpE`,
    );
    expect(errorOf(wrong)).toMatchObject({ code: 'INVALID_REFERENCE', field: 'order_id' });
    expect(listed.items[0]).toMatchObject({ status: 'active', max_downloads: 2 });
    const created = await app.eventsOf('digital_download.link_created');
    expect(created.length).toBeGreaterThanOrEqual(1);

    const first = listed.items[0] as { id: string };
    const reissued = ok<{ link: { id: string; status: string }; url: string }>(
      await post(`/digital-download-link/${first.id}/reissue`, { max_downloads: 1 }),
    );
    expect(reissued.link.status).toBe('active');
    const token = reissued.url.split('/downloads/')[1] as string;
    expect(token.length).toBeGreaterThan(20);

    const again = ok<{
      items: { id: string; status: string; replaced_by_link_id: string | null }[];
    }>(await app.call(admin, 'GET', `/digital-download-link?order_id=${order.id}&status=revoked`));
    expect(again.items[0]).toMatchObject({ id: first.id, replaced_by_link_id: reissued.link.id });

    const download = await resolve(token);
    expect(download.status, JSON.stringify(download.body)).toBe(200);
    expect(download.body).toMatchObject({
      url: 'https://files.example.com/course.zip',
      remaining: 0,
    });
    const gone = await resolve(token);
    expect(gone.status).toBe(410);
    expect(JSON.stringify(gone.body)).toContain('exhausted');
    expect((await resolve('x'.repeat(43))).status).toBe(404);

    const revoke = await post(`/digital-download-link/${reissued.link.id}/revoke`, {
      reason: 'chargeback',
    });
    expect(ok<{ status: string }>(revoke).status).toBe('revoked');
    expect(
      errorOf(await post(`/digital-download-link/${reissued.link.id}/revoke`, { reason: 'again' })),
    ).toMatchObject({ code: 'STATE_TRANSITION' });

    expect(
      errorOf(await app.call(admin, 'DELETE', `/digital-content/${variant}`, {})),
    ).toMatchObject({ code: 'DEPENDENCY' });
    expect(
      ok<{ revoked_links: number }>(
        await app.call(admin, 'DELETE', `/digital-content/${variant}`, { force: true }),
      ),
    ).toEqual({ revoked_links: 0 });
  });
});
