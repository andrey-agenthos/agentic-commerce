import { encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type {
  StorefrontBrandRef,
  StorefrontCatalogRefs,
  StorefrontCategoryRef,
} from '../products/ports.js';
import { CATEGORY_ROUTE_PREFIX } from './ports.js';

const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * F07's `StorefrontCatalogRefs` port backed by the F08 tables: the primary category and brand of
 * storefront product summaries, localized the way `storefront_category.*` and
 * `storefront_brand.get` localize them (a published translation, else the default text). A
 * category shows only when it and every ancestor are visible (BR-F08-02); a brand only when it
 * is visible.
 */
export class DatabaseStorefrontCatalogRefs implements StorefrontCatalogRefs {
  async categories(
    environmentId: string,
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, StorefrontCategoryRef>> {
    const out = new Map<string, StorefrontCategoryRef>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{ id: string; name: string; slug: string; slug_path: string }>(
      sql`
      select c.id, coalesce(t.name, c.name) as name, coalesce(t.slug, c.slug) as slug,
        coalesce(t.slug_path, c.slug_path) as slug_path
      from category c
      left join category_translation t on t.category_id = c.id
        and lower(t.locale) = ${locale.toLowerCase()} and t.status = 'published'
      where c.environment_id = ${environmentId} and c.id in (${uuids([...new Set(ids)])})
        and not exists (select 1 from category a where a.environment_id = c.environment_id
          and c.path like a.path || '%' and a.is_visible = false)`,
    );
    for (const row of rows.rows) {
      out.set(row.id, {
        id: encodePublicId('cat', row.id),
        name: row.name,
        slug: row.slug,
        url_path: `${CATEGORY_ROUTE_PREFIX}${row.slug_path}`,
      });
    }
    return out;
  }

  async brands(
    environmentId: string,
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, StorefrontBrandRef>> {
    const out = new Map<string, StorefrontBrandRef>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{ id: string; name: string; slug: string }>(sql`
      select b.id, coalesce(t.name, b.name) as name, coalesce(t.slug, b.slug) as slug
      from brand b
      left join brand_translation t on t.brand_id = b.id
        and lower(t.locale) = ${locale.toLowerCase()} and t.status = 'published'
      where b.environment_id = ${environmentId} and b.id in (${uuids([...new Set(ids)])})
        and b.is_visible`);
    for (const row of rows.rows) {
      out.set(row.id, { id: encodePublicId('brd', row.id), name: row.name, slug: row.slug });
    }
    return out;
  }
}
