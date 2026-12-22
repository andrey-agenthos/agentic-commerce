// F18's side of 03 C-28 (c): `order.customers_by_purchase` answers who bought a product, variant
// or category, so F19 never reads `sales_order` or `order_line`. Called in-process inside the
// caller's environment scope.
import { db, sql } from '@commerce/db';
import { productIdsInCategories } from '../categories/category-products.js';

export type PurchaseTarget = {
  kind: 'product' | 'variant' | 'category';
  /** Raw uuids. */
  ids: readonly string[];
  includeDescendants?: boolean;
};

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/**
 * Orders of each customer that hold the target (drafts, cancelled and expired orders do not
 * count). `since` limits to orders placed from then on; `customerIds` limits who is looked at.
 */
export async function customersByPurchase(
  target: PurchaseTarget,
  options: { since?: Date | null; customerIds?: readonly string[] } = {},
): Promise<Map<string, number>> {
  if (options.customerIds?.length === 0) return new Map();
  const ids =
    target.kind === 'category'
      ? await productIdsInCategories(target.ids, target.includeDescendants ?? true)
      : target.ids;
  if (ids.length === 0) return new Map();
  const column = target.kind === 'variant' ? sql`l.variant_id` : sql`l.product_id`;
  const found = await db.execute<{ customer_id: string; orders: string }>(sql`
    select o.customer_id::text as customer_id, count(distinct o.id) as orders
      from order_line l join sales_order o on o.id = l.order_id
     where ${column} = any(${uuids(ids)})
       and o.customer_id is not null
       and o.status not in ('draft', 'cancelled', 'expired')
       ${options.since ? sql`and coalesce(o.placed_at, o.created_at) >= ${options.since}` : sql``}
       ${
         options.customerIds === undefined
           ? sql``
           : sql`and o.customer_id = any(${uuids(options.customerIds)})`
       }
     group by o.customer_id`);
  return new Map(found.rows.map((row) => [row.customer_id, Number(row.orders)]));
}
