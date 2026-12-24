import { db, sql } from '@commerce/db';
import type {
  PurchaseOrder,
  PurchaseRules,
  ReviewPurchases,
  VerifiedLine,
} from '../customers/review-ports.js';

// F18's side of the F14 verified-purchase port (F14 §8.12, slice F14.12): F14 asks whether an
// author bought a product and never reads `sales_order` or `order_line` itself.

export class F18ReviewPurchases implements ReviewPurchases {
  async verify(
    environmentId: string,
    author: { customerId: string | null; email: string | null },
    productId: string,
    rules: PurchaseRules,
    orderLineId?: string,
  ): Promise<VerifiedLine | null | 'invalid_order_line'> {
    if (author.customerId === null && author.email === null) {
      return orderLineId === undefined ? null : 'invalid_order_line';
    }
    const byAuthor = sql.join(
      [
        ...(author.customerId === null ? [] : [sql`o.customer_id = ${author.customerId}::uuid`]),
        ...(author.email === null
          ? []
          : [sql`lower(o.customer_email::text) = lower(${author.email})`]),
      ],
      sql` or `,
    );
    const rows = await db.execute<{
      id: string;
      variant_id: string | null;
      qualifies: boolean;
    }>(sql`
      select l.id::text, l.variant_id::text,
             (${!rules.requiresFulfillment} or l.quantity_fulfilled > 0)
             and (${!rules.excludesRefunded}
                  or l.quantity_fulfilled - l.quantity_returned > 0
                  or l.quantity_refunded < l.quantity) as qualifies
        from order_line l join sales_order o on o.id = l.order_id
       where o.environment_id = ${environmentId}::uuid
         and l.product_id = ${productId}::uuid
         and (${byAuthor})
         and o.status not in ('draft', 'cancelled', 'expired')
         ${orderLineId === undefined ? sql`` : sql`and l.id = ${orderLineId}::uuid`}
       order by coalesce(o.placed_at, o.created_at) desc, l.id desc`);
    if (orderLineId !== undefined && rows.rows.length === 0) return 'invalid_order_line';
    const line = rows.rows.find((row) => row.qualifies);
    return line ? { orderLineId: line.id, variantId: line.variant_id } : null;
  }

  async ordersOfLines(
    environmentId: string,
    orderLineIds: readonly string[],
  ): Promise<Map<string, PurchaseOrder>> {
    if (orderLineIds.length === 0) return new Map();
    const rows = await db.execute<{ line_id: string; order_id: string; number: string | null }>(sql`
      select l.id::text as line_id, o.id::text as order_id, o.number
        from order_line l join sales_order o on o.id = l.order_id
       where o.environment_id = ${environmentId}::uuid
         and l.id in (${sql.join(
           orderLineIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`);
    return new Map(
      rows.rows
        .filter((row) => row.number !== null)
        .map((row) => [row.line_id, { orderId: row.order_id, number: row.number ?? '' }]),
    );
  }
}
