import { db, sql } from '@commerce/db';
import type { CustomerOrderHistory, CustomerOrderSummary } from '../customers/ports.js';

// F18's side of the F14 read contract (F14 §8.3, §8.9): the counted orders of a customer are those
// not draft, cancelled or expired and not reissued. Completed returns arrive with F18.10.

const COUNTED = sql`status not in ('draft', 'cancelled', 'expired') and origin <> 'reissue'`;

export class OrderHistoryOfF18 implements CustomerOrderHistory {
  async ordersOf(customerId: string): Promise<number> {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from sales_order where customer_id = ${customerId} and ${COUNTED}`,
    );
    return Number(found.rows[0]?.n ?? 0);
  }

  async summariesOf(customerId: string): Promise<CustomerOrderSummary[]> {
    const found = await db.execute<{
      id: string;
      currency: string;
      total: string;
      refunded: string;
      placed_at: Date | string;
    }>(sql`
      select id, currency, total_gross_amount::text as total,
             total_refunded_amount::text as refunded, placed_at
      from sales_order
      where customer_id = ${customerId} and placed_at is not null and ${COUNTED}`);
    return found.rows.map((row) => ({
      id: row.id,
      currency: row.currency,
      total: row.total,
      refunded: row.refunded,
      placedAt: new Date(row.placed_at),
    }));
  }

  completedReturnsOf(): Promise<number> {
    return Promise.resolve(0);
  }
}
