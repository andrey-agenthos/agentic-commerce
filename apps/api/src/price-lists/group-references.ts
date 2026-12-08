import { encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';

// F12's side of BR-F14-38 (slice F14.7): which price lists a customer group is assigned to, and
// removing those assignments when staff force-delete the group. F14 calls this instead of reading
// `price_list_assignment` itself.

export class PriceListGroupReferences {
  /** How many price lists the group (raw id) is assigned to. */
  async countOf(groupId: string): Promise<number> {
    const found = await db.execute<{ n: number }>(sql`
      select count(distinct price_list_id)::int as n from price_list_assignment
       where assignee_type = 'customer_group' and customer_group_id = ${groupId}`);
    return found.rows[0]?.n ?? 0;
  }

  /** Removes the group from every price list, announcing each change (`price_list.assignment_changed`). */
  async detach(context: EventContext, groupId: string): Promise<number> {
    const removed = await db.execute<{ price_list_id: string }>(sql`
      delete from price_list_assignment
       where assignee_type = 'customer_group' and customer_group_id = ${groupId}
      returning price_list_id`);
    for (const row of removed.rows) {
      await emit(context, 'price_list.assignment_changed', row.price_list_id, {
        price_list_id: encodePublicId('prl', row.price_list_id),
        added: [],
        removed: [
          { type: 'customer_group', id: encodePublicId('cgr', groupId), audience_scope: null },
        ],
      });
    }
    return removed.rows.length;
  }
}
