import { encodePublicId, MAX_CATEGORY_PINS } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';

// F08 §5.3, §6.2 pins of a category listing (slice F08.4). Positions are dense 1..n (BR-F08-21):
// every write replaces the whole list inside the business transaction.

const prd = (id: string) => encodePublicId('prd', id);
const cat = (id: string) => encodePublicId('cat', id);

export type Pin = { product_id: string; position: number };

export async function readPins(environmentId: string, categoryId: string): Promise<string[]> {
  const rows = await db
    .select({ id: schema.categoryProductPin.product_id })
    .from(schema.categoryProductPin)
    .where(
      sql`${schema.categoryProductPin.environment_id} = ${environmentId}
        and ${schema.categoryProductPin.category_id} = ${categoryId}`,
    )
    .orderBy(schema.categoryProductPin.position);
  return rows.map((row) => row.id);
}

export const presentPins = (ordered: readonly string[]): Pin[] =>
  ordered.map((id, index) => ({ product_id: prd(id), position: index + 1 }));

/** Replaces the pinned list of a category with `ordered` (raw product uuids) and emits the event. */
export async function writePins(
  environmentId: string,
  categoryId: string,
  ordered: readonly string[],
  context: OperationContext,
): Promise<Pin[]> {
  if (ordered.length > MAX_CATEGORY_PINS) throw new RangeError('too many pins');
  await db.delete(schema.categoryProductPin).where(
    sql`${schema.categoryProductPin.environment_id} = ${environmentId}
        and ${schema.categoryProductPin.category_id} = ${categoryId}`,
  );
  if (ordered.length > 0) {
    await db.insert(schema.categoryProductPin).values(
      ordered.map((productId, index) => ({
        environment_id: environmentId,
        category_id: categoryId,
        product_id: productId,
        position: index + 1,
        pinned_by_type: context.principal.actor.type as 'user',
        pinned_by_id: context.principal.actor.id,
      })),
    );
  }
  const pins = presentPins(ordered);
  await emit(context, 'category.pins_changed', categoryId, { category_id: cat(categoryId), pins });
  return pins;
}

/** The products of `productIds` that are in the category or one of its descendants (§8.6). */
export async function productsInCategory(
  environmentId: string,
  path: string,
  productIds: readonly string[],
): Promise<Set<string>> {
  if (productIds.length === 0) return new Set();
  const rows = await db.execute<{ id: string }>(sql`
    select p.id from product p
    where p.environment_id = ${environmentId} and p.deleted_at is null
      and ${inArray(sql`p.id`, [...productIds])}
      and (p.primary_category_id in (select id from category
                                     where environment_id = ${environmentId} and path like ${`${path}%`})
        or exists (select 1 from product_category pc
                   where pc.product_id = p.id
                     and pc.category_id in (select id from category
                                            where environment_id = ${environmentId}
                                              and path like ${`${path}%`})))`);
  return new Set(rows.rows.map((row) => row.id));
}

/**
 * BR-F08-23: removes the pins of products that are no longer in their category (nor a descendant)
 * and emits `category.pins_changed` for each category that lost some. Soft-deleted products keep
 * their pin (they are restorable), so only a missing membership removes it.
 */
export async function cleanupPins(
  environmentId: string,
  categoryIds: readonly string[],
  context: OperationContext,
): Promise<number> {
  if (categoryIds.length === 0) return 0;
  const stale = await db.execute<{ category_id: string }>(sql`
    select distinct pin.category_id
    from category_product_pin pin
    join category c on c.id = pin.category_id
    join product p on p.id = pin.product_id
    where pin.environment_id = ${environmentId} and ${inArray(sql`pin.category_id`, [...categoryIds])}
      and not coalesce(
        p.primary_category_id in (select id from category
                                  where environment_id = ${environmentId} and path like c.path || '%')
        or exists (select 1 from product_category pc
                   where pc.product_id = p.id
                     and pc.category_id in (select id from category
                                            where environment_id = ${environmentId}
                                              and path like c.path || '%')), false)`);
  let changed = 0;
  for (const { category_id: categoryId } of stale.rows) {
    const pinned = await readPins(environmentId, categoryId);
    const [row] = await db
      .execute<{ path: string }>(sql`select path from category where id = ${categoryId}`)
      .then((r) => r.rows);
    if (!row) continue;
    const still = await productsInCategory(environmentId, row.path, pinned);
    const kept = pinned.filter((id) => still.has(id));
    if (kept.length !== pinned.length) {
      await writePins(environmentId, categoryId, kept, context);
      changed += 1;
    }
  }
  return changed;
}

export async function pinCountsOf(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{ category_id: string; n: string }>(sql`
    select category_id, count(*)::text as n from category_product_pin
    where ${inArray(sql`category_id`, [...ids])} group by category_id`);
  return new Map(rows.rows.map((row) => [row.category_id, Number(row.n)]));
}

/** The categories and all their ancestors (raw uuids): a product can leave any of them. */
export async function withAncestors(
  environmentId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.execute<{ path: string }>(sql`
    select path from category where environment_id = ${environmentId} and ${inArray(sql`id`, [...ids])}`);
  const all = new Set<string>(ids);
  for (const { path } of rows.rows)
    for (const part of path.split('/')) if (part !== '') all.add(part);
  return [...all];
}
