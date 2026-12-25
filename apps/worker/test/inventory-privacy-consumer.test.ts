import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { inventoryPrivacyConsumer } from '../src/consumers/inventory.js';

/** F10.12 GDPR: the back-in-stock requests of an erased customer are deleted. */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const customerId = newId();
let database: TestDatabase;

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);
const deleted = (data: Record<string, unknown>) =>
  inventoryPrivacyConsumer.handle(
    {
      id: newId(),
      type: 'customer.deleted',
      subject: { type: 'customer', id: encodePublicId('cus', customerId) },
      data: { id: encodePublicId('cus', customerId), email: 'Ana@example.com', ...data },
    } as unknown as EventEnvelope,
    { scope } as unknown as Parameters<typeof inventoryPrivacyConsumer.handle>[1],
  );
const emails = async () =>
  (
    await inEnv(() =>
      db.execute<{ email: string }>(
        sql`select email from stock_notification_request order by email`,
      ),
    )
  ).rows.map((row) => row.email);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'inventory-privacy-org',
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
    const [channelId, typeId, productId, variantId] = [newId(), newId(), newId(), newId()];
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
    await db
      .insert(schema.productType)
      .values({ id: typeId, environment_id: envId, name: 'Weights', slug: 'weights' });
    await db.insert(schema.product).values({
      id: productId,
      environment_id: envId,
      product_type_id: typeId,
      name: 'Kettlebell',
      slug: 'kettlebell',
    });
    await db
      .insert(schema.productVariant)
      .values({ id: variantId, environment_id: envId, product_id: productId });
    await db
      .insert(schema.customer)
      .values({ id: customerId, environment_id: envId, email: 'ana@example.com' });
    const request = {
      variant_id: variantId,
      product_id: productId,
      channel_id: channelId,
      locale: 'en',
      source: 'storefront' as const,
      expires_at: new Date(Date.now() + 86_400_000),
      cancel_token_hash: 'x',
    };
    await db.insert(schema.stockNotificationRequest).values([
      { ...request, customer_id: customerId, email: 'work@example.com' },
      { ...request, email: 'ana@example.com' },
      { ...request, email: 'someone@example.com' },
    ]);
  });
}, 240_000);

afterAll(async () => {
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

it('deletes the requests of an erased customer, by customer and by email', async () => {
  await deleted({ erasure_scheduled_for: '2026-12-30T10:00:00.000Z' });
  expect(await emails()).toHaveLength(3);
  await deleted({ erased: true });
  expect(await emails()).toEqual(['someone@example.com']);
  // Delivered twice: nothing left to do.
  await deleted({ erased: true });
  expect(await emails()).toEqual(['someone@example.com']);
});
