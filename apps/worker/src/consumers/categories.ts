import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, recountAllCategories, runInScope, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F08 `catalog_membership` consumer (BR-F08-23, §8.4): when a product's categories change, are
 * deleted or restored, or a subtree moves, the counters of the categories are recounted and the
 * pins of products that are no longer in their category (nor a descendant) are removed, with a
 * `category.pins_changed` event per category. The recount runs for the whole environment; a
 * per-category debounce is a later optimisation.
 */

const WATCHED = ['product.updated', 'product.deleted', 'product.restored', 'category.moved'];

/** `product.updated` only matters when the categories changed. */
export function affectsMembership(envelope: EventEnvelope): boolean {
  if (envelope.type !== 'product.updated') return true;
  const changes = envelope.changes ?? {};
  return 'primary_category_id' in changes || 'additional_category_ids' in changes;
}

type Pinned = { category_id: string; product_id: string; position: number };

export async function removeStalePins(environmentId: string): Promise<number> {
  const stale = await db.execute<{ category_id: string }>(sql`
    select distinct pin.category_id
    from category_product_pin pin
    join category c on c.id = pin.category_id
    join product p on p.id = pin.product_id
    where pin.environment_id = ${environmentId}
      and not coalesce(
        p.primary_category_id in (select id from category
                                  where environment_id = ${environmentId} and path like c.path || '%')
        or exists (select 1 from product_category pc
                   where pc.product_id = p.id
                     and pc.category_id in (select id from category
                                            where environment_id = ${environmentId}
                                              and path like c.path || '%')), false)`);
  for (const { category_id: categoryId } of stale.rows) {
    await db.execute(sql`
      delete from category_product_pin pin using category c, product p
      where pin.category_id = ${categoryId} and c.id = pin.category_id and p.id = pin.product_id
        and not coalesce(
          p.primary_category_id in (select id from category
                                    where environment_id = ${environmentId} and path like c.path || '%')
          or exists (select 1 from product_category pc
                     where pc.product_id = p.id
                       and pc.category_id in (select id from category
                                              where environment_id = ${environmentId}
                                                and path like c.path || '%')), false)`);
    // Dense positions again (BR-F08-21): the unique position index forbids a shifting update, so
    // the remaining pins are rewritten in order.
    const kept = await db.execute<Pinned & { pinned_at: string }>(sql`
      select category_id, product_id, position, pinned_at, pinned_by_type, pinned_by_id
      from category_product_pin where category_id = ${categoryId} order by position`);
    await db.execute(sql`delete from category_product_pin where category_id = ${categoryId}`);
    for (const [index, row] of kept.rows.entries()) {
      await db.execute(sql`
        insert into category_product_pin
          (environment_id, category_id, product_id, position, pinned_at, pinned_by_type, pinned_by_id)
        select ${environmentId}, ${categoryId}, ${row.product_id}, ${index + 1}, ${row.pinned_at}::timestamptz,
               ${(row as Record<string, unknown>)['pinned_by_type'] ?? null},
               ${(row as Record<string, unknown>)['pinned_by_id'] ?? null}::uuid`);
    }
    const left = { rows: kept.rows.map((row, index) => ({ ...row, position: index + 1 })) };
    await emitEvent({
      type: 'category.pins_changed',
      subject: { id: categoryId },
      data: {
        category_id: encodePublicId('cat', categoryId),
        pins: left.rows.map((row) => ({
          product_id: encodePublicId('prd', row.product_id),
          position: row.position,
        })),
      },
      actor: { type: 'system', id: null },
    });
  }
  return stale.rows.length;
}

export const catalogMembershipConsumer: ConsumerDefinition = {
  key: 'catalog_membership',
  types: WATCHED,
  async handle(envelope, { scope }) {
    if (!affectsMembership(envelope)) return;
    if (scope.kind !== 'environment') return;
    await runInScope(scope, async () => {
      await removeStalePins(scope.environmentId);
      await recountAllCategories(scope.environmentId);
    });
  },
};
