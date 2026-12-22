import 'reflect-metadata';
import type { EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { journeyConsumer } from '../src/consumers/journeys.js';

/** F19.14 §8.6: events an automation may act on are stored once, when one was ever published. */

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

const handle = () => journeyConsumer.handle(order, { attempt: 1, scope });
const signals = () =>
  inEnv(
    async () =>
      (await db.execute<{ event_type: string }>(sql`select event_type from journey_signal`)).rows,
  );

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'journey-worker-org',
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

describe('automation signals', () => {
  it('keeps nothing until an automation was published', async () => {
    await handle();
    expect(await signals()).toEqual([]);
  });

  it('stores an event once', async () => {
    await inEnv(() =>
      db.insert(schema.journey).values({ name: 'Carts', status: 'active', trigger_type: 'event' }),
    );
    await handle();
    await handle();
    expect(await signals()).toEqual([{ event_type: 'order.created' }]);
  });
});
