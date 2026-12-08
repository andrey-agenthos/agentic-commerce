import { db, sql, type schema } from '@commerce/db';

// F13.4: the refresh queue of materialization and the price cache (`discount_refresh_queue`).
// Writers enqueue in their own transaction; the `discounts.refresh` job drains it.

const CHUNK = 1000;

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Queues work for the refresh job (in the caller's transaction and scope). */
export async function enqueueRefresh(
  kind: schema.DiscountRefreshKind,
  ids: readonly string[],
): Promise<void> {
  const unique = [...new Set(ids)];
  for (let at = 0; at < unique.length; at += CHUNK) {
    const chunk = unique.slice(at, at + CHUNK);
    await db.execute(sql`
      insert into discount_refresh_queue (kind, subject_id, requested_at)
      select ${kind}, id, now() from unnest(array[${uuidList(chunk)}]) as id
      on conflict (kind, subject_id) do update set requested_at = excluded.requested_at`);
  }
}

/** A full price cache rebuild (`catalogue_price_cache_enabled` changed): every cached or matched variant. */
export async function enqueueAllPrices(): Promise<void> {
  await db.execute(sql`
    insert into discount_refresh_queue (kind, subject_id, requested_at)
    select 'variant', variant_id, now() from (
      select variant_id from discount_price_state
      union
      select variant_id from promotion_rule_variant m
        join promotion p on p.id = m.promotion_id where p.type = 'catalogue'
    ) as affected
    on conflict (kind, subject_id) do update set requested_at = excluded.requested_at`);
}
