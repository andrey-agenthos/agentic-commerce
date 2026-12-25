import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, newId, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F22 §8.11 (slice F22.4): domain events become tasks of the storefront search index
 * (`search_index_task`). Only ids are taken from the event: the API's task processor re-reads the
 * current state, so the order of events does not matter. Pending tasks for the same entity,
 * channel and operation coalesce.
 */

type Task = {
  entity_type:
    'product' | 'variant' | 'category' | 'collection' | 'brand' | 'tag' | 'attribute' | 'channel';
  entity_id: string;
  channel_id: string | null;
  operation: 'upsert' | 'delete' | 'partial_price' | 'partial_stock' | 'partial_rating' | 'fan_out';
  priority: number;
  not_before?: Date;
};

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const ref = (prefix: string, value: unknown) =>
  typeof value === 'string' ? decodePublicId(prefix, value) : undefined;

const channelOf = (data: Record<string, unknown>) => ref('chn', data['channel_id']) ?? null;

/** Category changes that do not touch what documents carry (pins, order) do not fan out. */
const CATEGORY_FIELDS = new Set([
  'name',
  'slug',
  'path',
  'parent',
  'parent_id',
  'translations',
  'facet_config',
  'is_visible',
]);

function categoryRelevant(envelope: EventEnvelope): boolean {
  const fields = Object.keys(envelope.changes ?? {});
  return fields.length === 0 || fields.some((field) => CATEGORY_FIELDS.has(field));
}

/** §8.11 event → task mapping. */
export function searchTasksOf(envelope: EventEnvelope): Task[] {
  const subject = envelope.subject.id;
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const type = envelope.type;
  if (type === 'product.created' || type === 'product.updated' || type === 'product.restored') {
    return subject
      ? [
          {
            entity_type: 'product',
            entity_id: subject,
            channel_id: null,
            operation: 'upsert',
            priority: 5,
          },
        ]
      : [];
  }
  if (type === 'product.deleted' || type === 'product.archived' || type === 'product.purged') {
    return subject
      ? [
          {
            entity_type: 'product',
            entity_id: subject,
            channel_id: null,
            operation: 'delete',
            priority: 1,
          },
        ]
      : [];
  }
  if (
    type === 'product.published' ||
    type === 'product.unpublished' ||
    type === 'product.channel_listing.updated'
  ) {
    return subject
      ? [
          {
            entity_type: 'product',
            entity_id: subject,
            channel_id: channelOf(data),
            operation: 'upsert',
            priority: 1,
          },
        ]
      : [];
  }
  if (type === 'product.type_changed' || type === 'product.media.updated') {
    return subject
      ? [
          {
            entity_type: 'product',
            entity_id: subject,
            channel_id: null,
            operation: 'upsert',
            priority: 5,
          },
        ]
      : [];
  }
  if (type === 'variant.created' || type === 'variant.updated' || type === 'variant.deleted') {
    return subject
      ? [
          {
            entity_type: 'variant',
            entity_id: subject,
            channel_id: null,
            operation: 'upsert',
            priority: 5,
          },
        ]
      : [];
  }
  if (type === 'variant.channel_listing.updated' || type === 'variant.price_changed') {
    const variant = ref('var', data['variant_id']) ?? subject;
    return variant
      ? [
          {
            entity_type: 'variant',
            entity_id: variant,
            channel_id: channelOf(data),
            operation: 'partial_price',
            priority: 1,
          },
        ]
      : [];
  }
  if (type === 'product.discounted_prices_recalculated') {
    const ids = Array.isArray(data['variant_ids']) ? data['variant_ids'] : [];
    return ids.flatMap((id): Task[] => {
      const variant = ref('var', id);
      return variant
        ? [
            {
              entity_type: 'variant',
              entity_id: variant,
              channel_id: channelOf(data),
              operation: 'partial_price',
              priority: 1,
            },
          ]
        : [];
    });
  }
  if (
    type === 'stock.updated' ||
    type === 'variant.out_of_stock' ||
    type === 'variant.back_in_stock'
  ) {
    const variant =
      ref('var', data['variant_id']) ?? (type === 'stock.updated' ? undefined : subject);
    return variant
      ? [
          {
            entity_type: 'variant',
            entity_id: variant,
            channel_id: channelOf(data),
            operation: 'partial_stock',
            priority: 1,
          },
        ]
      : [];
  }
  if (type === 'product.rating_summary_updated') {
    const product = ref('prd', data['product_id']) ?? subject;
    return product
      ? [
          {
            entity_type: 'product',
            entity_id: product,
            channel_id: null,
            operation: 'partial_rating',
            priority: 5,
          },
        ]
      : [];
  }
  if (type.startsWith('category.') && type !== 'category.pins_changed') {
    if (!subject || !categoryRelevant(envelope)) return [];
    return [
      {
        entity_type: 'category',
        entity_id: subject,
        channel_id: null,
        operation: 'fan_out',
        priority: 6,
      },
    ];
  }
  if (type === 'collection.products_changed') {
    // The members are listed (up to 1 000 per side); more than that fans out over the collection.
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
    const ids = [...list(data['added']), ...list(data['removed'])];
    const tasks: Task[] = ids.flatMap((id): Task[] => {
      const product = ref('prd', id);
      return product
        ? [
            {
              entity_type: 'product',
              entity_id: product,
              channel_id: null,
              operation: 'upsert',
              priority: 5,
            },
          ]
        : [];
    });
    if (data['truncated'] === true && subject) {
      tasks.push({
        entity_type: 'collection',
        entity_id: subject,
        channel_id: null,
        operation: 'fan_out',
        priority: 6,
      });
    }
    return tasks;
  }
  if (type.startsWith('collection.') && type !== 'collection.materialization_failed') {
    return subject
      ? [
          {
            entity_type: 'collection',
            entity_id: subject,
            channel_id: null,
            operation: 'fan_out',
            priority: 6,
          },
        ]
      : [];
  }
  if (type.startsWith('brand.')) {
    return subject
      ? [
          {
            entity_type: 'brand',
            entity_id: subject,
            channel_id: null,
            operation: 'fan_out',
            priority: 6,
          },
        ]
      : [];
  }
  if (type.startsWith('tag.')) {
    return subject
      ? [
          {
            entity_type: 'tag',
            entity_id: subject,
            channel_id: null,
            operation: 'fan_out',
            priority: 6,
          },
        ]
      : [];
  }
  if (type === 'attribute.updated' || type === 'attribute.deleted') {
    return subject
      ? [
          {
            entity_type: 'attribute',
            entity_id: subject,
            channel_id: null,
            operation: 'fan_out',
            priority: 6,
          },
        ]
      : [];
  }
  if (type.startsWith('attribute.value')) {
    const attribute = (data['attribute'] ?? {}) as Record<string, unknown>;
    const id = ref('atr', attribute['id']);
    return id
      ? [
          {
            entity_type: 'attribute',
            entity_id: id,
            channel_id: null,
            operation: 'fan_out',
            priority: 6,
          },
        ]
      : [];
  }
  if (
    type === 'channel.created' ||
    type === 'channel.locale_added' ||
    type === 'channel.status_changed'
  ) {
    return subject
      ? [
          {
            entity_type: 'channel',
            entity_id: subject,
            channel_id: null,
            operation: 'upsert',
            priority: 1,
          },
        ]
      : [];
  }
  if (type === 'channel.locale_removed') {
    return subject
      ? [
          {
            entity_type: 'channel',
            entity_id: subject,
            channel_id: null,
            operation: 'delete',
            priority: 1,
          },
        ]
      : [];
  }
  return [];
}

export const SEARCH_TASK_EVENT_TYPES = [
  'product.created',
  'product.updated',
  'product.restored',
  'product.deleted',
  'product.archived',
  'product.purged',
  'product.published',
  'product.unpublished',
  'product.channel_listing.updated',
  'product.type_changed',
  'product.media.updated',
  'product.discounted_prices_recalculated',
  'product.rating_summary_updated',
  'variant.created',
  'variant.updated',
  'variant.deleted',
  'variant.channel_listing.updated',
  'variant.price_changed',
  'variant.out_of_stock',
  'variant.back_in_stock',
  'stock.updated',
  'category.created',
  'category.updated',
  'category.moved',
  'category.deleted',
  'collection.created',
  'collection.updated',
  'collection.deleted',
  'collection.published',
  'collection.unpublished',
  'collection.products_changed',
  'brand.updated',
  'brand.deleted',
  'brand.merged',
  'tag.updated',
  'tag.deleted',
  'tag.merged',
  'attribute.updated',
  'attribute.deleted',
  'attribute.value.updated',
  'attribute.value.deleted',
  'attribute.values_merged',
  'channel.created',
  'channel.status_changed',
  'channel.locale_added',
  'channel.locale_removed',
];

export const searchIndexingConsumer: ConsumerDefinition = {
  key: 'search_indexer',
  types: SEARCH_TASK_EVENT_TYPES,
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const tasks = searchTasksOf(envelope);
    if (tasks.length === 0) return;
    const unique = new Map(
      tasks.map((task) => [
        `${task.entity_type}:${task.entity_id}:${task.channel_id ?? ''}:${task.operation}`,
        task,
      ]),
    );
    await runInScope(scope, async () => {
      const values = [...unique.values()].map(
        (task) => sql`(${newId()}, ${scope.environmentId}::uuid, 'storefront_products',
          ${task.entity_type}, ${task.entity_id}::uuid, ${task.channel_id}::uuid, ${task.operation},
          now(), ${task.priority}, now(), ${envelope.id}::uuid)`,
      );
      await db.execute(sql`
        insert into search_index_task (id, environment_id, index_kind, entity_type, entity_id,
          channel_id, operation, not_before, priority, enqueued_at, source_event_id)
        values ${sql.join(values, sql`, `)}
        on conflict (environment_id, index_kind, entity_type, entity_id,
          coalesce(channel_id, ${sql.raw(`'${ZERO_UUID}'`)}::uuid), operation)
          where locked_until is null
        do update set
          not_before = least(search_index_task.not_before, excluded.not_before),
          priority = least(search_index_task.priority, excluded.priority),
          attempts = case when search_index_task.not_before = 'infinity'
            then 0 else search_index_task.attempts end`);
    });
  },
};

/**
 * BR-F22-049 (F22.10): when F14 has erased a customer, their searches lose the person: the rows
 * they made signed in, and the rows of the same visitors signed out. The rows stay, so the daily
 * aggregates do too. A deletion still in its grace period carries no `erased` and changes nothing.
 */
export const searchPrivacyConsumer: ConsumerDefinition = {
  key: 'search_privacy',
  types: ['customer.deleted'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const data = (envelope.data ?? {}) as { erased?: unknown };
    if (data.erased !== true) return;
    const raw = envelope.subject.id;
    const customerId = raw.startsWith('cus_') ? decodePublicId('cus', raw) : raw;
    await runInScope(scope, async () => {
      await db.execute(sql`
        with visitors as (
          select distinct visitor_id from search_query_log
          where customer_id = ${customerId}::uuid and visitor_id is not null)
        update search_query_log set
          customer_id = null, visitor_id = null, session_id = null, ip_truncated = null
        where customer_id = ${customerId}::uuid
          or (customer_id is null and session_id in (select visitor_id from visitors))`);
    });
  },
};
