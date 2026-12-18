import { decodePublicId } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import type { SearchChannels } from '../search/ports.js';

/** What F22 reads of channels (F05 owns the rows). */
export class DatabaseSearchChannels implements SearchChannels {
  async resolve(environmentId: string, refs: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (refs.length === 0) return out;
    const ids = new Map<string, string>();
    for (const ref of refs) {
      const id = ref.startsWith('chn_') ? decodePublicId('chn', ref) : null;
      if (id) ids.set(ref, id);
    }
    const slugs = refs.filter((ref) => !ids.has(ref));
    const rows = await db
      .select({ id: schema.channel.id, slug: schema.channel.slug })
      .from(schema.channel)
      .where(
        sql`${schema.channel.environment_id} = ${environmentId} and (
          ${ids.size > 0 ? inArray(schema.channel.id, [...ids.values()]) : sql`false`}
          or ${slugs.length > 0 ? inArray(schema.channel.slug, slugs) : sql`false`})`,
      );
    const byId = new Set(rows.map((row) => row.id));
    const bySlug = new Map(rows.map((row) => [row.slug, row.id]));
    for (const ref of refs) {
      const id = ids.get(ref);
      if (id !== undefined && byId.has(id)) out.set(ref, id);
      const slugged = bySlug.get(ref);
      if (slugged !== undefined) out.set(ref, slugged);
    }
    return out;
  }

  async locales(environmentId: string): Promise<{ id: string; locales: string[] }[]> {
    const found = await db.execute<{ id: string; locales: string[] }>(sql`
      select c.id, array_remove(array[c.default_locale] || coalesce(array_agg(cl.locale
        order by cl.sort_order, cl.locale) filter (where cl.locale <> c.default_locale), '{}'),
        null) as locales
      from channel c left join channel_locale cl on cl.channel_id = c.id
      where c.environment_id = ${environmentId} and c.status <> 'deleting'
      group by c.id, c.default_locale
      order by c.id`);
    return found.rows.map((row) => ({ id: row.id, locales: row.locales }));
  }
}
