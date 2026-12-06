import type { SQL } from '@commerce/db';
import { sql } from '@commerce/db';
import { ApiError } from '@commerce/contracts';

// F08 §8.11 sort strategies of a listing. `p` is the product, `l` its listing in the channel (a
// left join, only when the listing has a channel).

export type ListingStrategy =
  'best_selling' | 'newest' | 'price_asc' | 'price_desc' | 'name_asc' | 'name_desc' | 'rating_desc';

/**
 * The ORDER BY of a strategy. Ties end in `p.id`, so a position is stable. `best_selling` needs
 * F22's sales rollup, which does not exist yet: every product sells 0 and the tie break (newest)
 * decides.
 */
export function strategyOrder(strategy: ListingStrategy, channelId: string | undefined): SQL {
  const newest = sql`coalesce(l.published_at, p.first_published_at, p.created_at) desc, p.id desc`;
  switch (strategy) {
    case 'best_selling':
      return newest;
    case 'newest':
      return newest;
    case 'price_asc':
    case 'price_desc': {
      if (channelId === undefined) {
        throw new ApiError({ code: 'CHANNEL_REQUIRED', details: { reason: 'price_sort' } });
      }
      const price = sql`coalesce(l.discounted_price_min_amount, l.price_min_amount)`;
      return strategy === 'price_asc'
        ? sql`${price} asc nulls last, lower(p.name) asc, p.id asc`
        : sql`${price} desc nulls last, lower(p.name) asc, p.id asc`;
    }
    case 'name_asc':
      return sql`lower(p.name) asc, p.id asc`;
    case 'name_desc':
      return sql`lower(p.name) desc, p.id desc`;
    case 'rating_desc':
      return sql`p.rating_average desc nulls last, p.rating_count desc, ${newest}`;
  }
}
