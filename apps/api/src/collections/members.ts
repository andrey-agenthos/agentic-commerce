import { db, sql } from '@commerce/db';
import { strategyOrder, type ListingStrategy } from '../categories/listing.js';
import type { CollectionRow } from './store.js';

// F08 §8.9 effective membership of a collection and its listing order (§8.11).

export type MemberRow = {
  id: string;
  name: string;
  slug: string;
  status: 'draft' | 'active' | 'archived';
  source: 'manual' | 'rule';
  is_pinned: boolean;
  is_excluded: boolean;
  position: number | null;
  visible: boolean | null;
};

export type MemberQuery = {
  environmentId: string;
  collection: CollectionRow;
  /** per_channel collections read the rows of this channel (and the channel-less manual ones). */
  channelId: string | null;
  includeExcluded: boolean;
  /** `default` = pins first, then the collection strategy. */
  strategy: 'default' | ListingStrategy | 'manual';
  search?: string | undefined;
  /** Storefront: active, visible and listed in the channel only. */
  storefront: boolean;
  limit: number;
  offset: number;
};

/** BR-F08-36: `manual` on a smart collection orders the unpinned members by `newest`. */
export function effectiveStrategy(
  collection: Pick<CollectionRow, 'kind' | 'sort_strategy'>,
  requested: MemberQuery['strategy'],
): ListingStrategy | 'manual' {
  const strategy = requested === 'default' ? collection.sort_strategy : requested;
  if (strategy === 'manual' && collection.kind === 'smart') return 'newest';
  return strategy;
}

export async function listMembers(query: MemberQuery): Promise<MemberRow[]> {
  const { collection } = query;
  const strategy = effectiveStrategy(collection, query.strategy);
  const channel = query.channelId;
  const pinsFirst = query.strategy === 'default' && collection.kind === 'smart';
  const order =
    strategy === 'manual'
      ? sql`e.pos asc nulls last, p.id asc`
      : sql`${pinsFirst ? sql`e.pinned desc, e.pos asc nulls last,` : sql``} ${strategyOrder(strategy, channel ?? undefined, collection.best_selling_window_days)}`;
  const search = query.search
    ? sql`and (p.name ilike ${`%${query.search.replaceAll(/[%_\\]/g, '\\$&')}%`} or p.slug ilike ${`%${query.search.replaceAll(/[%_\\]/g, '\\$&')}%`})`
    : sql``;
  const rows = await db.execute<MemberRow & { visible: boolean | null }>(sql`
    with e as (
      select cp.product_id,
        bool_or(cp.is_excluded) as excluded,
        bool_or(cp.is_pinned) as pinned,
        min(cp.position) filter (where cp.source = 'manual' and not cp.is_excluded) as pos,
        case when bool_or(cp.source = 'manual' and not cp.is_excluded) then 'manual' else 'rule' end as source
      from collection_product cp
      where cp.environment_id = ${query.environmentId} and cp.collection_id = ${collection.id}
        ${channel === null ? sql`` : sql`and (cp.channel_id is null or cp.channel_id = ${channel}::uuid)`}
      group by cp.product_id)
    select p.id, p.name, p.slug, p.status, e.source, e.pinned as is_pinned, e.excluded as is_excluded,
      e.pos as position,
      ${channel === null ? sql`null::boolean` : sql`coalesce(l.is_visible_cached, false)`} as visible
    from e join product p on p.id = e.product_id
    ${
      channel === null
        ? sql`left join product_channel_listing l on false`
        : sql`left join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channel}::uuid`
    }
    where p.environment_id = ${query.environmentId} and p.deleted_at is null
      ${query.includeExcluded ? sql`` : sql`and not e.excluded`}
      ${
        query.storefront
          ? sql`and p.status = 'active' and not e.excluded and coalesce(l.is_visible_cached, false) and coalesce(l.visible_in_listings, false)`
          : sql``
      }
      ${search}
    order by ${order}
    limit ${query.limit} offset ${query.offset}`);
  return rows.rows;
}
