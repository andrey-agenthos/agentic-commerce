import { db, inArray, schema, sql } from '@commerce/db';
import type { SearchProducts } from '../search/ports.js';

/** What F22 reads of products for merchandising pins and redirects (F07 owns the rows). */
export class DatabaseSearchProducts implements SearchProducts {
  async existing(environmentId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.product.id })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId}
          and ${inArray(schema.product.id, [...ids])} and ${schema.product.deleted_at} is null`,
      );
    return new Set(rows.map((row) => row.id));
  }

  async unpublished(
    environmentId: string,
    ids: readonly string[],
    channelIds: readonly string[],
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const listing = schema.productChannelListing;
    const rows = await db
      .select({ id: listing.product_id, channels: sql<string[]>`array_agg(${listing.channel_id})` })
      .from(listing)
      .where(
        sql`${listing.environment_id} = ${environmentId}
          and ${inArray(listing.product_id, [...ids])} and ${listing.is_published}`,
      )
      .groupBy(listing.product_id);
    const published = new Map(rows.map((row) => [row.id, new Set(row.channels)]));
    return ids.filter((id) => {
      const channels = published.get(id);
      if (!channels) return true;
      return channelIds.length > 0 && !channelIds.some((channelId) => channels.has(channelId));
    });
  }
}
