import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type storefrontBrandGet,
  type storefrontBrandList,
  type storefrontBrandProducts,
  type storefrontCollectionGet,
  type storefrontCollectionList,
  type storefrontCollectionProducts,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { strategyOrder, type ListingStrategy } from '../categories/listing.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { resolveChannel } from '../products/list-sql.js';
import { listMembers } from './members.js';
import { findCollection, type CollectionRow } from './store.js';

// F08 §9.5 storefront operations of collections and brands (slices F08.8, F08.9, F08.6): only
// what is live in the channel exists; everything else is NOT_FOUND.

const col = (id: string) => encodePublicId('col', id);
const brd = (id: string) => encodePublicId('brd', id);
const ast = (id: string | null) => (id === null ? null : encodePublicId('ast', id));
const notFound = () => new ApiError({ code: 'NOT_FOUND' });
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const LIVE = (alias: string) =>
  sql.raw(`${alias}.is_published
  and (${alias}.published_at is null or ${alias}.published_at <= now())
  and (${alias}.unpublish_at is null or ${alias}.unpublish_at > now())`);

type Translation = {
  name: string | null;
  slug: string | null;
  description: Record<string, unknown> | null;
  seo_title: string | null;
  seo_description: string | null;
  background_alt?: string | null;
};

async function cards(
  handlers: OperationHandlers,
  ids: readonly string[],
  input: { channel?: string | undefined; locale?: string | undefined },
  context: OperationContext,
) {
  const list = handlers.get('storefront_product.list');
  if (!list) throw new Error('storefront_product.list has no handler');
  const publicIds = ids.map((id) => encodePublicId('prd', id));
  if (publicIds.length === 0) return [];
  const result = (await list(
    {
      channel: input.channel,
      locale: input.locale,
      first: Math.max(1, publicIds.length),
      filter: { ids: publicIds },
    },
    context,
  )) as { items: { id: string }[] };
  const byId = new Map(result.items.map((item) => [item.id, item]));
  return publicIds.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

export function storefrontCollectionHandlers(handlers: OperationHandlers) {
  async function translationOf(
    table: 'collection' | 'brand',
    id: string,
    locale: string | undefined,
  ) {
    if (locale === undefined) return undefined;
    const rows = await db.execute<Translation>(sql`
      select name, slug, description, seo_title, seo_description ${table === 'collection' ? sql`, background_alt` : sql``}
      from ${sql.raw(`${table}_translation`)}
      where ${sql.raw(`${table}_id`)} = ${id} and locale = ${locale} and status = 'published'`);
    return rows.rows[0];
  }

  /** The live collection for a channel by id or (localized) slug. */
  async function resolve(
    environmentId: string,
    ref: { id?: string | undefined; slug?: string | undefined },
    channelId: string | undefined,
    locale: string | undefined,
  ): Promise<CollectionRow> {
    let row: CollectionRow | undefined;
    if (ref.id !== undefined) {
      const raw = decodePublicId('col', ref.id);
      if (raw === undefined) throw notFound();
      row = await findCollection(environmentId, ref.id).catch(() => undefined);
    } else if (ref.slug !== undefined) {
      row = await findCollection(environmentId, `slug:${ref.slug}`).catch(() => undefined);
      if (!row && locale !== undefined) {
        const found = await db.execute<{ collection_id: string }>(sql`
          select collection_id from collection_translation
          where environment_id = ${environmentId} and locale = ${locale} and slug = ${ref.slug} and status = 'published'`);
        const id = found.rows[0]?.collection_id;
        if (id) row = await findCollection(environmentId, col(id)).catch(() => undefined);
      }
    }
    if (!row) throw notFound();
    if (channelId === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const live = await db.execute(sql`select 1 from collection_channel_listing l
      where l.collection_id = ${row.id} and l.channel_id = ${channelId} and ${LIVE('l')}`);
    if (live.rows.length === 0) throw notFound();
    return row;
  }

  async function present(row: CollectionRow, locale: string | undefined) {
    const t = await translationOf('collection', row.id, locale);
    return {
      id: col(row.id),
      name: t?.name ?? row.name,
      slug: t?.slug ?? row.slug,
      description: t?.description ?? row.description,
      background_image:
        row.background_asset_id === null
          ? null
          : {
              asset_id: ast(row.background_asset_id) as string,
              alt: t?.background_alt ?? row.background_alt,
            },
      sort_strategy: row.sort_strategy,
      seo: {
        title: t?.seo_title ?? row.seo_title,
        description: t?.seo_description ?? row.seo_description,
        canonical_url: row.canonical_url,
        noindex: row.noindex,
      },
      metadata: row.metadata,
    };
  }

  const get: OperationHandler<typeof storefrontCollectionGet> = async (input, context) => {
    const environment = environmentOf(context);
    if (input.channel === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await resolveChannel(environment.id, input.channel, 'channel');
    const row = await resolve(environment.id, input, channel.id, input.locale);
    return present(row, input.locale);
  };

  const list: OperationHandler<typeof storefrontCollectionList> = async (input, context) => {
    const environment = environmentOf(context);
    if (input.channel === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await resolveChannel(environment.id, input.channel, 'channel');
    const sort = input.sort ?? 'name';
    const cursorQuery = {
      op: 'storefront_collection.list',
      filter: { channel: channel.id },
      search: input.search,
      sort: [{ field: sort, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const search = input.search
      ? sql`and (c.name ilike ${`%${escapeLike(input.search)}%`} or c.slug ilike ${`%${escapeLike(input.search)}%`})`
      : sql``;
    const order =
      sort === 'published_at'
        ? sql`l.published_at desc nulls last, c.id`
        : sql`lower(c.name), c.id`;
    const rows = await db.execute<CollectionRow>(sql`
      select c.* from collection c
      join collection_channel_listing l on l.collection_id = c.id and l.channel_id = ${channel.id} and ${LIVE('l')}
      where c.environment_id = ${environment.id} ${search}
      order by ${order} limit ${input.first + 1} offset ${offset}`);
    const page = rows.rows.slice(0, input.first);
    const items = await Promise.all(
      page.map((row) =>
        present(
          {
            ...row,
            created_at: new Date(row.created_at),
            updated_at: new Date(row.updated_at),
          },
          input.locale,
        ),
      ),
    );
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    return {
      items,
      page_info: {
        has_next_page: rows.rows.length > input.first,
        has_previous_page: offset > 0,
        start_cursor: items.length > 0 ? sign(offset) : null,
        end_cursor: items.length > 0 ? sign(offset + items.length) : null,
      },
    };
  };

  const products: OperationHandler<typeof storefrontCollectionProducts> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    if (input.channel === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await resolveChannel(environment.id, input.channel, 'channel');
    const raw = decodePublicId('col', input.collection);
    const row = await resolve(
      environment.id,
      raw === undefined ? { slug: input.collection } : { id: input.collection },
      channel.id,
      input.locale,
    );
    const strategy = input.sort ?? 'default';
    const cursorQuery = {
      op: 'storefront_collection.products',
      filter: { id: row.id },
      search: undefined,
      channel: channel.id,
      sort: [{ field: strategy, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const members = await listMembers({
      environmentId: environment.id,
      collection: row,
      channelId: channel.id,
      includeExcluded: false,
      strategy: strategy,
      storefront: true,
      limit: input.first + 1,
      offset,
    });
    const page = members.slice(0, input.first).map((member) => member.id);
    const items = await cards(handlers, page, input, context);
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    return {
      items,
      page_info: {
        has_next_page: members.length > input.first,
        has_previous_page: offset > 0,
        start_cursor: items.length > 0 ? sign(offset) : null,
        end_cursor: items.length > 0 ? sign(offset + page.length) : null,
      },
    } as never;
  };

  // ---- brands ------------------------------------------------------------------------------

  type BrandRow = {
    id: string;
    name: string;
    slug: string;
    description: Record<string, unknown> | null;
    logo_asset_id: string | null;
    logo_dark_asset_id: string | null;
    banner_asset_id: string | null;
    website_url: string | null;
    country_of_origin: string | null;
    is_featured: boolean;
    manufacturer_legal_name: string | null;
    manufacturer_address: Record<string, unknown> | null;
    manufacturer_email: string | null;
    manufacturer_contact_url: string | null;
    eu_responsible_person: Record<string, unknown> | null;
    seo_title: string | null;
    seo_description: string | null;
    canonical_url: string | null;
    noindex: boolean;
    product_count: number;
    metadata: Record<string, unknown>;
  };

  /** Products of a brand that are active, visible and listed in the channel. */
  const visibleProducts = (brandId: string, channelId: string) => sql`
    from product p join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channelId}
    where p.brand_id = ${brandId} and p.deleted_at is null and p.status = 'active'
      and l.is_visible_cached and l.visible_in_listings`;

  async function presentBrand(
    row: BrandRow,
    locale: string | undefined,
    channelId: string | undefined,
  ) {
    const t = await translationOf('brand', row.id, locale);
    let count = row.product_count;
    if (channelId !== undefined) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n ${visibleProducts(row.id, channelId)}`,
      );
      count = Number(counted.rows[0]?.n ?? 0);
    }
    return {
      id: brd(row.id),
      name: t?.name ?? row.name,
      slug: t?.slug ?? row.slug,
      description: t?.description ?? row.description,
      logo_asset_id: ast(row.logo_asset_id),
      logo_dark_asset_id: ast(row.logo_dark_asset_id),
      banner_asset_id: ast(row.banner_asset_id),
      website_url: row.website_url,
      country_of_origin: row.country_of_origin,
      is_featured: row.is_featured,
      manufacturer: {
        legal_name: row.manufacturer_legal_name,
        address: row.manufacturer_address,
        email: row.manufacturer_email,
        contact_url: row.manufacturer_contact_url,
      },
      eu_responsible_person: row.eu_responsible_person,
      seo: {
        title: t?.seo_title ?? row.seo_title,
        description: t?.seo_description ?? row.seo_description,
        canonical_url: row.canonical_url,
        noindex: row.noindex,
      },
      product_count: count,
      metadata: row.metadata,
    };
  }

  async function resolveBrand(
    environmentId: string,
    ref: { id?: string | undefined; slug?: string | undefined },
    locale: string | undefined,
  ) {
    let where;
    if (ref.id !== undefined) {
      const raw = decodePublicId('brd', ref.id);
      if (raw === undefined) throw notFound();
      where = sql`b.id = ${raw}`;
    } else {
      where = sql`(b.slug = ${ref.slug ?? ''} or exists (select 1 from brand_translation t where t.brand_id = b.id
        and t.locale = ${locale ?? ''} and t.slug = ${ref.slug ?? ''} and t.status = 'published'))`;
    }
    const rows = await db.execute<BrandRow>(sql`select b.* from brand b
      where b.environment_id = ${environmentId} and b.is_visible and ${where} limit 1`);
    const row = rows.rows[0];
    if (!row) throw notFound();
    return row;
  }

  const brandGet: OperationHandler<typeof storefrontBrandGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = input.channel
      ? await resolveChannel(environment.id, input.channel, 'channel')
      : undefined;
    return presentBrand(
      await resolveBrand(environment.id, input, input.locale),
      input.locale,
      channel?.id,
    );
  };

  const brandList: OperationHandler<typeof storefrontBrandList> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = input.channel
      ? await resolveChannel(environment.id, input.channel, 'channel')
      : undefined;
    if (input.only_with_products === true && !channel)
      throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const sort = input.sort ?? 'name';
    const cursorQuery = {
      op: 'storefront_brand.list',
      filter: {
        channel: channel?.id ?? null,
        featured: input.is_featured ?? null,
        only: input.only_with_products ?? false,
      },
      search: input.search,
      sort: [{ field: sort, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const search = input.search
      ? // B1A.10: accents ignored, "coko" finds "Čoko".
        sql`and (unaccent(b.name) ilike unaccent(${`%${escapeLike(input.search)}%`}) or b.slug ilike ${`%${escapeLike(input.search)}%`})`
      : sql``;
    const withProducts =
      input.only_with_products === true && channel
        ? sql`and exists (select 1 from product p join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channel.id}
            where p.brand_id = b.id and p.deleted_at is null and p.status = 'active'
              and l.is_visible_cached and l.visible_in_listings)`
        : sql``;
    const order =
      sort === 'sort_order' ? sql`b.sort_order, lower(b.name), b.id` : sql`lower(b.name), b.id`;
    const rows = await db.execute<BrandRow>(sql`
      select b.* from brand b
      where b.environment_id = ${environment.id} and b.is_visible
        ${input.is_featured === undefined ? sql`` : sql`and b.is_featured = ${input.is_featured}`}
        ${search} ${withProducts}
      order by ${order} limit ${input.first + 1} offset ${offset}`);
    const items = await Promise.all(
      rows.rows.slice(0, input.first).map((row) => presentBrand(row, input.locale, channel?.id)),
    );
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    return {
      items,
      page_info: {
        has_next_page: rows.rows.length > input.first,
        has_previous_page: offset > 0,
        start_cursor: items.length > 0 ? sign(offset) : null,
        end_cursor: items.length > 0 ? sign(offset + items.length) : null,
      },
    };
  };

  const brandProducts: OperationHandler<typeof storefrontBrandProducts> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    if (input.channel === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await resolveChannel(environment.id, input.channel, 'channel');
    const raw = decodePublicId('brd', input.brand);
    const brand = await resolveBrand(
      environment.id,
      raw === undefined ? { slug: input.brand } : { id: input.brand },
      input.locale,
    );
    const strategy: ListingStrategy = input.sort ?? 'newest';
    const cursorQuery = {
      op: 'storefront_brand.products',
      filter: { id: brand.id },
      search: undefined,
      channel: channel.id,
      sort: [{ field: strategy, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const ids = await db.execute<{ id: string }>(sql`
      select p.id from product p join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channel.id}
      where p.brand_id = ${brand.id} and p.deleted_at is null and p.status = 'active'
        and l.is_visible_cached and l.visible_in_listings
      order by ${strategyOrder(strategy, channel.id)} limit ${input.first + 1} offset ${offset}`);
    const page = ids.rows.slice(0, input.first).map((r) => r.id);
    const items = await cards(handlers, page, input, context);
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    return {
      items,
      page_info: {
        has_next_page: ids.rows.length > input.first,
        has_previous_page: offset > 0,
        start_cursor: items.length > 0 ? sign(offset) : null,
        end_cursor: items.length > 0 ? sign(offset + page.length) : null,
      },
    } as never;
  };

  return { get, list, products, brandGet, brandList, brandProducts };
}
