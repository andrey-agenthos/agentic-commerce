import { and, db, eq, inArray, ne, or, schema, sql, type SQL } from '@commerce/db';
import type { Usage } from './engine/types.js';
import type { Identity } from './identity.js';

// F13 BR-F13-18 – BR-F13-21 live usage: redeemed rows plus reservations whose `reserved_until` has
// not passed, without the reservations of the checkout being evaluated (it may re-reserve them).
// `redemption_count` / `discount_totals` on the parent row count redeemed usage only (§8.16 step 4
// increments them at commit); live reservations are read from the rows.

type Table = typeof schema.promotionRedemption | typeof schema.voucherRedemption;

function liveWhere(table: Table, now: Date, checkoutId: string | null): SQL {
  const live = or(
    eq(table.status, 'redeemed'),
    and(eq(table.status, 'reserved'), sql`${table.reserved_until} > ${now.toISOString()}`),
  ) as SQL;
  if (checkoutId === null) return live;
  return and(
    live,
    or(
      ne(table.status, 'reserved'),
      sql`${table.checkout_id} IS DISTINCT FROM ${checkoutId}::uuid`,
    ),
  ) as SQL;
}

/** Rows of `identity` (§8.10): the same customer id or the same normalized email. */
export function identityWhere(table: Table, identity: Identity): SQL {
  const parts: SQL[] = [];
  if (identity.customerId) parts.push(eq(table.customer_id, identity.customerId));
  if (identity.email) parts.push(sql`lower(${table.customer_email}) = ${identity.email}`);
  return (parts.length === 1 ? parts[0] : or(...parts)) as SQL;
}

async function usageBy(
  table: Table,
  key: typeof schema.promotionRedemption.promotion_id | typeof schema.voucherRedemption.voucher_id,
  ids: readonly string[],
  now: Date,
  checkoutId: string | null,
  identity: Identity | null,
): Promise<Map<string, Usage>> {
  const out = new Map<string, Usage>();
  if (ids.length === 0) return out;
  for (const id of ids)
    out.set(id, { count: 0, customer_count: identity ? 0 : null, reserved: {} });
  const where = and(inArray(key, [...ids]), liveWhere(table, now, checkoutId));
  const counts = await db
    .select({ id: key, count: sql<number>`count(*)::int` })
    .from(table)
    .where(where)
    .groupBy(key);
  for (const row of counts) {
    const usage = out.get(row.id);
    if (usage) usage.count = row.count;
  }
  if (identity) {
    const mine = await db
      .select({ id: key, count: sql<number>`count(*)::int` })
      .from(table)
      .where(and(where, identityWhere(table, identity)))
      .groupBy(key);
    for (const row of mine) {
      const usage = out.get(row.id);
      if (usage) usage.customer_count = row.count;
    }
  }
  const reserved = await db
    .select({
      id: key,
      channel: table.channel_id,
      amount: sql<string>`sum(${table.discount_amount})::text`,
    })
    .from(table)
    .where(and(where, eq(table.status, 'reserved')))
    .groupBy(key, table.channel_id);
  for (const row of reserved) {
    const usage = out.get(row.id);
    if (usage) usage.reserved[row.channel] = row.amount;
  }
  return out;
}

export function promotionUsage(
  ids: readonly string[],
  now: Date,
  checkoutId: string | null,
  identity: Identity | null,
): Promise<Map<string, Usage>> {
  const t = schema.promotionRedemption;
  return usageBy(t, t.promotion_id, ids, now, checkoutId, identity);
}

export function voucherUsage(
  ids: readonly string[],
  now: Date,
  checkoutId: string | null,
  identity: Identity | null,
): Promise<Map<string, Usage>> {
  const t = schema.voucherRedemption;
  return usageBy(t, t.voucher_id, ids, now, checkoutId, identity);
}

/** Live uses of single codes (`voucher_code.max_uses`, BR-F13-18), keyed by code id. */
export async function codeUsage(
  ids: readonly string[],
  now: Date,
  checkoutId: string | null,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const t = schema.voucherRedemption;
  const rows = await db
    .select({ id: t.voucher_code_id, count: sql<number>`count(*)::int` })
    .from(t)
    .where(and(inArray(t.voucher_code_id, [...ids]), liveWhere(t, now, checkoutId)))
    .groupBy(t.voucher_code_id);
  for (const row of rows) out.set(row.id, row.count);
  return out;
}
