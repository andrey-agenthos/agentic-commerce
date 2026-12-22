import 'reflect-metadata';
import type { EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attributionConsumer } from '../src/consumers/attribution.js';

/** F19.20 §8.17: order events are stored once, when an automation or one-time email ever sent. */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);

const order: EventEnvelope = {
  id: newId(),
  type: 'order.created',
  schema_version: 1,
  occurred_at: new Date().toISOString(),
  organization_id: orgId,
  environment_id: envId,
  actor: { type: 'system', id: null },
  subject: { type: 'order', id: newId() },
  sequence: 1,
  subject_sequence: 1,
  channel_id: null,
  data: { customer_email: 'ana@example.com' },
  changes: null,
  correlation_id: null,
  causation_id: null,
  is_test: false,
};

const handle = () => attributionConsumer.handle(order, { attempt: 1, scope });
const signals = () =>
  inEnv(
    async () =>
      (
        await db.execute<{ event_type: string; order_id: string }>(
          sql`select event_type, order_id::text as order_id from attribution_signal`,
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
      slug: 'attribution-worker-org',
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

describe('attribution signals', () => {
  it('keeps nothing until an automation or one-time email sent something', async () => {
    await handle();
    expect(await signals()).toEqual([]);
  });

  it('stores an order event once', async () => {
    await inEnv(() =>
      db.insert(schema.message).values({
        environment_id: envId,
        channel: 'email',
        message_class: 'marketing',
        source_type: 'broadcast',
        idempotency_key: 'one',
      }),
    );
    await handle();
    await handle();
    expect(await signals()).toEqual([{ event_type: 'order.created', order_id: order.subject.id }]);
  });
});
