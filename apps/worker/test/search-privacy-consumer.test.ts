import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { searchPrivacyConsumer } from '../src/consumers/search.js';

/** BR-F22-049 (AC-F22-44): the searches of an erased customer lose the person, the rows stay. */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const customerId = newId();
const otherId = newId();
let database: TestDatabase;

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);
const deleted = (data: Record<string, unknown>) =>
  searchPrivacyConsumer.handle(
    {
      id: newId(),
      type: 'customer.deleted',
      subject: { type: 'customer', id: encodePublicId('cus', customerId) },
      data: { id: encodePublicId('cus', customerId), email: 'Ana@example.com', ...data },
    } as unknown as EventEnvelope,
    { scope } as unknown as Parameters<typeof searchPrivacyConsumer.handle>[1],
  );
const people = async () =>
  (
    await inEnv(() =>
      db.execute<{ q: string; who: string | null; visitor: string | null; ip: string | null }>(sql`
        select query_normalized as q, customer_id::text as who, visitor_id as visitor,
          ip_truncated::text as ip
        from search_query_log order by query_normalized`),
    )
  ).rows;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'search-privacy-org',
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
  await inEnv(async () => {
    const channelId = newId();
    await db.insert(schema.environmentLocale).values({ locale: 'en', sort_order: 0 });
    await db.insert(schema.channel).values({
      id: channelId,
      environment_id: envId,
      name: 'BA',
      slug: 'ba',
      code: 'BA',
      currency_code: 'BAM',
      default_country: 'BA',
      default_locale: 'en',
    });
    const row = (query: string, visitor: string | null, customer: string | null) => ({
      id: newId(),
      created_at: new Date(),
      local_date: new Date().toISOString().slice(0, 10),
      channel_id: channelId,
      locale: 'en',
      source: 'search' as const,
      query_raw: query,
      query_normalized: query,
      sort: 'relevance',
      per_page: 24,
      result_count: 1,
      is_zero_result: false,
      engine: 'built_in',
      latency_ms: 1,
      visitor_id: visitor,
      session_id: visitor,
      customer_id: customer,
      ip_truncated: '10.1.2.0/24',
    });
    await db
      .insert(schema.searchQueryLog)
      .values([
        row('a signed in', 'vis-1', customerId),
        row('b before sign-in', 'vis-1', null),
        row('c other visitor', 'vis-2', null),
        row('d other customer', 'vis-1', otherId),
      ]);
  });
}, 240_000);

afterAll(async () => {
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

it('clears the person of an erased customer, signed in or not, and keeps the rows', async () => {
  const before = await people();
  await deleted({ erasure_scheduled_for: '2026-12-30T10:00:00.000Z' });
  expect(await people()).toEqual(before);
  await deleted({ erased: true });
  const none = { who: null, visitor: null, ip: null };
  const after = [
    { q: 'a signed in', ...none },
    { q: 'b before sign-in', ...none },
    { q: 'c other visitor', who: null, visitor: 'vis-2', ip: '10.1.2.0/24' },
    { q: 'd other customer', who: otherId, visitor: 'vis-1', ip: '10.1.2.0/24' },
  ];
  expect(await people()).toEqual(after);
  // Delivered twice: nothing left to do.
  await deleted({ erased: true });
  expect(await people()).toEqual(after);
});
