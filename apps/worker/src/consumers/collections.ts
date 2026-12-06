import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F08 `collection_membership` consumer (F08.10, §8.8.2): a change of a product queues it for the
 * smart collections whose rules read the changed field (`collection.rule_fields`); the
 * materializer replays the queue as incremental runs. A change of a category tree queues a full
 * run of the collections with category rules. Idempotent: the newest `occurred_at` wins.
 */

const WATCHED = [
  'product.created',
  'product.updated',
  'product.deleted',
  'product.restored',
  'product.purged',
  'product.type_changed',
  'product.channel_listing.updated',
  'variant.channel_listing.updated',
  'variant.price_changed',
  'category.moved',
  'category.deleted',
];

const PRICE_FIELDS = ['price', 'on_sale', 'discount_percent', 'in_stock', 'published_in_channel'];

/** Product `changes` keys → the rule fields they can affect. */
const FIELDS_OF_CHANGE: Record<string, string[]> = {
  product_type_id: ['product_type', 'attribute'],
  kind: ['product_kind'],
  primary_category_id: ['category', 'primary_category'],
  additional_category_ids: ['category'],
  brand_id: ['brand'],
  brand: ['brand'],
  tag_ids: ['tag'],
  manual_collection_ids: ['collection'],
  name: ['name'],
  sku: ['sku'],
  metadata: ['metadata'],
  rating_average: ['rating'],
  rating_count: ['rating', 'review_count'],
  review_count: ['review_count'],
  variant_count: ['variant_count'],
  attributes: ['attribute'],
};

/** `null`: every smart collection; `[]`: none; otherwise the fields that matter. */
export function affectedFields(envelope: EventEnvelope): string[] | null {
  switch (envelope.type) {
    case 'product.updated': {
      const changes = envelope.changes;
      if (!changes) return null;
      const keys = Object.keys(changes);
      if (keys.includes('status') || keys.includes('deleted_at')) return null;
      const fields = new Set<string>();
      for (const key of keys) for (const field of FIELDS_OF_CHANGE[key] ?? []) fields.add(field);
      return [...fields];
    }
    case 'product.channel_listing.updated':
    case 'variant.channel_listing.updated':
    case 'variant.price_changed':
      return PRICE_FIELDS;
    default:
      return null;
  }
}

function productOf(envelope: EventEnvelope): string | undefined {
  if (envelope.type.startsWith('variant.')) {
    const data = envelope.data as { product_id?: unknown } | null;
    return typeof data?.product_id === 'string'
      ? decodePublicId('prd', data.product_id)
      : undefined;
  }
  return envelope.subject.id;
}

export const collectionMembershipConsumer: ConsumerDefinition = {
  key: 'collection_membership',
  types: WATCHED,
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, async () => {
      if (envelope.type.startsWith('category.')) {
        await db.execute(sql`update collection set materialization_status = 'pending',
            materialization_attempts = 0, materialization_retry_at = null
          where environment_id = ${scope.environmentId} and kind = 'smart'
            and materialization_status in ('idle', 'failed')
            and rule_fields && array['category', 'primary_category']::text[]`);
        return;
      }
      const productId = productOf(envelope);
      const fields = affectedFields(envelope);
      if (productId === undefined || (fields !== null && fields.length === 0)) return;
      await db.execute(sql`
        insert into collection_dirty_product (environment_id, collection_id, product_id, occurred_at)
        select c.environment_id, c.id, ${productId}::uuid, ${envelope.occurred_at}::timestamptz
        from collection c
        where c.environment_id = ${scope.environmentId} and c.kind = 'smart'
          ${
            fields === null
              ? sql``
              : sql`and c.rule_fields && ${sql`array[${sql.join(
                  fields.map((f) => sql`${f}`),
                  sql`, `,
                )}]::text[]`}`
          }
        on conflict (collection_id, product_id)
        do update set occurred_at = greatest(collection_dirty_product.occurred_at, excluded.occurred_at)`);
    });
  },
};
