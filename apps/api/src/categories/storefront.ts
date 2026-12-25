import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type storefrontCategoryBreadcrumbs,
  type storefrontCategoryGet,
  type storefrontCategoryProducts,
  type storefrontCategoryTree,
  storefrontAttributeList,
  type StorefrontCategory,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { invoke } from '../gateway/invoke.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { resolveChannel } from '../products/list-sql.js';
import { strategyOrder, type ListingStrategy } from './listing.js';
import { categorySet, effectiveSort } from './membership.handlers.js';
import { CATEGORY_ROUTE_PREFIX } from './ports.js';
import type { CategoryRow } from './tree.js';

// F08 §9.5 storefront category operations (slice F08.5).

const cat = (id: string) => encodePublicId('cat', id);
const notFound = () => new ApiError({ code: 'NOT_FOUND' });

type Facet = Record<string, unknown>;
type FacetConfig = { mode: 'inherit' | 'extend' | 'replace'; facets: Facet[]; hidden: string[] };

/**
 * The facets of a category after inheritance (§5.1.1, BR-F08-16): from the root down, `inherit`
 * keeps what the parent had, `extend` adds its own, `replace` starts over; `hidden` takes facets
 * out at that level and below.
 */
export function effectiveFacets(chain: readonly { facet_config: FacetConfig }[]): {
  facets: Facet[];
  hidden: string[];
} {
  let facets: Facet[] = [];
  let hidden: string[] = [];
  for (const { facet_config: config } of chain) {
    if (config.mode === 'replace') {
      facets = [...config.facets];
      hidden = [];
    } else if (config.mode === 'extend') {
      const own = new Set(config.facets.map((facet) => String(facet['attribute'])));
      facets = [
        ...facets.filter((facet) => !own.has(String(facet['attribute']))),
        ...config.facets,
      ];
    }
    hidden = [...new Set([...hidden, ...config.hidden])];
    facets = facets.filter((facet) => !hidden.includes(String(facet['attribute'])));
  }
  return { facets, hidden };
}

type Texts = Map<string, { name: string | null; slug: string | null; slug_path: string | null }>;

export function storefrontCategoryHandlers(handlers: OperationHandlers) {
  /** Visible = the category and every ancestor are visible (BR-F08-02). */
  const visible = (alias: string) =>
    sql.raw(
      `not exists (select 1 from category a where a.environment_id = ${alias}.environment_id
       and ${alias}.path like a.path || '%' and a.is_visible = false)`,
    );

  async function texts(environmentId: string, ids: readonly string[], locale: string | undefined) {
    const out: Texts = new Map();
    if (ids.length === 0 || locale === undefined) return out;
    const rows = await db.execute<{
      category_id: string;
      name: string | null;
      slug: string | null;
      slug_path: string | null;
    }>(sql`
      select category_id, name, slug, slug_path from category_translation
      where environment_id = ${environmentId} and locale = ${locale} and status = 'published'
        and category_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
    for (const row of rows.rows) out.set(row.category_id, row);
    return out;
  }

  const urlPath = (row: CategoryRow, t: Texts) =>
    `${CATEGORY_ROUTE_PREFIX}${t.get(row.id)?.slug_path ?? row.slug_path}`;

  async function resolve(
    environmentId: string,
    input: { id?: string | undefined; slug?: string | undefined; slug_path?: string | undefined },
    locale: string | undefined,
  ): Promise<{ row: CategoryRow; viaDefaultPath: boolean }> {
    let where;
    let viaDefaultPath = false;
    if (input.id !== undefined) {
      const raw = decodePublicId('cat', input.id);
      if (raw === undefined) throw notFound();
      where = sql`c.id = ${raw}`;
    } else if (input.slug !== undefined) {
      where = sql`c.slug = ${input.slug}`;
    } else {
      const wanted = (input.slug_path ?? '').replace(/^\/+|\/+$/g, '');
      const localized =
        locale === undefined
          ? []
          : (
              await db.execute<{ category_id: string }>(sql`
                select category_id from category_translation
                where environment_id = ${environmentId} and locale = ${locale}
                  and status = 'published' and slug_path = ${wanted}`)
            ).rows;
      if (localized[0]) where = sql`c.id = ${localized[0].category_id}`;
      else {
        where = sql`c.slug_path = ${wanted}`;
        viaDefaultPath = true;
      }
    }
    const rows = await db.execute<CategoryRow>(sql`
      select c.* from category c
      where c.environment_id = ${environmentId} and ${where} and ${visible('c')} limit 1`);
    const row = rows.rows[0];
    if (!row) throw notFound();
    return { row, viaDefaultPath };
  }

  async function chainOf(environmentId: string, row: CategoryRow) {
    const ids = row.path.split('/').filter((part) => part !== '');
    const rows = await db.execute<CategoryRow>(sql`
      select * from category where environment_id = ${environmentId}
        and id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
    const byId = new Map(rows.rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const found = byId.get(id);
      return found ? [found] : [];
    });
  }

  function cache(context: OperationContext, ids: readonly string[]) {
    context.cache?.tag('list:category', ...ids.map((id) => cat(id))).maxAge(60);
  }

  /**
   * B1A.3: names each attribute facet by slug, as `storefront_product.facets` takes it, through
   * F06 `storefront_attribute.list`; facets of attributes not visible and filterable in the
   * storefront are left out, since the storefront cannot filter on them.
   */
  async function storefrontFacets(
    effective: { facets: Facet[]; hidden: string[] },
    input: { channel?: string | undefined; locale?: string | undefined },
    context: OperationContext,
  ): Promise<{ facets: Facet[]; hidden: string[] }> {
    // A facet names its attribute by public id or by slug (§5.1.1, rules.ts).
    const refs = [
      ...new Set(
        effective.facets.flatMap((facet) =>
          facet['type'] === 'attribute' && typeof facet['attribute'] === 'string'
            ? [facet['attribute']]
            : [],
        ),
      ),
    ];
    if (refs.length === 0) return effective;
    const ids = refs.filter((ref) => decodePublicId('atr', ref) !== undefined);
    const byslug = refs.filter((ref) => decodePublicId('atr', ref) === undefined);
    const slugs = new Map<string, string>();
    const scope = {
      ...(input.channel === undefined ? {} : { channel: input.channel }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    };
    for (const filter of [
      ...(ids.length > 0 ? [{ ids, filterable: true }] : []),
      ...(byslug.length > 0 ? [{ slugs: byslug, filterable: true }] : []),
    ]) {
      const found = await invoke(
        handlers,
        storefrontAttributeList,
        { ...scope, filter, first: 100 },
        context,
      );
      for (const item of found.items) {
        slugs.set(item.id, item.slug);
        slugs.set(item.slug, item.slug);
      }
    }
    return {
      facets: effective.facets.flatMap((facet) => {
        if (facet['type'] !== 'attribute') return [facet];
        const slug = slugs.get(String(facet['attribute']));
        return slug === undefined ? [] : [{ ...facet, attribute_slug: slug }];
      }),
      hidden: effective.hidden,
    };
  }

  const get: OperationHandler<typeof storefrontCategoryGet> = async (input, context) => {
    const environment = environmentOf(context);
    const { row, viaDefaultPath } = await resolve(environment.id, input, input.locale);
    const chain = await chainOf(environment.id, row);
    const kids = (
      await db.execute<CategoryRow>(sql`
        select c.* from category c
        where c.environment_id = ${environment.id} and c.parent_id = ${row.id}
          and c.is_visible order by c.sort_order, c.id`)
    ).rows;
    const t = await texts(
      environment.id,
      [...chain.map((r) => r.id), ...kids.map((r) => r.id)],
      input.locale,
    );
    const nameOf = (r: CategoryRow) => t.get(r.id)?.name ?? r.name;
    const slugOf = (r: CategoryRow) => t.get(r.id)?.slug ?? r.slug;
    const crumb = (r: CategoryRow) => ({
      id: cat(r.id),
      name: nameOf(r),
      slug: slugOf(r),
      url_path: urlPath(r, t),
    });
    const breadcrumbs = chain.slice(0, -1).map(crumb);
    const own = t.get(row.id);
    const ownUrl = urlPath(row, t);
    const parent = chain.length > 1 ? chain[chain.length - 2] : undefined;
    const sort = await effectiveSort(environment.id, row.path);
    const translated = locale_description(
      row,
      await ownTranslation(environment.id, row.id, input.locale),
    );
    const result: StorefrontCategory = {
      id: cat(row.id),
      name: nameOf(row),
      slug: slugOf(row),
      slug_path: own?.slug_path ?? row.slug_path,
      url_path: ownUrl,
      canonical_url_path:
        viaDefaultPath && own?.slug_path && own.slug_path !== row.slug_path ? ownUrl : null,
      description: translated.description,
      depth: row.depth,
      parent: parent ? { id: cat(parent.id), name: nameOf(parent), slug: slugOf(parent) } : null,
      breadcrumbs,
      children: kids.map(crumb),
      seo: {
        title: translated.seo_title,
        description: translated.seo_description,
        canonical_url: row.canonical_url,
        noindex: row.noindex,
      },
      structured_data: {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [...breadcrumbs, crumb(row)].map((item, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: item.name,
          item: item.url_path,
        })),
        ...(row.structured_data_overrides ?? {}),
      },
      effective_default_sort: sort,
      facets: await storefrontFacets(effectiveFacets(chain), input, context),
      layout_key: row.layout_key,
      metadata: row.metadata,
    };
    cache(
      context,
      chain.map((r) => r.id),
    );
    return result;
  };

  const tree: OperationHandler<typeof storefrontCategoryTree> = async (input, context) => {
    const environment = environmentOf(context);
    let rootRow: CategoryRow | undefined;
    if (input.root !== undefined) {
      const raw = decodePublicId('cat', input.root);
      rootRow = (
        await resolve(
          environment.id,
          raw === undefined ? { slug: input.root } : { id: input.root },
          input.locale,
        )
      ).row;
    }
    const maxDepth = input.max_depth ?? 3;
    const baseDepth = rootRow ? rootRow.depth + 1 : 0;
    const rows = (
      await db.execute<CategoryRow>(sql`
        select c.* from category c
        where c.environment_id = ${environment.id} and ${visible('c')}
          ${rootRow ? sql`and c.path like ${`${rootRow.path}%`} and c.id <> ${rootRow.id}` : sql``}
          and c.depth < ${baseDepth + maxDepth}
        order by c.depth, c.sort_order, c.id limit 2000`)
    ).rows;
    const t = await texts(
      environment.id,
      rows.map((r) => r.id),
      input.locale,
    );
    type Node = {
      id: string;
      name: string;
      slug: string;
      url_path: string;
      product_count?: number;
      noindex?: boolean;
      canonical_url?: string;
      children: Node[];
    };
    const nodes = new Map<string, Node>();
    const roots: Node[] = [];
    for (const r of rows) {
      const node: Node = {
        id: cat(r.id),
        name: t.get(r.id)?.name ?? r.name,
        slug: t.get(r.id)?.slug ?? r.slug,
        url_path: urlPath(r, t),
        ...(input.with_counts ? { product_count: r.product_count_total } : {}),
        ...(r.noindex ? { noindex: true } : {}),
        ...(r.canonical_url ? { canonical_url: r.canonical_url } : {}),
        children: [],
      };
      nodes.set(r.id, node);
      const parent = r.parent_id === null ? undefined : nodes.get(r.parent_id);
      if (parent) parent.children.push(node);
      else if (r.depth === baseDepth) roots.push(node);
    }
    cache(context, rows.map((r) => r.id).slice(0, 50));
    return { items: roots };
  };

  const breadcrumbs: OperationHandler<typeof storefrontCategoryBreadcrumbs> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const { row } = await resolve(environment.id, input, input.locale);
    const chain = await chainOf(environment.id, row);
    const t = await texts(
      environment.id,
      chain.map((r) => r.id),
      input.locale,
    );
    cache(
      context,
      chain.map((r) => r.id),
    );
    return {
      items: chain.map((r) => ({
        id: cat(r.id),
        name: t.get(r.id)?.name ?? r.name,
        slug: t.get(r.id)?.slug ?? r.slug,
        url_path: urlPath(r, t),
      })),
    };
  };

  const products: OperationHandler<typeof storefrontCategoryProducts> = async (input, context) => {
    const environment = environmentOf(context);
    const raw = decodePublicId('cat', input.category);
    const { row } = await resolve(
      environment.id,
      raw === undefined ? { slug: input.category } : { id: input.category },
      input.locale,
    );
    if (input.channel === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await resolveChannel(environment.id, input.channel, 'channel');
    const strategy = input.sort ?? 'default';
    const effective: ListingStrategy =
      strategy === 'default' ? await effectiveSort(environment.id, row.path) : strategy;
    const cursorQuery = {
      op: 'storefront_category.products',
      filter: { id: row.id, descendants: input.include_descendants ?? true },
      search: undefined,
      channel: channel.id,
      sort: [{ field: strategy, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const cats = categorySet(environment.id, row.path, input.include_descendants ?? true);
    const pinOrder = strategy === 'default' ? sql`pin.position asc nulls last,` : sql``;
    const ids = await db.execute<{ id: string }>(sql`
      select p.id from product p
      join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channel.id}
      left join category_product_pin pin on pin.product_id = p.id and pin.category_id = ${row.id}
      where p.environment_id = ${environment.id} and p.deleted_at is null and p.status = 'active'
        and l.is_visible_cached and l.visible_in_listings
        and (p.primary_category_id in ${cats}
             or exists (select 1 from product_category pc
                        where pc.product_id = p.id and pc.category_id in ${cats}))
      order by ${pinOrder} ${strategyOrder(effective, channel.id)}
      limit ${input.first + 1} offset ${offset}`);
    const page = ids.rows.slice(0, input.first).map((r) => r.id);
    const list = handlers.get('storefront_product.list');
    if (!list) throw new Error('storefront_product.list has no handler');
    const publicIds = page.map((id) => encodePublicId('prd', id));
    const cards =
      page.length === 0
        ? { items: [] as { id: string }[] }
        : ((await list(
            {
              channel: input.channel,
              locale: input.locale,
              first: Math.max(1, page.length),
              filter: { ids: publicIds },
            },
            context,
          )) as { items: { id: string }[] });
    const byId = new Map(cards.items.map((item) => [item.id, item]));
    const items = publicIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    cache(context, [row.id]);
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

  return { get, tree, breadcrumbs, products };
}

async function ownTranslation(
  environmentId: string,
  categoryId: string,
  locale: string | undefined,
) {
  if (locale === undefined) return undefined;
  const rows = await db.execute<{
    description: Record<string, unknown> | null;
    seo_title: string | null;
    seo_description: string | null;
  }>(sql`
    select description, seo_title, seo_description from category_translation
    where environment_id = ${environmentId} and category_id = ${categoryId}
      and locale = ${locale} and status = 'published'`);
  return rows.rows[0];
}

function locale_description(
  row: CategoryRow,
  translation:
    | {
        description: Record<string, unknown> | null;
        seo_title: string | null;
        seo_description: string | null;
      }
    | undefined,
) {
  return {
    description: translation?.description ?? row.description,
    seo_title: translation?.seo_title ?? row.seo_title,
    seo_description: translation?.seo_description ?? row.seo_description,
  };
}
