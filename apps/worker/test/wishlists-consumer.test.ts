import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions } from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropPercent, wishlistPriceDropConsumer } from '../src/consumers/wishlists.js';

/** F14.11 §8.11 price-drop detection (AC-F14-16). */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const channelId = newId();
const productId = newId();
const variantId = newId();
let database: TestDatabase;

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);

function priceChanged(price: string): EventEnvelope {
  return {
    id: newId(),
    type: 'variant.price_changed',
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'product_variant', id: variantId },
    sequence: 1,
    subject_sequence: 1,
    channel_id: null,
    data: {
      variant_id: encodePublicId('var', variantId),
      product_id: encodePublicId('prd', productId),
      channel_id: encodePublicId('chn', channelId),
      currency: 'PLN',
      new_price: price,
      new_effective_price: price,
    },
    changes: null,
    correlation_id: null,
    causation_id: null,
    is_test: false,
  } as unknown as EventEnvelope;
}

const alerts = async () =>
  (
    await inEnv(() =>
      db.execute<{ data: Record<string, unknown> }>(
        sql`select data from domain_event where type = 'wishlist.item_price_dropped' order by sequence`,
      ),
    )
  ).rows;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'wishlist-worker-org',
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
    await db.insert(schema.environmentLocale).values({ locale: 'en', sort_order: 0 });
    await db.insert(schema.channel).values({
      id: channelId,
      environment_id: envId,
      name: 'PL',
      slug: 'pl',
      code: 'PL',
      currency_code: 'PLN',
      default_country: 'PL',
      default_locale: 'en',
    });
    const typeId = newId();
    await db
      .insert(schema.productType)
      .values({ id: typeId, environment_id: envId, name: 'Ties', slug: 'ties' });
    await db.insert(schema.product).values({
      id: productId,
      environment_id: envId,
      product_type_id: typeId,
      name: 'Silk tie',
      slug: 'silk-tie',
    });
    await db
      .insert(schema.productVariant)
      .values({ id: variantId, environment_id: envId, product_id: productId });
    const customerId = newId();
    await db
      .insert(schema.customer)
      .values({ id: customerId, environment_id: envId, email: 'ana@example.com' });
    const wishlistId = newId();
    await db.insert(schema.wishlist).values({
      id: wishlistId,
      environment_id: envId,
      customer_id: customerId,
      channel_id: channelId,
      is_default: true,
    });
    await db.insert(schema.wishlistItem).values({
      environment_id: envId,
      wishlist_id: wishlistId,
      product_id: productId,
      variant_id: variantId,
      added_price_amount: '200.0000',
      added_price_currency: 'PLN',
    });
  });
}, 240_000);

afterAll(async () => {
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('wishlist price drops (AC-F14-16)', () => {
  it('computes the drop in percent with one decimal', () => {
    expect(dropPercent('200.00', '189.00')).toBe('5.5');
    expect(dropPercent('200.00', '201.00')).toBeNull();
  });

  it('alerts once at 5.5 % and stays quiet within the cooldown', async () => {
    await wishlistPriceDropConsumer.handle(priceChanged('189.0000'), { attempt: 1, scope });
    const first = await alerts();
    expect(first).toHaveLength(1);
    expect(first[0]?.data).toMatchObject({
      drop_percent: '5.5',
      reference_price: '200.00',
      new_price: '189.00',
      currency: 'PLN',
    });
    await wishlistPriceDropConsumer.handle(priceChanged('188.0000'), { attempt: 1, scope });
    expect(await alerts()).toHaveLength(1);
  });
});
