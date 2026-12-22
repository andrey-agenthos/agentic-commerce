// F14's side of 03 C-28 (a): `customer.match_rules` evaluates customer-group rules (§8.5) without
// storing a group, so F19 audiences reuse one rule engine and never read `customer` themselves.
// Called in-process inside the caller's environment scope.
import { encodePublicId, type GroupRules } from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import { CANDIDATES, compileRules } from './group-rules.js';

export type MatchOptions = {
  /** Only these customers (raw uuids) are considered. */
  customerIds?: readonly string[];
  limit?: number;
  now: Date;
};

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const only = (ids: readonly string[] | undefined): SQL =>
  ids === undefined ? sql`true` : sql`c.id = any(${uuids(ids)})`;

/** Ids of the live customers the rules admit; `null` rules admit every live customer. */
export async function matchCustomerRules(
  rules: GroupRules | null,
  options: MatchOptions,
): Promise<string[]> {
  if (options.customerIds?.length === 0) return [];
  const predicate = rules
    ? (await compileRules(rules, options.now, { anyGroupKind: true })).predicate
    : sql`true`;
  const found = await db.execute<{ id: string }>(sql`
    select c.id::text as id from customer c
     where ${CANDIDATES} and ${only(options.customerIds)} and ${predicate}
     ${options.limit === undefined ? sql`` : sql`limit ${options.limit}`}`);
  return found.rows.map((row) => row.id);
}

export type CustomerCard = { id: string; publicId: string; name: string | null; email: string };

/** Name and address of a few customers, for the sample of an audience preview. */
export async function customerCards(ids: readonly string[]): Promise<CustomerCard[]> {
  if (ids.length === 0) return [];
  const found = await db.execute<{
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string;
  }>(sql`
    select c.id::text as id, c.first_name, c.last_name, c.email::text as email
      from customer c where c.id = any(${uuids(ids)}) order by c.created_at desc, c.id`);
  return found.rows.map((row) => ({
    id: row.id,
    publicId: encodePublicId('cus', row.id),
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || null,
    email: row.email,
  }));
}
