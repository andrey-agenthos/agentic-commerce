import {
  type AssignedAttribute,
  ApiError,
  FILTER_OPS,
  resolveList,
  VariantCatalogFilterSchema,
  type ListSpec,
  type variantList,
} from '@commerce/contracts';
import { db, inArray, schema, sql, type SQL } from '@commerce/db';
import { type z } from 'zod';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  channelGuard,
  likeEscape,
  parseCatalogFilter,
  predicateSql,
  type FilterMap,
} from './list-sql.js';
import { viewerOf } from './listings.js';
import type { ProductDependencies } from './ports.js';
import { loadAssigned, loadListings, presentVariant, type AssignedByOwner } from './present.js';
import { environmentOf, findProduct, typeOf } from './support.js';

type VariantCatalogFilter = z.infer<typeof VariantCatalogFilterSchema>;

const SET = ['eq', 'neq', 'in', 'nin'] as const;

const VARIANT_FILTERS: NonNullable<ListSpec['filters']> = {
  sku: [...FILTER_OPS.text, 'is_null'],
  gtin: [...FILTER_OPS.text, 'is_null'],
  name: [...FILTER_OPS.text, 'is_null'],
  product: SET,
  track_inventory: ['eq'],
  is_preorder: ['eq'],
  sort_order: FILTER_OPS.number,
  external_reference: [...FILTER_OPS.text, 'is_null'],
};

const FIELDS: FilterMap = {
  id: { column: sql`v.id`, kind: 'ref', prefix: 'var' },
  sku: { column: sql`v.sku`, kind: 'text' },
  gtin: { column: sql`v.gtin`, kind: 'text' },
  name: { column: sql`v.name`, kind: 'text' },
  product: { column: sql`v.product_id`, kind: 'ref', prefix: 'prd' },
  track_inventory: { column: sql`v.track_inventory`, kind: 'flag' },
  is_preorder: { column: sql`v.is_preorder`, kind: 'flag' },
  sort_order: { column: sql`v.sort_order`, kind: 'number' },
  external_reference: { column: sql`v.external_reference`, kind: 'text' },
  created_at: { column: sql`v.created_at`, kind: 'time' },
  updated_at: { column: sql`v.updated_at`, kind: 'time' },
};

const SORTABLE = ['sku', 'name', 'sort_order', 'price', 'updated_at'] as const;

const refusal = (field: string, reason: string) =>
  new ApiError({ code: 'INVALID', field, details: { reason } });

export function variantListHandlers(deps: ProductDependencies) {
  /** What the variants of a page hold, read once per product type. */
  async function assignedOf(variantIds: readonly string[]): Promise<AssignedByOwner> {
    if (variantIds.length === 0) return new Map();
    const rows = await db
      .select({ id: schema.productVariant.id, typeId: schema.product.product_type_id })
      .from(schema.productVariant)
      .innerJoin(schema.product, sql`${schema.product.id} = ${schema.productVariant.product_id}`)
      .where(inArray(schema.productVariant.id, [...variantIds]));
    const out = new Map<string, AssignedAttribute[]>();
    for (const typeId of new Set(rows.map((row) => row.typeId))) {
      const found = await loadAssigned(deps.assignments, typeId, {
        variants: rows.filter((row) => row.typeId === typeId).map((row) => row.id),
      });
      for (const [id, attributes] of found) out.set(id, attributes);
    }
    return out;
  }

  async function conditionsOf(
    filter: VariantCatalogFilter,
    context: OperationContext,
    guard: ReturnType<typeof channelGuard>,
    now: Date,
  ): Promise<SQL[]> {
    const environmentId = environmentOf(context).id;
    const conditions: SQL[] = [];
    if (filter.purchasable) {
      const channel = await guard.resolve(
        environmentId,
        filter.purchasable.channel,
        'catalog_filter.purchasable.channel',
      );
      // §8.1 `is_purchasable` in SQL.
      const purchasable = sql`exists (select 1 from product_channel_listing c
        join variant_channel_listing l on l.product_channel_listing_id = c.id
       where c.product_id = v.product_id and c.channel_id = ${channel.id} and l.variant_id = v.id
         and c.is_visible_cached and c.available_for_purchase_at is not null
         and c.available_for_purchase_at <= ${now}
         and l.price_amount is not null and l.is_available_for_purchase
         and not (v.is_open_amount and (l.open_amount_min is null or l.open_amount_max is null)))`;
      conditions.push(filter.purchasable.value ? purchasable : sql`(not ${purchasable})`);
    }
    if (filter.missing_price_in_channel !== undefined) {
      const channel = await guard.resolve(
        environmentId,
        filter.missing_price_in_channel,
        'catalog_filter.missing_price_in_channel',
      );
      conditions.push(
        sql`(exists (select 1 from product_channel_listing c where c.product_id = v.product_id and c.channel_id = ${channel.id})
          and not exists (select 1 from variant_channel_listing l where l.variant_id = v.id
            and l.channel_id = ${channel.id} and l.price_amount is not null))`,
      );
    }
    if (filter.attributes && filter.attributes.length > 0) {
      const matching = deps.attributeFilters.matching('variant', sql`v.id`, filter.attributes);
      conditions.push(matching ?? sql`false`);
    }
    if (filter.skus) {
      conditions.push(
        sql`v.sku in (${sql.join(
          filter.skus.map((sku) => sql`${sku}`),
          sql`, `,
        )})`,
      );
    }
    if (filter.gtins) {
      conditions.push(
        sql`v.gtin in (${sql.join(
          filter.gtins.map((gtin) => sql`${gtin}`),
          sql`, `,
        )})`,
      );
    }
    return conditions;
  }

  const list: OperationHandler<typeof variantList> = async (input, context) => {
    const environment = environmentOf(context);
    const now = deps.now();
    const guard = channelGuard(deps.channels, context);
    const spec: ListSpec = {
      filters: VARIANT_FILTERS,
      sortable: SORTABLE,
      defaultSort: [{ field: 'updated_at', direction: 'desc' }],
    };
    const resolved = resolveList(input, spec);
    const catalog = parseCatalogFilter<VariantCatalogFilter>(
      input.catalog_filter,
      VariantCatalogFilterSchema,
    );
    const sorted = new Set(resolved.sort.map((key) => key.field));
    const channel = input.channel
      ? await guard.resolve(environment.id, input.channel, 'channel')
      : undefined;
    if (sorted.has('price') && !channel) throw refusal('channel', 'channel_required_for_price');
    const allowed = await guard.allowed();
    const parent = input.product
      ? await findProduct(environment.id, input.product, { field: 'product' })
      : undefined;

    const conditions: SQL[] = [
      sql`v.environment_id = ${environment.id}`,
      sql`v.deleted_at is null`,
      sql`p.deleted_at is null`,
    ];
    if (parent) conditions.push(sql`v.product_id = ${parent.id}`);
    if (resolved.filter) conditions.push(predicateSql(resolved.filter, FIELDS, sql`v.metadata`));
    if (catalog) conditions.push(...(await conditionsOf(catalog, context, guard, now)));
    if (resolved.search) {
      const lowered = resolved.search.toLowerCase();
      const prefix = `${likeEscape(lowered)}%`;
      const exact = lowered.replace(/[\s-]/g, '');
      conditions.push(
        sql`(v.sku::text ilike ${prefix} or v.name ilike ${`%${likeEscape(resolved.search)}%`}
          or v.gtin = ${exact} or v.isbn = ${exact.toUpperCase()} or v.mpn ilike ${prefix}
          or v.external_reference ilike ${prefix} or p.name ilike ${`%${likeEscape(resolved.search)}%`})`,
      );
    }

    const columns: SortColumns = {
      id: sql`v.id`,
      sku: sql`lower(v.sku::text)`,
      name: sql`lower(coalesce(v.name, p.name))`,
      sort_order: sql`v.sort_order`,
      price: sql`coalesce(sl.discounted_price_amount, sl.price_amount)`,
      updated_at: sql`v.updated_at`,
    };
    const cursorQuery = {
      op: 'variant.list',
      filter: {
        filter: input.filter ?? null,
        catalog_filter: input.catalog_filter ?? null,
        product: input.product ?? null,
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
      select v.id${resolved.sort.length > 1 ? sql`, ${selected}` : sql``}
        from product_variant v
        join product p on p.id = v.product_id
        ${
          sorted.has('price') && channel
            ? sql`left join variant_channel_listing sl on sl.variant_id = v.id and sl.channel_id = ${channel.id}`
            : sql``
        }
       where ${paged}
       order by ${orderBy(resolved.sort, columns)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);

    const ids = page.items.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.productVariant)
            .where(inArray(schema.productVariant.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const products = new Map<string, { row: schema.ProductRow; type: schema.ProductTypeRow }>();
    const listings = new Map<string, Awaited<ReturnType<typeof loadListings>>>();
    const viewer = viewerOf(context);
    const assigned = await assignedOf(ids);
    const items = [];
    for (const id of ids) {
      const variant = byId.get(id);
      if (!variant) continue;
      let parentOf = products.get(variant.product_id);
      if (!parentOf) {
        const [row] = await db
          .select()
          .from(schema.product)
          .where(sql`${schema.product.id} = ${variant.product_id}`)
          .limit(1);
        const product = row as schema.ProductRow;
        parentOf = { row: product, type: await typeOf(product.product_type_id) };
        products.set(product.id, parentOf);
        const siblings = rows.filter((candidate) => candidate.product_id === product.id);
        const loaded = await loadListings(
          product.id,
          siblings.map((sibling) => sibling.id),
          now,
          viewer,
        );
        const visible = (channelId: string) =>
          (channel === undefined || channelId === channel.id) &&
          (allowed === null || allowed.has(channelId));
        listings.set(product.id, {
          ...loaded,
          productListings: loaded.productListings.filter((row) => visible(row.channel_id)),
          variantListings: loaded.variantListings.filter((row) => visible(row.channel_id)),
        });
      }
      items.push(
        presentVariant(
          variant,
          { product: parentOf.row, type: parentOf.type },
          assigned,
          listings.get(variant.product_id),
        ),
      );
    }
    let total: { total_count: number } | Record<string, never> = {};
    if (resolved.includeTotal) {
      const counted = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from product_variant v join product p on p.id = v.product_id
         where ${where}`);
      total = { total_count: counted.rows[0]?.n ?? 0 };
    }
    return { items, page_info: page.page_info, ...total };
  };

  return { list };
}
