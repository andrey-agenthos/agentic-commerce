import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F13.4 §8.12.2 – §8.12.3: catalogue changes queue the work of materialization and the promotion
 * price cache in `discount_refresh_queue`; the `discounts.refresh` job (API) drains it.
 *
 * - product and variant changes: the product is matched again (`product`), which refreshes the
 *   prices of its variants;
 * - price and listing changes: the variant's prices (`variant`);
 * - collection membership: the products that came or went (`product`);
 * - category moves and deletions change trees: every live or upcoming promotion (`promotion`).
 */
const WATCHED = [
  'product.created',
  'product.updated',
  'product.deleted',
  'product.restored',
  'product.type_changed',
  'product.channel_listing.updated',
  'variant.created',
  'variant.updated',
  'variant.deleted',
  'variant.price_changed',
  'variant.channel_listing.updated',
  'catalog.pricing_dirty',
  'collection.products_changed',
  'category.moved',
  'category.deleted',
];

type Work = { kind: 'promotion' | 'product' | 'variant'; ids: string[] } | { kind: 'all' };

const decoded = (prefix: string, values: unknown): string[] =>
  (Array.isArray(values) ? values : [values])
    .filter((value): value is string => typeof value === 'string')
    .map((value) => decodePublicId(prefix, value))
    .filter((id): id is string => id !== undefined);

/** What an event asks for. */
export function discountWorkOf(envelope: EventEnvelope): Work | null {
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const subject = envelope.subject.id;
  switch (envelope.type) {
    case 'product.created':
    case 'product.updated':
    case 'product.deleted':
    case 'product.restored':
    case 'product.type_changed':
    case 'product.channel_listing.updated':
      return subject ? { kind: 'product', ids: [subject] } : null;
    case 'variant.created':
    case 'variant.updated':
    case 'variant.deleted':
      return { kind: 'product', ids: decoded('prd', data['product_id']) };
    case 'variant.price_changed':
    case 'variant.channel_listing.updated':
      return subject ? { kind: 'variant', ids: [subject] } : null;
    case 'catalog.pricing_dirty':
      return { kind: 'variant', ids: decoded('var', data['variant_id']) };
    case 'collection.products_changed':
      return {
        kind: 'product',
        ids: [...decoded('prd', data['added']), ...decoded('prd', data['removed'])],
      };
    case 'category.moved':
    case 'category.deleted':
      return { kind: 'all' };
    default:
      return null;
  }
}

export const discountCatalogConsumer: ConsumerDefinition = {
  key: 'discount_catalog',
  types: WATCHED,
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const work = discountWorkOf(envelope);
    if (!work) return;
    await runInScope(scope, async () => {
      if (work.kind === 'all') {
        await db.execute(sql`
          insert into discount_refresh_queue (kind, subject_id, requested_at)
          select 'promotion', id, now() from promotion
          where status in ('scheduled', 'active', 'paused')
          on conflict (kind, subject_id) do update set requested_at = excluded.requested_at`);
        return;
      }
      if (work.ids.length === 0) return;
      await db.execute(sql`
        insert into discount_refresh_queue (kind, subject_id, requested_at)
        select ${work.kind}, id, now() from unnest(array[${sql.join(
          work.ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}]) as id
        on conflict (kind, subject_id) do update set requested_at = excluded.requested_at`);
    });
  },
};
