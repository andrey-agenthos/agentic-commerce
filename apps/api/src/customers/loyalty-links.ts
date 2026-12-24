import { and, asc, db, eq, inArray, schema, sql } from '@commerce/db';
import type { LoyaltyCustomer, LoyaltyCustomers } from '../loyalty/ports.js';

// F14 side of the F20 `LoyaltyCustomers` port: the customer facts loyalty needs.

export class DatabaseLoyaltyCustomers implements LoyaltyCustomers {
  async find(environmentId: string, ids: readonly string[]): Promise<Map<string, LoyaltyCustomer>> {
    if (ids.length === 0) return new Map();
    const c = schema.customer;
    const rows = await db
      .select({
        id: c.id,
        email: c.email,
        first_name: c.first_name,
        last_name: c.last_name,
        is_guest_profile: c.is_guest_profile,
        status: c.status,
      })
      .from(c)
      .where(and(eq(c.environment_id, environmentId), inArray(c.id, [...ids])));
    return new Map(rows.map((row) => [row.id, row]));
  }

  async registeredAfter(
    environmentId: string,
    after: string | null,
    limit: number,
  ): Promise<string[]> {
    const c = schema.customer;
    const rows = await db
      .select({ id: c.id })
      .from(c)
      .where(
        and(
          eq(c.environment_id, environmentId),
          eq(c.is_guest_profile, false),
          eq(c.status, 'active'),
          after ? sql`${c.id} > ${after}` : undefined,
        ),
      )
      .orderBy(asc(c.id))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async search(environmentId: string, text: string, limit: number): Promise<string[]> {
    const c = schema.customer;
    const pattern = `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const rows = await db
      .select({ id: c.id })
      .from(c)
      .where(
        and(
          eq(c.environment_id, environmentId),
          sql`(${c.email} ilike ${pattern} or concat_ws(' ', ${c.first_name}, ${c.last_name}) ilike ${pattern})`,
        ),
      )
      .orderBy(asc(c.id))
      .limit(limit);
    return rows.map((row) => row.id);
  }
}
