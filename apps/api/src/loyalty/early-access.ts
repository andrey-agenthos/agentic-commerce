import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type storefrontLoyaltyEarlyAccess,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { LoyaltyDependencies } from './ports.js';

// F20 BR-F20-47 early access (`loyalty.early_access_check`): a member whose tier has the benefit,
// or a higher tier than one that has it, buys a product of its collections `hours_before` its
// `available_for_purchase_at`. No collections: every product. Read by F07's checkout catalog for
// products that are not on sale yet, and by the shop through `storefront_loyalty.early_access`.

export type EarlyAccess = {
  /** Whether the customer can buy it now. */
  allowed: boolean;
  /** When it opens: for the customer's tier, or for the first tier that gets it. */
  opensAt: Date;
  /** The lowest tier that gets it at `opensAt`. */
  tier: { id: string; name: string; rank: number };
};

const HOUR = 3_600_000;

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Early access of products that go on sale at `availableAt`; products without any are absent. */
export async function earlyAccessOf(
  customerId: string | null,
  channelId: string,
  products: ReadonlyMap<string, Date>,
  now: Date,
): Promise<Map<string, EarlyAccess>> {
  const out = new Map<string, EarlyAccess>();
  if (products.size === 0) return out;
  const tiers = await db.execute<{
    id: string;
    name: string;
    rank: number;
    hours: number;
    collection_ids: string[] | null;
    member_rank: number | null;
  }>(sql`
    select t.id::text as id, t.name, t.rank,
           (t.benefits -> 'early_access' ->> 'hours_before')::int as hours,
           t.benefits -> 'early_access' -> 'collection_ids' as collection_ids,
           (select own.rank from loyalty_member m
              join loyalty_tier own on own.id = m.tier_id and own.status = 'active'
             where m.program_id = p.id and m.customer_id = ${customerId}::uuid
               and m.status = 'active') as member_rank
    from loyalty_program p
    join loyalty_program_channel c on c.program_id = p.id and c.channel_id = ${channelId}::uuid
      and c.is_enabled
    join loyalty_tier t on t.program_id = p.id and t.status = 'active'
      and t.benefits -> 'early_access' ->> 'enabled' = 'true'
    where p.status = 'active'
    order by t.rank`);
  if (tiers.rows.length === 0) return out;
  const members = await db.execute<{ product_id: string; collection_id: string }>(sql`
    select distinct product_id::text as product_id, collection_id::text as collection_id
    from collection_product
    where product_id in (${uuidList([...products.keys()])}) and not is_excluded`);
  const collections = new Map<string, Set<string>>();
  for (const row of members.rows) {
    const known = collections.get(row.product_id) ?? new Set<string>();
    known.add(row.collection_id);
    collections.set(row.product_id, known);
  }
  for (const [productId, availableAt] of products) {
    const inProduct = collections.get(productId);
    const options = tiers.rows
      .filter((tier) => {
        const ids = tier.collection_ids ?? [];
        return (
          ids.length === 0 || ids.some((id) => inProduct?.has(decodePublicId('col', id) ?? id))
        );
      })
      .map((tier) => ({ tier, opensAt: new Date(availableAt.getTime() - tier.hours * HOUR) }))
      .sort((a, b) => a.opensAt.getTime() - b.opensAt.getTime() || a.tier.rank - b.tier.rank);
    const own = options.find(
      ({ tier }) => tier.member_rank !== null && tier.member_rank >= tier.rank,
    );
    const best = own ?? options[0];
    if (!best) continue;
    out.set(productId, {
      allowed: own !== undefined && own.opensAt <= now,
      opensAt: best.opensAt,
      tier: { id: best.tier.id, name: best.tier.name, rank: best.tier.rank },
    });
  }
  return out;
}

/** §9.6 `storefront_loyalty.early_access`: products not on sale yet, for the signed-in shopper. */
export const storefrontEarlyAccess =
  (
    channels: LoyaltyDependencies['channels'],
  ): OperationHandler<typeof storefrontLoyaltyEarlyAccess> =>
  async (input, context) => {
    if (!context.customer) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const channelId = await channels.resolve(environmentOf(context).id, input.channel);
    if (!channelId) throw new ApiError({ code: 'NOT_FOUND', field: 'channel' });
    const ids = input.product_ids.flatMap((id) => decodePublicId('prd', id) ?? []);
    const now = new Date();
    const products = new Map<string, Date>();
    if (ids.length > 0) {
      const rows = await db.execute<{ product_id: string; at: Date | string }>(sql`
      select product_id::text as product_id, available_for_purchase_at as at
      from product_channel_listing
      where channel_id = ${channelId}::uuid and product_id in (${uuidList(ids)})
        and is_visible_cached and available_for_purchase_at > ${now}`);
      for (const row of rows.rows) products.set(row.product_id, new Date(row.at));
    }
    const access = await earlyAccessOf(context.customer.customerId, channelId, products, now);
    return {
      items: [...access].map(([productId, entry]) => ({
        product_id: encodePublicId('prd', productId),
        allowed: entry.allowed,
        opens_at: entry.opensAt.toISOString(),
        tier: {
          id: encodePublicId('ltr', entry.tier.id),
          name: entry.tier.name,
          rank: entry.tier.rank,
        },
      })),
    };
  };
