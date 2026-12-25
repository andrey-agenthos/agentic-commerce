import type { OrderAddress } from '@commerce/contracts';
import { db, sql } from '@commerce/db';

// F18 side of the F20 referral fraud score (§8.11 `same_address`).

/** Delivery addresses of a customer's placed orders since `since`, newest first (at most 200). */
export async function recentDeliveryAddresses(
  customerId: string,
  since: Date,
): Promise<Partial<OrderAddress>[]> {
  const found = await db.execute<{ address: Partial<OrderAddress> }>(sql`
    select shipping_address as address from sales_order
     where customer_id = ${customerId} and shipping_address is not null
       and placed_at >= ${since} and status not in ('draft', 'expired')
     order by placed_at desc limit 200`);
  return found.rows.map((row) => row.address);
}
