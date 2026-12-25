import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { merchandisingConsumer, merchandisingProductOf } from '../src/consumers/merchandising.js';

/**
 * F11.4 §8.3.2: product changes queue relation rule runs with the product as a source.
 * F11.6 §8.4.1: F18 order events keep the order baskets of co-purchase mining.
 */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

function productEvent(type: string, productId: string, data: Record<string, unknown> = {}) {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: '2026-12-23T09:00:00.000Z',
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: type.split('.')[0], id: productId },
    data,
  } as unknown as EventEnvelope;
}

const queued = () =>
  runInScope(
    scope,
    async () =>
      (
        await db.execute<{ rule_id: string; product_ids: string[] }>(sql`
          select rule_id::text, array(select jsonb_array_elements_text(scope->'product_ids')) as product_ids
            from relation_rule_run where status = 'queued' order by rule_id`)
      ).rows,
  );

const rule = (status: 'active' | 'paused') => ({
  id: newId(),
  environment_id: envId,
  name: `rule ${status}`,
  status,
  relation_type: 'complementary' as const,
  source_selector: { field: 'product_kind', op: 'in', value: ['standard'] },
  target_selector: { field: 'product_kind', op: 'in', value: ['standard'] },
});
const active = rule('active');

function event(type: string, data: Record<string, unknown>, id = newId()): EventEnvelope {
  return {
    id,
    type,
    schema_version: 1,
    occurred_at: '2026-12-20T10:00:00.000Z',
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'order', id: newId() },
    data,
  } as unknown as EventEnvelope;
}

const handle = (envelope: EventEnvelope) =>
  merchandisingConsumer.handle(envelope, { scope } as never);

const stored = (orderId: string) =>
  runInScope(scope, async () => {
    const [row] = await db
      .select()
      .from(schema.copurchaseOrder)
      .where(sql`order_id = ${orderId}`);
    return row;
  });

const line = (id: string, product: string, extra: Record<string, unknown> = {}) => ({
  id: encodePublicId('orl', id),
  product_id: encodePublicId('prd', product),
  product_type_kind: 'normal',
  quantity: 1,
  quantity_cancelled: 0,
  quantity_returned: 0,
  quantity_refunded: 0,
  is_gift: false,
  is_gift_card: false,
  bundle_parent_line_id: null,
  ...extra,
});

function snapshot(
  orderId: string,
  version: number,
  lines: unknown[],
  extra: Record<string, unknown> = {},
) {
  return {
    id: encodePublicId('ord', orderId),
    status: 'unfulfilled',
    version,
    is_test: false,
    channel: { id: encodePublicId('chn', newId()) },
    customer: null,
    customer_email: 'Ana@Example.com ',
    placed_at: '2026-12-20T09:00:00.000Z',
    lines,
    ...extra,
  };
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'merchandising-worker-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: envId,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await runInScope(scope, () => db.insert(schema.relationRule).values([active, rule('paused')]));
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('relation rule runs from product changes (F11.4)', () => {
  it('reads the product of product and variant events', () => {
    const product = newId();
    expect(merchandisingProductOf(productEvent('product.updated', product))).toBe(product);
    expect(
      merchandisingProductOf(
        productEvent('variant.price_changed', newId(), {
          product_id: encodePublicId('prd', product),
        }),
      ),
    ).toBe(product);
  });

  it('queues one run per active rule and merges later products into it', async () => {
    const first = newId();
    const second = newId();
    await merchandisingConsumer.handle(productEvent('product.created', first), {
      scope,
    } as never);
    await merchandisingConsumer.handle(productEvent('product.updated', second), {
      scope,
    } as never);
    await merchandisingConsumer.handle(productEvent('product.updated', first), {
      scope,
    } as never);
    const runs = await queued();
    expect(runs.map((run) => run.rule_id)).toEqual([active.id]);
    expect([...(runs[0]?.product_ids ?? [])].sort()).toEqual([first, second].sort());
  });

  it('runs the rules that read collections for the products that joined or left one', async () => {
    const clear = () => runInScope(scope, () => db.execute(sql`delete from relation_rule_run`));
    await clear();
    const joined = newId();
    const change = (added: string[], count = added.length) =>
      productEvent('collection.products_changed', newId(), {
        added: added.map((id) => encodePublicId('prd', id)),
        removed: [],
        added_count: count,
        removed_count: 0,
      });
    await handle(change([joined]));
    expect(await queued()).toEqual([]);

    const looks = {
      ...rule('active'),
      match_conditions: [{ kind: 'same_collection' }],
    };
    await runInScope(scope, () => db.insert(schema.relationRule).values(looks));
    await handle(change([joined]));
    expect(await queued()).toEqual([{ rule_id: looks.id, product_ids: [joined] }]);
    // More members than one run takes: the whole rule runs.
    await clear();
    await handle(change([joined], 900));
    expect(await queued()).toEqual([{ rule_id: looks.id, product_ids: [] }]);
    await runInScope(scope, () =>
      db.execute(sql`delete from relation_rule where id = ${looks.id}`),
    );
    await clear();
  });

  it('runs every active rule once when the category tree or a value slug changes', async () => {
    const renamed = { ...productEvent('attribute.value.updated', newId()), changes: { name: [] } };
    await handle(renamed);
    expect(await queued()).toEqual([]);
    await handle({ ...renamed, changes: { slug: ['navy', 'dark-blue'] } });
    await handle(productEvent('category.moved', newId()));
    // The full run covers a product changed meanwhile.
    await handle(productEvent('product.updated', newId()));
    expect(await queued()).toEqual([{ rule_id: active.id, product_ids: [] }]);
  });
});

describe('co-purchase basket consumer (F11.6)', () => {
  it('stores the order lines of a snapshot with excluded lines marked and a hashed customer', async () => {
    const orderId = newId();
    const [a, b, gift, child] = [newId(), newId(), newId(), newId()];
    await handle(
      event(
        'order.created',
        snapshot(orderId, 1, [
          line(a, newId()),
          line(b, newId(), { quantity: 2, quantity_cancelled: 1 }),
          line(gift, newId(), { is_gift: true }),
          line(child, newId(), { bundle_parent_line_id: encodePublicId('orl', a) }),
        ]),
      ),
    );
    const row = await stored(orderId);
    expect(row?.is_void).toBe(false);
    expect(row?.customer_key).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.customer_key).not.toContain('ana');
    expect(row?.lines.map((entry) => [entry.line_id, entry.excluded, entry.cancelled])).toEqual([
      [a, false, 0],
      [b, false, 1],
      [gift, true, 0],
      [child, true, 0],
    ]);
  });

  it('keeps the newest snapshot and voids cancelled orders', async () => {
    const orderId = newId();
    await handle(event('order.created', snapshot(orderId, 2, [line(newId(), newId())])));
    // An older snapshot delivered late changes nothing.
    await handle(event('order.updated', snapshot(orderId, 1, [])));
    expect((await stored(orderId))?.lines).toHaveLength(1);
    await handle(event('order.cancelled', snapshot(orderId, 3, [], { status: 'cancelled' })));
    expect((await stored(orderId))?.is_void).toBe(true);
  });

  it('skips drafts and test orders', async () => {
    const draft = newId();
    const test = newId();
    await handle(event('order.created', snapshot(draft, 1, [], { status: 'draft' })));
    await handle(event('order.created', snapshot(test, 1, [], { is_test: true })));
    expect(await stored(draft)).toBeUndefined();
    expect(await stored(test)).toBeUndefined();
  });

  it('records returns and refunds once per event, before or after the snapshot', async () => {
    const orderId = newId();
    const lineId = newId();
    const refund = event('order.refunded', {
      order: { id: encodePublicId('ord', orderId), number: '1' },
      lines: [
        { order_line_id: encodePublicId('orl', lineId), quantity: 1, is_cancellation: false },
        { order_line_id: encodePublicId('orl', newId()), quantity: 1, is_cancellation: true },
      ],
    });
    await handle(refund);
    await handle(refund);
    await handle(event('order.created', snapshot(orderId, 1, [line(lineId, newId())])));
    await handle(
      event('order.return.completed', {
        return: {
          order_id: encodePublicId('ord', orderId),
          lines: [{ order_line_id: encodePublicId('orl', lineId), quantity_received: 1 }],
        },
        order: { id: encodePublicId('ord', orderId), number: '1' },
      }),
    );
    const row = await stored(orderId);
    expect(row?.lines).toHaveLength(1);
    // jsonb keeps keys in its own order: compare by kind.
    const corrections = Object.values(row?.corrections ?? {}).sort((x, y) =>
      x.kind.localeCompare(y.kind),
    );
    expect(corrections).toEqual([
      { kind: 'refunded', lines: { [lineId]: 1 } },
      { kind: 'returned', lines: { [lineId]: 1 } },
    ]);
    expect(row?.corrections[refund.id]).toEqual({ kind: 'refunded', lines: { [lineId]: 1 } });
  });
});
