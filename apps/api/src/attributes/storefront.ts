import {
  ApiError,
  StorefrontFacetsInputSchema,
  decodePublicId,
  encodePublicId,
  type storefrontAttributeGet,
  type storefrontAttributeList,
  type storefrontAttributeValueList,
  type storefrontProductFacets,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import { assertStorableText } from '../gateway/storable-text.js';
import { DatabaseAssetDelivery, type ChannelAccess } from '../products/ports.js';
import { uuidArray } from './assignment-store.js';
import { DatabaseAttributeFilters } from './filters.js';
import type { AttributeDependencies } from './ports.js';
import { orderValues, type Translated } from './storefront-order.js';
import { attributeTexts, groupsOf, valueNames } from './storefront-projection.js';
import {
  SAMPLE_SIZE,
  SYSTEM_FACETS,
  booleanFacet,
  buyableSql,
  isSystemFacet,
  rangeFacet,
  resolveFilters,
  systemFacet,
  termFacet,
  visibleAttributes,
  type FacetContext,
  type SystemFacet,
} from './storefront-facets.js';
import { productListTag, resolveStorefrontChannel } from '../storefront/channel.js';
import { environmentOf } from './support.js';

// F06 §9.3 Storefront operations. A channel and its locale come from the request or from the key
// (as for the F07 storefront); only visible products count (F07 definition, BR-F06-39).

type AttributeRow = schema.AttributeRow;
type Channel = { id: string; locale: string };

const FACET_TYPES = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'numeric',
  'date',
  'date_time',
] as const;
const PREDEFINED = ['dropdown', 'multiselect', 'swatch', 'boolean'];
const DEFAULT_MAX_VALUES = 50;

/** An object, or JSON text (a GET query), checked by `parse`. */
export function jsonInput<T>(
  value: unknown,
  field: string,
  parse: (input: unknown) => T,
): T | undefined {
  if (value === undefined) return undefined;
  let raw: unknown = value;
  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value) as unknown;
    } catch {
      throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_json' } });
    }
  }
  // The text was JSON inside JSON, so its escapes were not visible to the gateway's check.
  assertStorableText(raw);
  try {
    return parse(raw);
  } catch {
    throw new ApiError({ code: 'INVALID', field });
  }
}

const encodeCursor = (offset: number) => Buffer.from(String(offset)).toString('base64url');
const decodeCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  const value = Number(Buffer.from(cursor, 'base64url').toString());
  if (!Number.isInteger(value) || value < 0) {
    throw new ApiError({ code: 'INVALID', field: 'after' });
  }
  return value;
};

function page<T>(items: readonly T[], offset: number, first: number) {
  const slice = items.slice(offset, offset + first);
  const next = offset + first < items.length;
  return {
    items: slice,
    page_info: {
      has_next_page: next,
      has_previous_page: offset > 0,
      start_cursor: slice.length > 0 ? encodeCursor(offset) : null,
      end_cursor: next ? encodeCursor(offset + first) : null,
    },
    total_count: items.length,
  };
}

/** The inputs of `storefront_product.facets` that arrive as JSON text in the query. */
const FacetsJsonSchema = StorefrontFacetsInputSchema.pick({
  context: true,
  filter: true,
  facets: true,
  units: true,
});

export function attributeStorefrontHandlers(deps: AttributeDependencies, channels: ChannelAccess) {
  const filters = new DatabaseAttributeFilters();
  const now = () => new Date();

  /** BR-F04-46 and BR-F04-47 through the shared Storefront resolver (F04.15). */
  async function channelOf(
    context: OperationContext,
    ref: string | undefined,
    askedLocale: string | undefined,
  ): Promise<Channel> {
    const channel = await resolveStorefrontChannel(context, {
      channel: ref,
      locale: askedLocale,
      restriction: await channels.allowed(context),
    });
    return { id: channel.id, locale: channel.locale };
  }

  /** `select p.id …` of the products visible and listed in the channel (F07 definition). */
  function visibleProducts(
    environmentId: string,
    channelId: string,
    extra: SQL[] = [],
    columns: SQL = sql`p.id`,
  ): SQL {
    return sql`select ${columns} from product p
      join product_channel_listing c on c.product_id = p.id and c.channel_id = ${channelId}::uuid
      join product_type pt on pt.id = p.product_type_id
      where p.environment_id = ${environmentId}::uuid and p.deleted_at is null and p.status = 'active'
        and c.is_visible_cached and (c.unpublish_at is null or c.unpublish_at > ${now()})
        and c.visible_in_listings ${extra.length === 0 ? sql`` : sql`and ${sql.join(extra, sql` and `)}`}`;
  }

  const infoOf = (
    row: AttributeRow,
    text: { name: string | null; helpText: string | null } | undefined,
    group: { slug: string; name: string } | undefined,
  ) => ({
    id: encodePublicId('atr', row.id),
    slug: row.slug,
    name: text?.name ?? row.name,
    input_type: row.input_type,
    unit: row.unit,
    unit_system: row.unit_system,
    help_text: text?.helpText ?? row.help_text,
    facet_display: row.facet_display,
    group: group ? { slug: group.slug, name: group.name } : null,
    value_sort: row.value_sort,
  });

  async function findAttribute(
    environmentId: string,
    slug: string,
  ): Promise<AttributeRow | undefined> {
    return (await visibleAttributes(environmentId, [slug])).get(slug);
  }

  // -------------------------------------------------------------------------------------------
  // storefront_attribute.list

  const list: OperationHandler<typeof storefrontAttributeList> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await channelOf(context, input.channel, input.locale);
    const filter = jsonInput(input.filter, 'filter', (raw) => {
      const value = raw as Record<string, unknown>;
      return {
        slugs: Array.isArray(value['slugs']) ? (value['slugs'] as string[]) : undefined,
        ids: Array.isArray(value['ids']) ? (value['ids'] as unknown[]) : undefined,
        filterable: typeof value['filterable'] === 'boolean' ? value['filterable'] : undefined,
        in_category: typeof value['in_category'] === 'string' ? value['in_category'] : undefined,
        product_type: typeof value['product_type'] === 'string' ? value['product_type'] : undefined,
      };
    });
    const conditions: SQL[] = [
      sql`a.environment_id = ${environment.id}::uuid`,
      sql`a.attribute_type = 'product_type'`,
      sql`a.visible_in_storefront`,
    ];
    if (filter?.slugs) {
      conditions.push(
        sql`a.slug = any(${sql`array[${sql.join(
          filter.slugs.map((slug) => sql`${slug}`),
          sql`, `,
        )}]::text[]`})`,
      );
    }
    if (filter?.ids) {
      // B1A.3: public ids (`atr_…`); an id that does not decode matches nothing.
      const ids = filter.ids.flatMap((id) => {
        const raw = typeof id === 'string' ? decodePublicId('atr', id) : undefined;
        return raw === undefined ? [] : [raw];
      });
      conditions.push(
        ids.length === 0
          ? sql`false`
          : sql`a.id = any(${sql`array[${sql.join(
              ids.map((id) => sql`${id}`),
              sql`, `,
            )}]::uuid[]`})`,
      );
    }
    if (filter?.filterable !== undefined) {
      conditions.push(sql`a.filterable_in_storefront = ${filter.filterable}`);
    }
    if (filter?.product_type) {
      const typeId = decodePublicId('pty', filter.product_type);
      conditions.push(
        sql`exists (select 1 from product_type pt where pt.environment_id = ${environment.id}::uuid
          and ${typeId ? sql`pt.id = ${typeId}::uuid` : sql`pt.slug = ${filter.product_type}`}
          and (exists (select 1 from product_type_attribute x where x.product_type_id = pt.id and x.attribute_id = a.id)
            or exists (select 1 from product_type_variant_attribute y where y.product_type_id = pt.id and y.attribute_id = a.id)))`,
      );
    }
    if (filter?.in_category) {
      const categoryId = decodePublicId('cat', filter.in_category);
      const products = visibleProducts(environment.id, channel.id, [
        sql`p.primary_category_id in (select k.id from category k join category root
          on k.path like root.path || '%' where ${categoryId ? sql`root.id = ${categoryId}::uuid` : sql`root.slug = ${filter.in_category}`})`,
      ]);
      conditions.push(
        sql`exists (select 1 from product pp where pp.id in (${products}) and
          (exists (select 1 from product_type_attribute x where x.product_type_id = pp.product_type_id and x.attribute_id = a.id)
            or exists (select 1 from product_type_variant_attribute y where y.product_type_id = pp.product_type_id and y.attribute_id = a.id)))`,
      );
    }
    const found = await db.execute<AttributeRow & { group_sort: number | null }>(
      sql`select a.*, g.sort_order as group_sort from attribute a
        left join attribute_group g on g.id = a.attribute_group_id and g.visible_in_storefront
        where ${sql.join(conditions, sql` and `)}
        order by g.sort_order nulls last, lower(a.name), a.id`,
    );
    const ids = found.rows.map((row) => row.id);
    const texts = await attributeTexts(ids, channel.locale);
    const groups = await groupsOf(
      [
        ...new Set(
          found.rows.flatMap((row) => (row.attribute_group_id ? [row.attribute_group_id] : [])),
        ),
      ],
      channel.locale,
    );
    const items = found.rows.map((row) =>
      infoOf(
        row,
        texts.get(row.id),
        row.attribute_group_id ? groups.get(row.attribute_group_id) : undefined,
      ),
    );
    return page(items, decodeCursor(input.after), input.first);
  };

  // -------------------------------------------------------------------------------------------
  // Values with counts

  /** Visible products that hold each value of the attribute, by value id. */
  async function valueCounts(
    environmentId: string,
    channelId: string,
    attributeId: string,
  ): Promise<Map<string, number>> {
    const products = visibleProducts(environmentId, channelId);
    const found = await db.execute<{ id: string; n: number }>(
      sql`select pr.vid as id, count(distinct pr.pid)::int as n from (
          select x.attribute_value_id as vid, x.product_id as pid from product_attribute_value x
            where x.attribute_id = ${attributeId}::uuid and x.product_id in (${products})
          union
          select x.attribute_value_id, pv.product_id from variant_attribute_value x
            join product_variant pv on pv.id = x.variant_id and pv.deleted_at is null
            where x.attribute_id = ${attributeId}::uuid and pv.product_id in (${products})
        ) pr group by pr.vid`,
    );
    return new Map(found.rows.map((row) => [row.id, row.n]));
  }

  async function valuesOf(
    environmentId: string,
    channel: Channel,
    attribute: AttributeRow,
    options: { onlyWithProducts: boolean; search?: string | undefined },
  ) {
    if (!PREDEFINED.includes(attribute.input_type)) return [];
    const rows = await db
      .select()
      .from(schema.attributeValue)
      .where(
        sql`${schema.attributeValue.attribute_id} = ${attribute.id} and ${schema.attributeValue.slug} is not null`,
      );
    const counts = await valueCounts(environmentId, channel.id, attribute.id);
    const names = await valueNames(
      rows.map((row) => row.id),
      channel.locale,
    );
    const delivered = await new DatabaseAssetDelivery().deliver(
      rows.flatMap((row) => (row.swatch_asset_id ? [row.swatch_asset_id] : [])),
    );
    const search = options.search?.toLowerCase();
    const items: Translated<{
      slug: string;
      name: string;
      swatch?: { hex: string | null; image: { url: string } | null };
      product_count: number;
    }>[] = rows
      .filter((row) => {
        const count = counts.get(row.id) ?? 0;
        // Archived values show only while a visible product still holds them (BR-F06-15).
        if (row.is_archived && count === 0) return false;
        if (options.onlyWithProducts && count === 0) return false;
        const name = names.get(row.id) ?? row.name;
        return search === undefined || name.toLowerCase().includes(search);
      })
      .map((row) => {
        const image = row.swatch_asset_id ? delivered.get(row.swatch_asset_id) : undefined;
        return {
          slug: row.slug ?? row.id,
          name: names.get(row.id) ?? row.name,
          ...(attribute.input_type === 'swatch'
            ? { swatch: { hex: row.swatch_hex, image: image ? { url: image.url } : null } }
            : {}),
          product_count: counts.get(row.id) ?? 0,
          sortOrder: row.sort_order,
        };
      });
    return orderValues(items, attribute.value_sort, channel.locale).map((item) => ({
      slug: item.slug,
      name: item.name,
      ...(item.swatch ? { swatch: item.swatch } : {}),
      product_count: item.product_count,
    }));
  }

  const get: OperationHandler<typeof storefrontAttributeGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await channelOf(context, input.channel, input.locale);
    const attribute = await findAttribute(environment.id, input.slug);
    if (!attribute || attribute.attribute_type !== 'product_type') {
      throw new ApiError({ code: 'NOT_FOUND', field: 'slug' });
    }
    const texts = await attributeTexts([attribute.id], channel.locale);
    const groups = await groupsOf(
      attribute.attribute_group_id ? [attribute.attribute_group_id] : [],
      channel.locale,
    );
    const values = (
      await valuesOf(environment.id, channel, attribute, { onlyWithProducts: false })
    ).map((value) => ({
      slug: value.slug,
      name: value.name,
      ...(value.swatch ? { swatch: value.swatch } : {}),
    }));
    return {
      ...infoOf(
        attribute,
        texts.get(attribute.id),
        attribute.attribute_group_id ? groups.get(attribute.attribute_group_id) : undefined,
      ),
      values: input.values_first ? values.slice(0, input.values_first) : values,
    };
  };

  const valueList: OperationHandler<typeof storefrontAttributeValueList> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const channel = await channelOf(context, input.channel, input.locale);
    const attribute = await findAttribute(environment.id, input.attribute);
    if (!attribute) throw new ApiError({ code: 'NOT_FOUND', field: 'attribute' });
    const values = await valuesOf(environment.id, channel, attribute, {
      onlyWithProducts: input.only_with_products,
      search: input.search,
    });
    return page(values, decodeCursor(input.after), input.first);
  };

  // -------------------------------------------------------------------------------------------
  // storefront_product.facets

  const facets: OperationHandler<typeof storefrontProductFacets> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await channelOf(context, input.channel, input.locale);
    const parsed = parseInput(FacetsJsonSchema, {
      context: jsonInput(input.context, 'context', (raw) => raw),
      filter: jsonInput(input.filter, 'filter', (raw) => raw),
      facets: jsonInput(input.facets, 'facets', (raw) => raw),
      units: jsonInput(input.units, 'units', (raw) => raw),
    });
    const at = now();
    const { resolved, ignored } = await resolveFilters(
      environment.id,
      parsed.filter?.attributes ?? [],
      at,
    );

    // The candidates: visible, listed, in the context and matching the system filters.
    const extra: SQL[] = [];
    const ctx = parsed.context;
    if (ctx?.category) {
      const categoryId = decodePublicId('cat', ctx.category);
      const root = categoryId
        ? sql`root.id = ${categoryId}::uuid`
        : sql`root.slug = ${ctx.category}`;
      extra.push(
        ctx.include_descendants === false
          ? sql`p.primary_category_id in (select root.id from category root where ${root})`
          : sql`p.primary_category_id in (select k.id from category k join category root on k.path like root.path || '%' where ${root})`,
      );
    }
    if (ctx?.product_types && ctx.product_types.length > 0) {
      extra.push(
        sql`(pt.slug = any(array[${sql.join(
          ctx.product_types.map((slug) => sql`${slug}`),
          sql`, `,
        )}]::text[])
          or p.product_type_id = any(${uuidArray(ctx.product_types.flatMap((value) => decodePublicId('pty', value) ?? []))}))`,
      );
    }
    if (ctx?.search) {
      extra.push(sql`p.name ilike ${`%${ctx.search.replace(/[\\%_]/g, '\\$&')}%`}`);
    }
    // System filters, kept apart so that each system facet leaves out its own (disjunctive).
    const system: Partial<Record<SystemFacet, SQL[]>> = {};
    const price = parsed.filter?.price;
    if (price?.gte !== undefined || price?.lte !== undefined) {
      system.price = [
        ...(price.gte !== undefined ? [sql`c.discounted_price_max_amount >= ${price.gte}`] : []),
        ...(price.lte !== undefined ? [sql`c.discounted_price_min_amount <= ${price.lte}`] : []),
      ];
    }
    if (parsed.filter?.on_sale !== undefined) {
      system.on_sale = [sql`c.is_on_sale_cached = ${parsed.filter.on_sale}`];
    }
    if (parsed.filter?.in_stock !== undefined) {
      system.in_stock = [parsed.filter.in_stock ? buyableSql(at) : sql`not ${buyableSql(at)}`];
    }
    const systemExcept = (skip?: SystemFacet): SQL[] =>
      SYSTEM_FACETS.filter((key) => key !== skip).flatMap((key) => system[key] ?? []);
    const contextExtra = [...extra];
    extra.push(...systemExcept());
    let candidates = visibleProducts(environment.id, channel.id, extra);
    const candidateCount =
      (await db.execute<{ n: number }>(sql`select count(*)::int as n from (${candidates}) k`))
        .rows[0]?.n ?? 0;
    const approximate = candidateCount > SAMPLE_SIZE;
    if (approximate) {
      candidates = sql`select k.id from (${candidates}) k order by k.id limit ${SAMPLE_SIZE}`;
    }
    const scale = approximate ? candidateCount / SAMPLE_SIZE : 1;

    const facetContext: FacetContext = {
      filters,
      channelId: channel.id,
      locale: channel.locale,
      candidates,
      scale,
      maxValues: Math.min(input.max_values_per_facet ?? DEFAULT_MAX_VALUES, 200),
      resolved,
      unitSystem: input.unit_system,
      units: parsed.units,
    };

    const matching = filters.matching(
      'product',
      sql`s.id`,
      resolved.map((entry) => entry.filter),
      {
        channelId: channel.id,
      },
    );
    const matched =
      (
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from (${candidates}) s where ${matching ?? sql`false`}`,
        )
      ).rows[0]?.n ?? 0;

    // System facets (B1A.2): only when asked for by key in `facets`.
    const asked = (parsed.facets ?? []).filter(isSystemFacet);
    const systemOut: unknown[] = [];
    const allAttributes = matching ?? sql`false`;
    for (const key of asked) {
      const rows = visibleProducts(
        environment.id,
        channel.id,
        [...contextExtra, ...systemExcept(key)],
        sql`p.id, c.id as listing_id`,
      );
      const facet = await systemFacet(
        key,
        sql`select s.id, s.listing_id from (${rows}) s where ${allAttributes}`,
        at,
        key === 'price' && price ? price : null,
      );
      if (facet) systemOut.push(facet);
    }

    // Which attributes get a facet.
    let attributes: AttributeRow[];
    if (parsed.facets) {
      const slugs = parsed.facets.filter((slug) => !isSystemFacet(slug));
      const found = await visibleAttributes(environment.id, slugs);
      attributes = [];
      for (const slug of slugs) {
        const row = found.get(slug);
        if (!row) ignored.push({ slug, reason: 'unknown_attribute' });
        else if (!row.filterable_in_storefront) ignored.push({ slug, reason: 'not_filterable' });
        else attributes.push(row);
      }
    } else {
      const found = await db.execute<AttributeRow>(
        sql`select a.* from attribute a
          left join attribute_group g on g.id = a.attribute_group_id and g.visible_in_storefront
          where a.environment_id = ${environment.id}::uuid and a.attribute_type = 'product_type'
            and a.visible_in_storefront and a.filterable_in_storefront
            and a.input_type = any(${sql`array[${sql.join(
              FACET_TYPES.map((t) => sql`${t}`),
              sql`, `,
            )}]::text[]`})
          order by g.sort_order nulls last, lower(a.name), a.id`,
      );
      attributes = found.rows;
    }
    const texts = await attributeTexts(
      attributes.map((row) => row.id),
      channel.locale,
    );
    const out: unknown[] = [...systemOut];
    for (const attribute of attributes) {
      const name = texts.get(attribute.id)?.name ?? attribute.name;
      let facet: unknown;
      switch (attribute.input_type) {
        case 'dropdown':
        case 'multiselect':
        case 'swatch':
          facet = await termFacet(facetContext, attribute, name);
          break;
        case 'boolean':
          facet = await booleanFacet(facetContext, attribute, name);
          break;
        case 'numeric':
        case 'date':
        case 'date_time':
          facet = await rangeFacet(facetContext, attribute, name);
          break;
        case 'plain_text':
        case 'rich_text':
        case 'file':
        case 'url':
        case 'email':
        case 'reference':
        case 'multi_reference':
          facet = undefined;
      }
      if (facet) out.push(facet);
    }
    context.cache?.tag(productListTag(channel.id), 'list:product').maxAge(60);
    return {
      total_count: Math.round(matched * scale),
      approximate,
      facets: out as never,
      ignored_filters: ignored,
    };
  };

  return { list, get, valueList, facets };
}
