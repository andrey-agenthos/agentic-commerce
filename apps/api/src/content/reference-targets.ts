import { and, db, eq, inArray, isNull, schema, sql } from '@commerce/db';
import type { ReferenceSource } from '../attributes/reference-targets.js';
import { VISIBLE } from './storefront.js';

// Pages as targets of reference attributes (F06 §5.13.11), e.g. the author of a blog post.

const { page, pageType } = schema;

export const pageReferences: ReferenceSource = {
  async find(by) {
    const rows = await db
      .select()
      .from(page)
      .where(
        and(
          'slug' in by
            ? eq(page.slug, by.slug)
            : 'externalReference' in by
              ? eq(page.external_reference, by.externalReference)
              : inArray(page.id, [...by.ids]),
          isNull(page.deleted_at),
        ),
      );
    return rows.map((row) => ({
      id: row.id,
      entityType: 'page' as const,
      slug: row.slug,
      name: row.title,
      typeId: row.page_type_id,
      productId: null,
    }));
  },
  async visibleIn(ids, channelId) {
    const found = await db.execute<{ id: string }>(sql`select p.id from page p
      where p.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and ${VISIBLE(channelId)}`);
    return found.rows.map((row) => row.id);
  },
};

export async function existingPageTypes(ids: readonly string[]): Promise<string[]> {
  const rows = await db
    .select({ id: pageType.id })
    .from(pageType)
    .where(inArray(pageType.id, [...ids]));
  return rows.map((row) => row.id);
}
