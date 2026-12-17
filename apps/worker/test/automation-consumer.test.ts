import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { automationProfileConsumer } from '../src/consumers/automation.js';

/**
 * F19.1 §5.3: `customer.created` gives the customer its F19 profile, once. F19.12 §8.16: events a
 * notification listens to are stored once as pending `notification_trigger` rows.
 */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);

function created(customerId: string): EventEnvelope {
  return {
    id: newId(),
    type: 'customer.created',
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'customer', id: customerId },
    sequence: 1,
    subject_sequence: 1,
    channel_id: null,
    data: {
      id: encodePublicId('cus', customerId),
      locale: 'bs',
      created_at: '2026-12-01T08:00:00.000Z',
    },
    changes: null,
    correlation_id: null,
    causation_id: null,
    is_test: false,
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
      slug: 'automation-worker-org',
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

describe('automation profile consumer', () => {
  it('creates the profile of a new customer and is idempotent', async () => {
    const customerId = newId();
    await inEnv(() =>
      db
        .insert(schema.customer)
        .values({ id: customerId, environment_id: envId, email: 'ana@example.com' }),
    );
    const event = created(customerId);
    await automationProfileConsumer.handle(event, { attempt: 1, scope });
    await automationProfileConsumer.handle(event, { attempt: 2, scope });
    const rows = await inEnv(() =>
      db.execute<{ locale: string | null; first_seen_at: Date | string }>(
        sql`select locale, first_seen_at from customer_profile where customer_id = ${customerId}::uuid`,
      ),
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.locale).toBe('bs');
    expect(new Date(rows.rows[0]?.first_seen_at ?? 0).toISOString()).toBe(
      '2026-12-01T08:00:00.000Z',
    );
  });
});

describe('notification triggers', () => {
  it('stores a notification event once, with its raw sales channel', async () => {
    const channelId = newId();
    const event: EventEnvelope = {
      ...created(newId()),
      type: 'order.cancelled',
      subject: { type: 'order', id: encodePublicId('ord', newId()) },
      channel_id: encodePublicId('chn', channelId),
      data: { number: '1001' },
    };
    expect(automationProfileConsumer.types).toContain('order.cancelled');
    await automationProfileConsumer.handle(event, { attempt: 1, scope });
    await automationProfileConsumer.handle(event, { attempt: 2, scope });
    const rows = await inEnv(() =>
      db
        .select()
        .from(schema.notificationTrigger)
        .where(sql`event_id = ${event.id}`),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_type: 'order.cancelled',
      channel_id: channelId,
      status: 'pending',
      data: { number: '1001' },
    });
  });
});
