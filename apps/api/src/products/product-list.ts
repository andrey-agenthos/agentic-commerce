import { collectionFilter, tagFilter } from '../collections/catalog-filter.js';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  FILTER_OPS,
  PRODUCT_RESTORE_DAYS,
  ProductCatalogFilterSchema,
  resolveList,
  type ListSpec,
  type ProductCatalogFilter,
  type ProductListItem,
  type productList,
} from '@commerce/contracts';
import { db, inArray, schema, sql, type SQL } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { lookupAssetFacts } from '../media/index.js';
import { availabilityOf, money } from './listing-present.js';
import {
  channelGuard,
  likeEscape,
  parseCatalogFilter,
  predicateSql,
  type FilterMap,
} from './list-sql.js';
import type { ProductDependencies } from './ports.js';
import { environmentOf } from './support.js';

const SET = ['eq', 'neq', 'in', 'nin'] as const;
const NULLABLE_SET = [...SET, 'is_null'] as const;

const PRODUCT_FILTERS: NonNullable<ListSpec['filters']> = {
  status: SET,
  product_type: SET,
  kind: SET,
  brand: NULLABLE_SET,
  primary_category: NULLABLE_SET,
  name: FILTER_OPS.text,
  slug: FILTER_OPS.text,
  variants_count: FILTER_OPS.number,
  missing_required_count: FILTER_OPS.number,
  external_reference: [...FILTER_OPS.text, 'is_null'],
};

/** Live variants of the listed product; in the trash view, those deleted together with it. */
const LIVE_VARIANT = (alias: string, product: string) =>
  sql.raw(
    `(${alias}.deleted_at is null or (${product}.deleted_at is not null and ${alias}.deleted_at >= ${product}.deleted_at))`,
  );
const VARIANTS_COUNT = sql`(select count(*)::int from product_variant vc where vc.product_id = p.id and ${LIVE_VARIANT('vc', 'p')})`;

const FIELDS: FilterMap = {
  id: { column: sql`p.id`, kind: 'ref', prefix: 'prd' },
  status: { column: sql`p.status`, kind: 'text' },
  product_type: { column: sql`p.product_type_id`, kind: 'ref', prefix: 'pty' },
  kind: { column: sql`pt.kind`, kind: 'text' },
  brand: { column: sql`p.brand_id`, kind: 'ref', prefix: 'brd' },
  primary_category: { column: sql`p.primary_category_id`, kind: 'ref', prefix: 'cat' },
  name: { column: sql`p.name`, kind: 'text' },
  slug: { column: sql`p.slug`, kind: 'text' },
  variants_count: { column: VARIANTS_COUNT, kind: 'number' },
  missing_required_count: { column: sql`p.missing_required_count`, kind: 'number' },
  external_reference: { column: sql`p.external_reference`, kind: 'text' },
  created_at: { column: sql`p.created_at`, kind: 'time' },
  updated_at: { column: sql`p.updated_at`, kind: 'time' },
};

const SORTABLE = [
  'name',
  'created_at',
  'updated_at',
  'status',
  'price',
  'product_type',
  'brand',
  'rating',
  'variants_count',
  'rank',
] as const;

const iso = (value: Date | string) => new Date(value).toISOString();
const optionalId = (prefix: string, uuid: string | null) =>
  uuid === null ? null : encodePublicId(prefix, uuid);
const decimal = (value: string | null): string | null =>
  value === null ? null : Number(value).toString();

const refusal = (field: string, reason: string) =>
  new ApiError({ code: 'INVALID', field, details: { reason } });

/** The score of `search` for a product: exact identifier hits first, then name closeness (§9.2.1). */
export function rankSql(search: string): SQL {
  const lowered = search.toLowerCase();
  const exact = lowered.replace(/[\s-]/g, '');
  const prefix = `${likeEscape(lowered)}%`;
  return sql`round((greatest(
      similarity(p.name, ${search})::float8,
      case when lower(p.name) = ${lowered} then 1.0::float8 else 0::float8 end,
      case when lower(p.name) like ${prefix} then 0.9::float8 else 0::float8 end,
      case when lower(p.name) like ${`%${likeEscape(lowered)}%`} then 0.6 else 0 end,
      case when lower(p.slug) like ${prefix} then 0.5 else 0 end,
      case when lower(p.external_reference) like ${prefix} then 0.8 else 0 end,
      case when exists (select 1 from product_variant sv where sv.product_id = p.id
          and ${LIVE_VARIANT('sv', 'p')}
          and (lower(sv.sku::text) = ${lowered} or sv.gtin = ${exact} or sv.isbn = ${exact.toUpperCase()}
               or lower(sv.mpn) = ${lowered})) then 1.0
        when exists (select 1 from product_variant sv where sv.product_id = p.id
          and ${LIVE_VARIANT('sv', 'p')} and sv.sku::text ilike ${prefix}) then 0.7
        else 0 end
    ) + p.search_boost::float8 / 100)::numeric, 4)`;
}

/**
 * Where `search` matches: name (substring, then trigram), slug, SKU, GTIN/ISBN/MPN, external
 * reference. One branch per source, so each can use its own index.
 */
function searchSql(search: string, trash: boolean): SQL {
  const lowered = search.toLowerCase();
  const prefix = `${likeEscape(lowered)}%`;
  const exact = lowered.replace(/[\s-]/g, '');
  return sql`p.id in (
    select s.id from product s where s.name ilike ${`%${likeEscape(search)}%`}
    union select s.id from product s where s.name % ${search}
    union select s.id from product s where s.slug ilike ${prefix}
    union select s.id from product s where s.external_reference ilike ${prefix}
    union select sv.product_id from product_variant sv
      where ${trash ? sql`true` : sql`sv.deleted_at is null`}
        and (sv.sku::text ilike ${prefix} or sv.gtin = ${exact} or sv.isbn = ${exact.toUpperCase()}
             or sv.mpn ilike ${prefix})
  )`;
}

type Row = typeof schema.product.$inferSelect;
type TypeRow = typeof schema.productType.$inferSelect;

export function productListHandlers(deps: ProductDependencies) {
  /** The conditions of `catalog_filter` (§9.2.1), each an SQL boolean over the product `p`. */
  async function catalogConditions(
    filter: ProductCatalogFilter,
    context: OperationContext,
    guard: ReturnType<typeof channelGuard>,
    now: Date,
  ): Promise<SQL[]> {
    const environmentId = environmentOf(context).id;
    const conditions: SQL[] = [];

    if (filter.stock_status !== undefined) {
      throw refusal('catalog_filter.stock_status', 'filter_unavailable');
    }
    // F08 owns collection and tag membership (`collections/catalog-filter.ts`).
    if (filter.collections !== undefined && filter.collections.length > 0) {
      conditions.push((await collectionFilter(environmentId, filter.collections)) ?? sql`false`);
    }
    if (filter.tags !== undefined && filter.tags.ids.length > 0) {
      conditions.push(
        (await tagFilter(environmentId, filter.tags.ids, filter.tags.match)) ?? sql`false`,
      );
    }

    if (filter.categories) {
      const ids = filter.categories.ids.map((value, index) => {
        const id = decodePublicId('cat', value);
        if (id === undefined)
          throw refusal(`catalog_filter.categories.ids[${index}]`, 'invalid_reference');
        return id;
      });
      const all = filter.categories.include_descendants
        ? await deps.categories.descendants(ids)
        : ids;
      const list = sql.join(
        all.map((id) => sql`${id}`),
        sql`, `,
      );
      const primary = sql`p.primary_category_id in (${list})`;
      const additional =
        filter.categories.match === 'primary_or_additional'
          ? deps.categories.additionalMembership(sql`p.id`, all)
          : null;
      conditions.push(additional ? sql`(${primary} or ${additional})` : primary);
    }
    if (filter.has_category !== undefined) {
      conditions.push(
        filter.has_category
          ? sql`p.primary_category_id is not null`
          : sql`p.primary_category_id is null`,
      );
    }

    if (filter.channel_availability) {
      const channel = await guard.resolve(
        environmentId,
        filter.channel_availability.channel,
        'catalog_filter.channel_availability.channel',
      );
      const listing = (where: SQL) =>
        sql`exists (select 1 from product_channel_listing c where c.product_id = p.id and c.channel_id = ${channel.id} and ${where})`;
      const states: Record<string, SQL> = {
        not_listed: sql`not exists (select 1 from product_channel_listing c where c.product_id = p.id and c.channel_id = ${channel.id})`,
        available: listing(
          sql`c.is_visible_cached and c.available_for_purchase_at is not null and c.available_for_purchase_at <= ${now}`,
        ),
        coming_soon: listing(
          sql`c.is_visible_cached and (c.available_for_purchase_at is null or c.available_for_purchase_at > ${now})`,
        ),
        scheduled: listing(
          sql`not c.is_visible_cached and c.is_published and c.published_at is not null and c.published_at > ${now}`,
        ),
        hidden: listing(
          sql`not c.is_visible_cached and not (c.is_published and c.published_at is not null and c.published_at > ${now})`,
        ),
      };
      conditions.push(
        sql`(${sql.join(
          filter.channel_availability.state.map((state) => states[state] as SQL),
          sql` or `,
        )})`,
      );
    }

    if (filter.price) {
      const channel = await guard.resolve(
        environmentId,
        filter.price.channel,
        'catalog_filter.price.channel',
      );
      const [low, high] =
        filter.price.kind === 'base'
          ? [sql`c.price_min_amount`, sql`c.price_max_amount`]
          : [sql`c.discounted_price_min_amount`, sql`c.discounted_price_max_amount`];
      const bounds: SQL[] = [];
      // A product matches when its price range reaches into the asked range.
      if (filter.price.gte !== undefined) bounds.push(sql`${high} >= ${filter.price.gte}`);
      if (filter.price.lte !== undefined) bounds.push(sql`${low} <= ${filter.price.lte}`);
      conditions.push(
        sql`exists (select 1 from product_channel_listing c where c.product_id = p.id and c.channel_id = ${channel.id} and ${low} is not null and ${sql.join([sql`true`, ...bounds], sql` and `)})`,
      );
    }
    if (filter.on_sale) {
      const channel = await guard.resolve(
        environmentId,
        filter.on_sale.channel,
        'catalog_filter.on_sale.channel',
      );
      const on = sql`exists (select 1 from product_channel_listing c where c.product_id = p.id and c.channel_id = ${channel.id} and c.is_on_sale_cached)`;
      conditions.push(filter.on_sale.value ? on : sql`(not ${on})`);
    }

    if (filter.attributes && filter.attributes.length > 0) {
      const matching = deps.attributeFilters.matching('product', sql`p.id`, filter.attributes);
      conditions.push(matching ?? sql`false`);
    }

    for (const missing of filter.missing ?? []) {
      if (missing === 'primary_category') conditions.push(sql`p.primary_category_id is null`);
      else if (missing === 'media') {
        conditions.push(
          sql`not exists (select 1 from product_media pm where pm.product_id = p.id)`,
        );
      } else if (missing === 'seo_description') {
        conditions.push(sql`coalesce(p.seo_description, '') = ''`);
      } else if (missing === 'description') {
        conditions.push(sql`coalesce(p.description_plaintext, '') = ''`);
      } else if (missing === 'gtin') {
        conditions.push(
          sql`exists (select 1 from product_variant mv where mv.product_id = p.id and ${LIVE_VARIANT('mv', 'p')} and mv.gtin is null)`,
        );
      } else if (missing === 'required_attributes') {
        conditions.push(
          deps.attributeFilters.missingRequired(sql`p.id`) ?? sql`p.missing_required_count > 0`,
        );
      } else if (missing.startsWith('price:')) {
        const channel = await guard.resolve(
          environmentId,
          missing.slice('price:'.length),
          'catalog_filter.missing',
        );
        conditions.push(
          sql`(exists (select 1 from product_channel_listing c where c.product_id = p.id and c.channel_id = ${channel.id})
            and exists (select 1 from product_variant mv where mv.product_id = p.id and ${LIVE_VARIANT('mv', 'p')}
              and not exists (select 1 from variant_channel_listing l where l.variant_id = mv.id
                and l.channel_id = ${channel.id} and l.price_amount is not null)))`,
        );
      } else {
        const locale = missing.slice('translation:'.length).toLowerCase();
        conditions.push(
          sql`not exists (select 1 from product_translation tr where tr.product_id = p.id
            and lower(tr.locale) = ${locale} and tr.status = 'published' and tr.name is not null)`,
        );
      }
    }

    if (filter.has_variants_with_sku !== undefined) {
      const raw = filter.has_variants_with_sku;
      const pattern = raw.endsWith('*') ? `${likeEscape(raw.slice(0, -1))}%` : likeEscape(raw);
      conditions.push(
        sql`exists (select 1 from product_variant sv where sv.product_id = p.id and ${LIVE_VARIANT('sv', 'p')} and sv.sku::text ilike ${pattern})`,
      );
    }
    if (filter.gtin !== undefined) {
      conditions.push(
        sql`exists (select 1 from product_variant gv where gv.product_id = p.id and ${LIVE_VARIANT('gv', 'p')} and gv.gtin = ${filter.gtin})`,
      );
    }
    return conditions;
  }

  /** The thumbnail asset of each product (BR-F07-43): the `thumbnail` role, else the first gallery image. */
  async function thumbnails(productIds: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (productIds.length === 0) return out;
    const media = await db
      .select({
        product_id: schema.productMedia.product_id,
        asset_id: schema.productMedia.asset_id,
        role: schema.productMedia.role,
      })
      .from(schema.productMedia)
      .where(
        sql`${inArray(schema.productMedia.product_id, [...productIds])} and ${schema.productMedia.role} in ('thumbnail', 'gallery')`,
      )
      .orderBy(schema.productMedia.sort_order, schema.productMedia.id);
    const facts = await lookupAssetFacts([
      ...new Set(media.map((row) => encodePublicId('ast', row.asset_id))),
    ]);
    const usable = (assetId: string) => {
      const fact = facts.get(encodePublicId('ast', assetId));
      return fact !== undefined && !fact.trashed && fact.kind === 'image';
    };
    for (const role of ['thumbnail', 'gallery'] as const) {
      for (const row of media) {
        if (row.role !== role || out.has(row.product_id) || !usable(row.asset_id)) continue;
        out.set(row.product_id, encodePublicId('ast', row.asset_id));
      }
    }
    return out;
  }

  async function present(
    ids: readonly string[],
    options: {
      now: Date;
      locale: string | undefined;
      channelId: string | undefined;
      allowed: ReadonlySet<string> | null;
    },
  ): Promise<ProductListItem[]> {
    if (ids.length === 0) return [];
    const list = [...ids];
    const found = await db
      .select({ product: schema.product, type: schema.productType })
      .from(schema.product)
      .innerJoin(
        schema.productType,
        sql`${schema.productType.id} = ${schema.product.product_type_id}`,
      )
      .where(inArray(schema.product.id, list));
    const byId = new Map<string, { product: Row; type: TypeRow }>(
      found.map((row) => [row.product.id, row]),
    );
    const counts = await db.execute<{ id: string; n: number }>(sql`
      select p.id, ${VARIANTS_COUNT} as n from product p
       where p.id in (${sql.join(
         list.map((id) => sql`${id}`),
         sql`, `,
       )})`);
    const countOf = new Map(counts.rows.map((row) => [row.id, row.n]));
    const defaults = found.flatMap((row) =>
      row.product.default_variant_id === null ? [] : [row.product.default_variant_id],
    );
    const skus =
      defaults.length === 0
        ? []
        : await db
            .select({ id: schema.productVariant.id, sku: schema.productVariant.sku })
            .from(schema.productVariant)
            .where(inArray(schema.productVariant.id, defaults));
    const skuOf = new Map(skus.map((row) => [row.id, row.sku]));

    const listingRows = await db
      .select()
      .from(schema.productChannelListing)
      .where(inArray(schema.productChannelListing.product_id, list))
      .orderBy(schema.productChannelListing.created_at, schema.productChannelListing.id);
    const listings = listingRows.filter(
      (row) =>
        (options.channelId === undefined || row.channel_id === options.channelId) &&
        (options.allowed === null || options.allowed.has(row.channel_id)),
    );
    const currencies = [...new Set(listings.map((row) => row.currency))];
    const decimals = new Map(
      currencies.length === 0
        ? []
        : (
            await db
              .select({ code: schema.currency.code, decimals: schema.currency.decimals })
              .from(schema.currency)
              .where(inArray(schema.currency.code, currencies))
          ).map((row) => [row.code, row.decimals]),
    );
    const images = await thumbnails(list);

    const names = new Map<string, string>();
    if (options.locale !== undefined) {
      const translated = await db
        .select({
          product_id: schema.productTranslation.product_id,
          name: schema.productTranslation.name,
        })
        .from(schema.productTranslation)
        .where(
          sql`${inArray(schema.productTranslation.product_id, list)} and lower(${schema.productTranslation.locale}) = ${options.locale.toLowerCase()} and ${schema.productTranslation.status} = 'published' and ${schema.productTranslation.name} is not null`,
        );
      for (const row of translated) if (row.name !== null) names.set(row.product_id, row.name);
    }

    const items: ProductListItem[] = [];
    for (const id of list) {
      const entry = byId.get(id);
      if (!entry) continue;
      const { product: row, type } = entry;
      items.push({
        id: encodePublicId('prd', row.id),
        name: names.get(row.id) ?? row.name,
        slug: row.slug,
        status: row.status,
        product_type: {
          id: encodePublicId('pty', type.id),
          name: type.name,
          kind: type.kind,
          has_variants: type.has_variants,
        },
        primary_category: optionalId('cat', row.primary_category_id),
        brand: optionalId('brd', row.brand_id),
        thumbnail: images.get(row.id) ?? null,
        variants_count: countOf.get(row.id) ?? 0,
        default_sku:
          row.default_variant_id === null ? null : (skuOf.get(row.default_variant_id) ?? null),
        available_variant_count: row.available_variant_count,
        missing_required_count: row.missing_required_count,
        rating: { average: decimal(row.rating_average), count: row.rating_count },
        external_reference: row.external_reference,
        channels: listings
          .filter((listing) => listing.product_id === row.id)
          .map((listing) => {
            const places = decimals.get(listing.currency) ?? 2;
            return {
              channel: encodePublicId('chn', listing.channel_id),
              is_visible: listing.is_visible_cached,
              availability: availabilityOf(listing, options.now),
              published_at: listing.published_at ? iso(listing.published_at) : null,
              currency: listing.currency,
              price_min: money(listing.price_min_amount, places),
              price_max: money(listing.price_max_amount, places),
              discounted_price_min: money(listing.discounted_price_min_amount, places),
              discounted_price_max: money(listing.discounted_price_max_amount, places),
              is_on_sale: listing.is_on_sale_cached,
            };
          }),
        deleted_at: row.deleted_at ? iso(row.deleted_at) : null,
        purge_after: row.deleted_at
          ? iso(new Date(row.deleted_at.getTime() + PRODUCT_RESTORE_DAYS * 86_400_000))
          : null,
        version: row.version,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
      });
    }
    return items;
  }

  const list: OperationHandler<typeof productList> = async (input, context) => {
    const environment = environmentOf(context);
    const now = deps.now();
    const guard = channelGuard(deps.channels, context);
    const spec: ListSpec = {
      filters: PRODUCT_FILTERS,
      sortable: SORTABLE,
      defaultSort: input.search
        ? [{ field: 'rank', direction: 'desc' }]
        : [{ field: 'created_at', direction: 'desc' }],
    };
    const resolved = resolveList(input, spec);
    const catalog = parseCatalogFilter<ProductCatalogFilter>(
      input.catalog_filter,
      ProductCatalogFilterSchema,
    );
    const sorted = new Set(resolved.sort.map((key) => key.field));
    if (sorted.has('rank') && resolved.search === undefined) {
      throw refusal('sort', 'rank_needs_search');
    }
    const channel = input.channel
      ? await guard.resolve(environment.id, input.channel, 'channel')
      : undefined;
    if (sorted.has('price') && !channel) throw refusal('channel', 'channel_required_for_price');
    const allowed = await guard.allowed();

    const trash = input.include_deleted === true;
    const conditions: SQL[] = [
      sql`p.environment_id = ${environment.id}`,
      trash ? sql`p.deleted_at is not null` : sql`p.deleted_at is null`,
    ];
    if (resolved.filter) conditions.push(predicateSql(resolved.filter, FIELDS, sql`p.metadata`));
    if (catalog) conditions.push(...(await catalogConditions(catalog, context, guard, now)));
    if (resolved.search) conditions.push(searchSql(resolved.search, trash));

    const columns: SortColumns = {
      id: sql`p.id`,
      name: sql`lower(p.name)`,
      created_at: sql`p.created_at`,
      updated_at: sql`p.updated_at`,
      status: sql`p.status`,
      price: sql`sp.discounted_price_min_amount`,
      product_type: sql`lower(pt.name)`,
      brand: sql`p.brand_id`,
      rating: sql`p.rating_average`,
      variants_count: VARIANTS_COUNT,
      rank: resolved.search ? rankSql(resolved.search) : sql`null`,
    };
    const cursorQuery = {
      op: 'product.list',
      filter: {
        filter: input.filter ?? null,
        catalog_filter: input.catalog_filter ?? null,
        include_deleted: trash,
      },
      search: resolved.search,
      channel: input.channel,
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const where = sql.join(conditions, sql` and `);
    const paged = after ? sql`${where} and ${keysetWhere(resolved.sort, after, columns)}` : where;
    const selected = sql.join(
      resolved.sort
        .filter((key) => key.field !== 'id')
        .map((key) => sql`${columns[key.field] as SQL} as ${sql.raw(`"${key.field}"`)}`),
      sql`, `,
    );
    const found = await db.execute<{ id: string } & Record<string, unknown>>(sql`
      select p.id${resolved.sort.length > 1 ? sql`, ${selected}` : sql``}
        from product p
        join product_type pt on pt.id = p.product_type_id
        ${
          sorted.has('price') && channel
            ? sql`left join product_channel_listing sp on sp.product_id = p.id and sp.channel_id = ${channel.id}`
            : sql``
        }
       where ${paged}
       order by ${orderBy(resolved.sort, columns)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);

    const items = await present(
      page.items.map((row) => row.id),
      { now, locale: input.locale, channelId: channel?.id, allowed },
    );
    let total: { total_count: number } | Record<string, never> = {};
    if (resolved.includeTotal) {
      const counted = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from product p
          join product_type pt on pt.id = p.product_type_id
         where ${where}`);
      total = { total_count: counted.rows[0]?.n ?? 0 };
    }
    return { items, page_info: page.page_info, ...total };
  };

  return { list };
}
