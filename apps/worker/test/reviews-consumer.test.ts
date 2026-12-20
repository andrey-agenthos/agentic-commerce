import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reviewRequestConsumer } from '../src/consumers/reviews.js';

/** F14.14 §8.15: fulfillment events schedule review requests. */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const orderId = newId();
const fulfillmentId = newId();
let database: TestDatabase;

function fulfillmentEvent(type: string, at: string): EventEnvelope {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: at,
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'order', id: orderId },
    data: {
      fulfillment: {
        id: encodePublicId('ful', fulfillmentId),
        fulfilled_at: '2026-12-01T09:00:00.000Z',
        delivered_at: type === 'order.fulfillment.delivered' ? at : null,
      },
      order: { id: encodePublicId('ord', orderId), number: '1', status: 'fulfilled' },
    },
  } as unknown as EventEnvelope;
}

const rows = () =>
  runInScope(
    scope,
    async () =>
      (
        await db.execute<{ basis: string; base_at: Date }>(
          sql`select basis, base_at from review_request where fulfillment_id = ${fulfillmentId}::uuid`,
        )
      ).rows,
  );

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'review-worker-org',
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
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('review request scheduling (F14.14)', () => {
  it('schedules the fallback on fulfilment and moves it to the delivery', async () => {
    await reviewRequestConsumer.handle(
      fulfillmentEvent('order.fulfillment.fulfilled', '2026-12-01T09:00:00.000Z'),
      { scope } as never,
    );
    expect((await rows()).map((row) => row.basis)).toEqual(['fulfilled']);
    await reviewRequestConsumer.handle(
      fulfillmentEvent('order.fulfillment.delivered', '2026-12-03T15:00:00.000Z'),
      { scope } as never,
    );
    const [row] = await rows();
    expect(row?.basis).toBe('delivered');
    expect(new Date(row?.base_at ?? 0).toISOString()).toBe('2026-12-03T15:00:00.000Z');
    // A late fulfilled event does not move it back.
    await reviewRequestConsumer.handle(
      fulfillmentEvent('order.fulfillment.fulfilled', '2026-12-04T09:00:00.000Z'),
      { scope } as never,
    );
    expect((await rows()).map((entry) => entry.basis)).toEqual(['delivered']);
  });
});
