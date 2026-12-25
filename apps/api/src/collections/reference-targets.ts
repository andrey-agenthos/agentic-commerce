import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { ReferenceSource } from '../attributes/reference-targets.js';

// Collections as targets of reference attributes (F06 §5.13.11).

const { collection } = schema;

export const collectionReferences: ReferenceSource = {
  async find(by) {
    const rows = await db
      .select()
      .from(collection)
      .where(
        'slug' in by
          ? eq(collection.slug, by.slug)
          : 'externalReference' in by
            ? eq(collection.external_reference, by.externalReference)
            : inArray(collection.id, [...by.ids]),
      );
    return rows.map((row) => ({
      id: row.id,
      entityType: 'collection' as const,
      slug: row.slug,
      name: row.name,
      typeId: null,
      productId: null,
    }));
  },
  async visibleIn(ids, channelId) {
    const rows = await db
      .select({ id: collection.id })
      .from(collection)
      .where(
        and(
          inArray(collection.id, [...ids]),
          sql`exists (select 1 from collection_channel_listing l
            where l.collection_id = ${collection.id} and l.channel_id = ${channelId} and l.is_published
              and (l.published_at is null or l.published_at <= now())
              and (l.unpublish_at is null or l.unpublish_at > now()))`,
        ),
      );
    return rows.map((row) => row.id);
  },
};
