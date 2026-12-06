import { db, inArray, recountCategoryCaches, schema, sql } from '@commerce/db';

// Memberships that hang off a category: `product_category` (F08.3, additional categories) and
// `category_product_pin` (F08.4). The tree operations use these to count and remove them.

export type MembershipCounts = { additional: number; pins: number };

export async function countMemberships(
  environmentId: string,
  categoryIds: readonly string[],
): Promise<MembershipCounts> {
  if (categoryIds.length === 0) return { additional: 0, pins: 0 };
  const [additional] = await db
    .select({ n: sql<string>`count(*)::text` })
    .from(schema.productCategory)
    .where(
      sql`${schema.productCategory.environment_id} = ${environmentId}
        and ${inArray(schema.productCategory.category_id, [...categoryIds])}`,
    );
  const [pins] = await db
    .select({ n: sql<string>`count(*)::text` })
    .from(schema.categoryProductPin)
    .where(
      sql`${schema.categoryProductPin.environment_id} = ${environmentId}
        and ${inArray(schema.categoryProductPin.category_id, [...categoryIds])}`,
    );
  return { additional: Number(additional?.n ?? 0), pins: Number(pins?.n ?? 0) };
}

export async function removeMemberships(
  environmentId: string,
  categoryIds: readonly string[],
): Promise<MembershipCounts> {
  const counts = await countMemberships(environmentId, categoryIds);
  if (categoryIds.length === 0) return counts;
  await db.delete(schema.productCategory).where(
    sql`${schema.productCategory.environment_id} = ${environmentId}
        and ${inArray(schema.productCategory.category_id, [...categoryIds])}`,
  );
  await db.delete(schema.categoryProductPin).where(
    sql`${schema.categoryProductPin.environment_id} = ${environmentId}
        and ${inArray(schema.categoryProductPin.category_id, [...categoryIds])}`,
  );
  return counts;
}

/** The additional categories of a product, in display order (raw uuids). */
export async function additionalCategoriesOf(
  environmentId: string,
  productId: string,
): Promise<string[]> {
  const rows = await db
    .select({ id: schema.productCategory.category_id })
    .from(schema.productCategory)
    .where(
      sql`${schema.productCategory.environment_id} = ${environmentId}
        and ${schema.productCategory.product_id} = ${productId}`,
    )
    .orderBy(schema.productCategory.sort_order, schema.productCategory.created_at);
  return rows.map((row) => row.id);
}

/** Rewrites the additional categories of a product to exactly `categoryIds` (no more than 20). */
export async function writeAdditionalCategories(
  environmentId: string,
  productId: string,
  categoryIds: readonly string[],
  actor: { type: string; id: string | null },
): Promise<void> {
  await db.delete(schema.productCategory).where(
    sql`${schema.productCategory.environment_id} = ${environmentId}
        and ${schema.productCategory.product_id} = ${productId}`,
  );
  if (categoryIds.length === 0) return;
  await db.insert(schema.productCategory).values(
    categoryIds.map((categoryId, index) => ({
      environment_id: environmentId,
      product_id: productId,
      category_id: categoryId,
      sort_order: index,
      created_by_type: actor.type as 'user',
      created_by_id: actor.id,
    })),
  );
}

export { recountCategoryCaches };
