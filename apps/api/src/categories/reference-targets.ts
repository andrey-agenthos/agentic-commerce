import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { ReferenceSource } from '../attributes/reference-targets.js';

// Categories as targets of reference attributes (F06 §5.13.11).

const { category } = schema;

export const categoryReferences: ReferenceSource = {
  async find(by) {
    const rows = await db
      .select()
      .from(category)
      .where(
        'slug' in by
          ? eq(category.slug, by.slug)
          : 'externalReference' in by
            ? eq(category.external_reference, by.externalReference)
            : inArray(category.id, [...by.ids]),
      );
    return rows.map((row) => ({
      id: row.id,
      entityType: 'category' as const,
      slug: row.slug,
      name: row.name,
      typeId: null,
      productId: null,
    }));
  },
  /** Visible = the category and every ancestor are visible (BR-F08-02). */
  async visibleIn(ids) {
    const rows = await db
      .select({ id: category.id })
      .from(category)
      .where(
        and(
          inArray(category.id, [...ids]),
          sql`not exists (select 1 from category a where a.environment_id = ${category.environment_id}
            and ${category.path} like a.path || '%' and a.is_visible = false)`,
        ),
      );
    return rows.map((row) => row.id);
  },
};
