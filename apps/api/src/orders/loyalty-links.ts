import { db, sql, type SQL } from '@commerce/db';

// F18 side of the F20 reports (§12.2, §12.10) and of the cost simulation: sums over orders, by
// currency. Counted orders are those of F14 §8.3; an order is worth its gross total less refunds.

const COUNTED = sql`o.placed_at is not null and o.status not in ('draft', 'cancelled', 'expired')
  and o.origin <> 'reissue'`;
const WORTH = sql`(o.total_gross_amount - o.total_refunded_amount)`;

export type OrderSum = { currency: string; orders: number; amount: string };

/**
 * Orders placed in `[from, until)` by currency, with those customers placed as members, and the
 * customers who ordered then: how many, and how many of them had two or more orders by `until`.
 * `members` selects `customer_id`, `joined_at` and `left_at` (null while a member).
 */
export async function orderTotalsByMembership(members: SQL, from: Date, until: Date) {
  const orders = sql`
    select coalesce(o.customer_id::text, lower(o.customer_email::text), o.id::text) as buyer,
      o.currency, ${WORTH} as amount, o.placed_at >= ${from} as in_period,
      coalesce(o.placed_at >= m.joined_at and (m.left_at is null or o.placed_at < m.left_at), false)
        as as_member
    from sales_order o
    left join (${members}) m on m.customer_id = o.customer_id
    where ${COUNTED} and o.placed_at < ${until}`;
  const sums = await db.execute<OrderSum & { as_member: boolean }>(sql`
    select currency, as_member, count(*)::int as orders, sum(amount)::text as amount
    from (${orders}) x where in_period group by 1, 2`);
  const buyers = await db.execute<{ is_member: boolean; customers: number; repeat: number }>(sql`
    select is_member, count(*)::int as customers, count(*) filter (where orders >= 2)::int as repeat
    from (
      select buyer, bool_or(as_member and in_period) as is_member, count(*) as orders
      from (${orders}) x group by buyer having bool_or(in_period)
    ) y group by 1`);
  const none = { customers: 0, repeat: 0 };
  return {
    sums: sums.rows,
    members: buyers.rows.find((row) => row.is_member) ?? none,
    others: buyers.rows.find((row) => !row.is_member) ?? none,
  };
}

/** How many orders a customer placed and did not cancel (their next one is this + 1). */
export async function placedOrderCount(customerId: string): Promise<number> {
  const rows = await db.execute<{ orders: number }>(sql`
    select count(*)::int as orders from sales_order o
    where o.customer_id = ${customerId}::uuid and o.placed_at is not null and o.status <> 'cancelled'`);
  return rows.rows[0]?.orders ?? 0;
}

/**
 * Orders influenced, by `key` and currency, each order once per key. `awards` selects `key`,
 * `order_id` (the order itself) or, when that is null, `customer_id` and `awarded_at`: the orders
 * the customer placed within `days` after it.
 */
export async function influencedOrders(awards: SQL, days: number) {
  const rows = await db.execute<OrderSum & { key: string }>(sql`
    with awards as (${awards}),
    pairs as (
      select a.key, a.order_id from awards a where a.order_id is not null
      union
      select a.key, o.id from awards a
      join sales_order o on o.customer_id = a.customer_id
        and o.placed_at >= a.awarded_at and o.placed_at < a.awarded_at + ${days} * interval '1 day'
      where a.order_id is null
    )
    select p.key, o.currency, count(*)::int as orders, sum(${WORTH})::text as amount
    from pairs p join sales_order o on o.id = p.order_id
    where ${COUNTED} group by 1, 2`);
  return rows.rows;
}

/** Orders placed since `since` by channel (raw id). */
export async function orderTotalsByChannel(since: Date) {
  const rows = await db.execute<OrderSum & { channel_id: string }>(sql`
    select o.channel_id::text as channel_id, o.currency, count(*)::int as orders,
      sum(${WORTH})::text as amount
    from sales_order o where ${COUNTED} and o.placed_at >= ${since} group by 1, 2`);
  return rows.rows;
}
