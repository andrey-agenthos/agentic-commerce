import { db, sql } from '@commerce/db';
import type { SeoProduct, SeoProducts } from '../content/ports.js';
import { sourceHash } from '../translations/source-hash.js';

// What the F21.10 SEO audit reads of products (F07 owns the rows).

type Row = {
  id: string;
  name: string;
  slug: string;
  description: unknown;
  short_description: string | null;
  brand: string | null;
  category: string | null;
  seo_title: string | null;
  seo_description: string | null;
  noindex: boolean;
  canonical_url: string | null;
  og_image_asset_id: string | null;
  channels: string[];
  media: { asset_id: string; alt: string | null; kind: string }[] | null;
  translations:
    | {
        locale: string;
        name: string | null;
        seo_title: string | null;
        seo_description: string | null;
        source_hash: string;
      }[]
    | null;
};
const BATCH = 500;

export class DatabaseSeoProducts implements SeoProducts {
  async published(environmentId: string): Promise<SeoProduct[]> {
    const products: SeoProduct[] = [];
    let after: string | null = null;
    for (;;) {
      const page: { rows: Row[] } = await db.execute<Row>(sql`
        select p.id::text, p.name, p.slug, p.description, p.short_description,
               b.name as brand, c.name as category, p.seo_title, p.seo_description, p.noindex,
               p.canonical_url, p.og_image_asset_id::text,
               (select array_agg(l.channel_id::text) from product_channel_listing l
                 where l.product_id = p.id and l.is_visible_cached) as channels,
               (select jsonb_agg(jsonb_build_object(
                         'asset_id', m.asset_id, 'alt', m.alt, 'kind', a.kind)
                         order by m.sort_order, m.id)
                  from product_media m join asset a on a.id = m.asset_id
                 where m.product_id = p.id and a.deleted_at is null) as media,
               (select jsonb_agg(jsonb_build_object(
                         'locale', t.locale, 'name', t.name, 'seo_title', t.seo_title,
                         'seo_description', t.seo_description, 'source_hash', t.source_hash))
                  from product_translation t where t.product_id = p.id) as translations
          from product p
          left join brand b on b.id = p.brand_id
          left join category c on c.id = p.primary_category_id
         where p.environment_id = ${environmentId}::uuid and p.status = 'active'
           and p.deleted_at is null
           and exists (select 1 from product_channel_listing l
                        where l.product_id = p.id and l.is_visible_cached)
           and ${after === null ? sql`true` : sql`p.id > ${after}::uuid`}
         order by p.id limit ${BATCH}`);
      products.push(...page.rows.map(present));
      const last = page.rows.at(-1);
      if (last === undefined || page.rows.length < BATCH) return products;
      after = last.id;
    }
  }

  async existing(environmentId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const found = await db.execute<{ id: string }>(sql`
      select id::text from product
       where environment_id = ${environmentId}::uuid and deleted_at is null
         and id in (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`);
    return found.rows.map((row) => row.id);
  }
}

function present(row: Row): SeoProduct {
  // The fields a translation follows (translations registry, `product`).
  const hash = sourceHash({
    name: row.name,
    slug: row.slug,
    short_description: row.short_description,
    seo_title: row.seo_title,
    seo_description: row.seo_description,
  });
  const media = row.media ?? [];
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    shortDescription: row.short_description,
    brand: row.brand ?? '',
    category: row.category ?? '',
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    noindex: row.noindex,
    canonicalUrl: row.canonical_url,
    ogImageAssetId: row.og_image_asset_id,
    channels: row.channels,
    images: media
      .filter((item) => item.kind === 'image')
      .map((item) => ({ assetId: item.asset_id, alt: item.alt })),
    videos: media.filter((item) => item.kind === 'external_video').map((item) => item.asset_id),
    translations: (row.translations ?? []).map((item) => ({
      locale: item.locale,
      name: item.name,
      title: item.seo_title,
      description: item.seo_description,
      outdated: item.source_hash !== hash,
    })),
  };
}
