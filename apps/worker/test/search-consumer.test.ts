import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchIndexingConsumer, searchTasksOf } from '../src/consumers/search.js';

/**
 * F22.4 §8.11: domain events become search index tasks (only ids, the processor re-reads the
 * data); pending tasks for the same entity, channel and operation coalesce.
 */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const productId = newId();
const variantId = newId();
const channelId = newId();
let database: TestDatabase;

function envelope(
  type: string,
  subjectType: string,
  subjectId: string,
  data: unknown,
  changes: Record<string, unknown> | null = null,
) {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: subjectType, id: subjectId },
    sequence: 1,
    subject_sequence: 1,
    channel_id: null,
    data,
    changes,
    correlation_id: null,
    causation_id: null,
    is_test: false,
  } satisfies EventEnvelope;
}

const pick = (event: EventEnvelope) =>
  searchTasksOf(event).map((task) => [
    task.entity_type,
    task.entity_id,
    task.channel_id,
    task.operation,
    task.priority,
  ]);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'search-worker-org',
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

describe('F22.4 event → task mapping (§8.11)', () => {
  it('maps product, variant, price and stock events', () => {
    expect(pick(envelope('product.updated', 'product', productId, {}))).toEqual([
      ['product', productId, null, 'upsert', 5],
    ]);
    expect(pick(envelope('product.deleted', 'product', productId, {}))).toEqual([
      ['product', productId, null, 'delete', 1],
    ]);
    expect(
      pick(
        envelope('product.published', 'product', productId, {
          channel_id: encodePublicId('chn', channelId),
          cause: 'schedule',
        }),
      ),
    ).toEqual([['product', productId, channelId, 'upsert', 1]]);
    expect(pick(envelope('variant.updated', 'product_variant', variantId, {}))).toEqual([
      ['variant', variantId, null, 'upsert', 5],
    ]);
    expect(
      pick(
        envelope('variant.price_changed', 'product_variant', variantId, {
          variant_id: encodePublicId('var', variantId),
          channel_id: encodePublicId('chn', channelId),
        }),
      ),
    ).toEqual([['variant', variantId, channelId, 'partial_price', 1]]);
    expect(
      pick(
        envelope('stock.updated', 'stock', newId(), {
          variant_id: encodePublicId('var', variantId),
        }),
      ),
    ).toEqual([['variant', variantId, null, 'partial_stock', 1]]);
    expect(
      pick(
        envelope('product.discounted_prices_recalculated', 'channel', channelId, {
          variant_ids: [encodePublicId('var', variantId)],
          channel_id: encodePublicId('chn', channelId),
        }),
      ),
    ).toEqual([['variant', variantId, channelId, 'partial_price', 1]]);
    expect(
      pick(
        envelope('product.rating_summary_updated', 'product', productId, {
          product_id: encodePublicId('prd', productId),
        }),
      ),
    ).toEqual([['product', productId, null, 'partial_rating', 5]]);
  });

  it('fans taxonomy changes out and skips what documents do not carry', () => {
    const categoryId = newId();
    expect(
      pick(envelope('category.updated', 'category', categoryId, {}, { name: ['A', 'B'] })),
    ).toEqual([['category', categoryId, null, 'fan_out', 6]]);
    expect(
      pick(envelope('category.updated', 'category', categoryId, {}, { sort_order: [1, 2] })),
    ).toEqual([]);
    expect(pick(envelope('category.pins_changed', 'category', categoryId, {}))).toEqual([]);
    const brandId = newId();
    expect(pick(envelope('brand.updated', 'brand', brandId, {}))).toEqual([
      ['brand', brandId, null, 'fan_out', 6],
    ]);
    const attributeId = newId();
    expect(
      pick(
        envelope('attribute.value.updated', 'attribute_value', newId(), {
          attribute: { id: encodePublicId('atr', attributeId), slug: 'color' },
        }),
      ),
    ).toEqual([['attribute', attributeId, null, 'fan_out', 6]]);
    const collectionId = newId();
    expect(
      pick(
        envelope('collection.products_changed', 'collection', collectionId, {
          added: [encodePublicId('prd', productId)],
          removed: [],
          truncated: true,
        }),
      ),
    ).toEqual([
      ['product', productId, null, 'upsert', 5],
      ['collection', collectionId, null, 'fan_out', 6],
    ]);
    expect(pick(envelope('channel.locale_added', 'channel', channelId, {}))).toEqual([
      ['channel', channelId, null, 'upsert', 1],
    ]);
    expect(pick(envelope('order.created', 'order', newId(), {}))).toEqual([]);
  });

  it('subscribes to every mapped event type', () => {
    for (const type of searchIndexingConsumer.types) {
      expect(type).toMatch(
        /^(product|variant|stock|category|collection|brand|tag|attribute|channel)\./,
      );
    }
    expect(searchIndexingConsumer.types).toContain('variant.price_changed');
  });
});

describe('F22.4 search indexing consumer', () => {
  it('queues tasks and coalesces repeats', async () => {
    const handle = (event: EventEnvelope) =>
      searchIndexingConsumer.handle(event, { attempt: 1, scope });
    await handle(envelope('product.updated', 'product', productId, {}));
    await handle(envelope('product.updated', 'product', productId, {}));
    await handle(
      envelope('product.published', 'product', productId, {
        channel_id: encodePublicId('chn', channelId),
      }),
    );
    const rows = await runInScope(scope, () =>
      db.execute<{
        entity_id: string;
        channel_id: string | null;
        operation: string;
        priority: number;
      }>(
        sql`select entity_id, channel_id, operation, priority from search_index_task order by priority`,
      ),
    );
    expect(rows.rows).toEqual([
      { entity_id: productId, channel_id: channelId, operation: 'upsert', priority: 1 },
      { entity_id: productId, channel_id: null, operation: 'upsert', priority: 5 },
    ]);
  });
});
