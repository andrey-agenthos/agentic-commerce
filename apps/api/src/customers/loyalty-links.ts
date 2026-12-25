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

  async addresses(environmentId: string, customerId: string) {
    const a = schema.customerAddress;
    return db
      .select({
        street_address_1: a.street_address_1,
        street_address_2: a.street_address_2,
        postal_code: a.postal_code,
        country: a.country,
      })
      .from(a)
      .where(and(eq(a.environment_id, environmentId), eq(a.customer_id, customerId)))
      .limit(100);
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

  async birthdays(
    environmentId: string,
    ids: readonly string[],
    monthDays: readonly string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0 || monthDays.length === 0) return new Map();
    const c = schema.customer;
    const rows = await db
      .select({ id: c.id, birth_date: c.birth_date })
      .from(c)
      .where(
        and(
          eq(c.environment_id, environmentId),
          inArray(c.id, [...ids]),
          eq(c.is_guest_profile, false),
          eq(c.status, 'active'),
          sql`to_char(${c.birth_date}, 'MM-DD') in (${sql.join(
            monthDays.map((monthDay) => sql`${monthDay}`),
            sql`, `,
          )})`,
        ),
      );
    return new Map(
      rows.flatMap((row) => (row.birth_date ? [[row.id, row.birth_date] as const] : [])),
    );
  }

  async anniversaries(
    environmentId: string,
    monthDays: readonly string[],
    timezone: string,
    after: string | null,
    limit: number,
  ): Promise<{ customer_id: string; created_on: string }[]> {
    if (monthDays.length === 0) return [];
    const found = await db.execute<{ customer_id: string; created_on: string }>(sql`
      select x.id as customer_id, to_char(x.created_on, 'YYYY-MM-DD') as created_on
        from (select id, (created_at at time zone ${timezone})::date as created_on
                from customer
               where environment_id = ${environmentId} and is_guest_profile = false
                 and status = 'active') x
       where to_char(x.created_on, 'MM-DD') in (${sql.join(
         monthDays.map((monthDay) => sql`${monthDay}`),
         sql`, `,
       )})
         ${after ? sql`and x.id > ${after}::uuid` : sql``}
       order by x.id limit ${limit}`);
    return found.rows;
  }
}
