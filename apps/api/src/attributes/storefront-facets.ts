import { decodePublicId, encodePublicId, type StorefrontFacetFilter } from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { DatabaseAssetDelivery, type AttributeFilter } from '../products/ports.js';
import { purchasable, type DatabaseAttributeFilters } from './filters.js';
import { orderValues, type Translated } from './storefront-order.js';
import { attributeTexts, valueNames } from './storefront-projection.js';
import { uuidArray } from './assignment-store.js';
import { canonical, decimal, parseDecimal, type Decimal } from './validation/decimal.js';
import {
  baseUnitOf,
  convert,
  displayUnitFor,
  hasUnit,
  isCatalogSystem,
  symbolOf,
  toBase,
} from './validation/units.js';

// F06 §8.12: filters resolved against the visible attributes and disjunctive facet counts, in
// the database (the DB fallback of §8.12.4; F22 replaces it when search is enabled).

type AttributeRow = schema.AttributeRow;

/** More candidates than this are counted on a sample and flagged approximate (§8.12.4). */
export const SAMPLE_SIZE = 10_000;

export type IgnoredFilter = { slug: string; reason: string; value?: string };

export type ResolvedFilter = {
  attribute: AttributeRow;
  filter: AttributeFilter;
  /** The value ids asked for (term filters), for the `selected` flags. */
  valueIds: Set<string>;
  /** As the caller sent it, for the `selected` range of a range facet. */
  range?: { gte?: string; lte?: string } | undefined;
};

/** The visible product attributes with the given slugs (current or previous), by requested slug. */
export async function visibleAttributes(
  environmentId: string,
  slugs: readonly string[],
): Promise<Map<string, AttributeRow>> {
  const out = new Map<string, AttributeRow>();
  if (slugs.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.attribute)
    .where(
      sql`${schema.attribute.environment_id} = ${environmentId}
        and ${schema.attribute.attribute_type} = 'product_type'
        and ${schema.attribute.visible_in_storefront}
        and (${schema.attribute.slug} in (${sql.join(
          slugs.map((slug) => sql`${slug}`),
          sql`, `,
        )}) or ${schema.attribute.previous_slugs} && ${sql`array[${sql.join(
          slugs.map((slug) => sql`${slug}`),
          sql`, `,
        )}]::text[]`})`,
    );
  for (const slug of slugs) {
    const found =
      rows.find((row) => row.slug === slug) ??
      rows.find((row) => row.previous_slugs.includes(slug));
    if (found) out.set(slug, found);
  }
  return out;
}

const PREDEFINED = ['dropdown', 'multiselect', 'swatch', 'boolean'];

/**
 * Turns the storefront filters into `AttributeFilter`s. Unknown or non-filterable attributes and
 * unknown values are dropped and reported (rule 2); they never fail the request.
 */
export async function resolveFilters(
  environmentId: string,
  filters: readonly StorefrontFacetFilter[],
  now: Date,
): Promise<{ resolved: ResolvedFilter[]; ignored: IgnoredFilter[] }> {
  const attributes = await visibleAttributes(
    environmentId,
    filters.map((filter) => filter.slug),
  );
  const resolved: ResolvedFilter[] = [];
  const ignored: IgnoredFilter[] = [];
  for (const input of filters) {
    const attribute = attributes.get(input.slug);
    if (!attribute) {
      ignored.push({ slug: input.slug, reason: 'unknown_attribute' });
      continue;
    }
    if (!attribute.filterable_in_storefront) {
      ignored.push({ slug: input.slug, reason: 'not_filterable' });
      continue;
    }
    const base = { attribute: encodePublicId('atr', attribute.id) };
    const valueIds = new Set<string>();
    if (input.values !== undefined) {
      if (!PREDEFINED.includes(attribute.input_type)) {
        ignored.push({ slug: input.slug, reason: 'unknown_value' });
        continue;
      }
      const found = await db
        .select({
          id: schema.attributeValue.id,
          slug: schema.attributeValue.slug,
          previous: schema.attributeValue.previous_slugs,
        })
        .from(schema.attributeValue)
        .where(sql`${schema.attributeValue.attribute_id} = ${attribute.id}`);
      for (const token of input.values) {
        const hit = found.find((row) => row.slug === token || row.previous.includes(token));
        if (hit) valueIds.add(hit.id);
        else ignored.push({ slug: input.slug, reason: 'unknown_value', value: token });
      }
      if (valueIds.size === 0) continue;
      resolved.push({
        attribute,
        valueIds,
        filter: {
          ...base,
          values: [...valueIds].map((id) => encodePublicId('atv', id)),
          ...(input.match ? { match: input.match } : {}),
        },
      });
      continue;
    }
    if (input.boolean !== undefined) {
      resolved.push({ attribute, valueIds, filter: { ...base, boolean: input.boolean } });
      continue;
    }
    if (input.range !== undefined) {
      const bounds = baseBounds(attribute, input.range);
      if (bounds === 'unit') {
        ignored.push({ slug: input.slug, reason: 'unknown_unit' });
        continue;
      }
      resolved.push({
        attribute,
        valueIds,
        filter: { ...base, base_range: bounds },
        range: {
          ...(input.range.gte ? { gte: input.range.gte } : {}),
          ...(input.range.lte ? { lte: input.range.lte } : {}),
        },
      });
      continue;
    }
    if (input.within_last_days !== undefined) {
      const from = new Date(now.getTime() - input.within_last_days * 86_400_000);
      resolved.push({
        attribute,
        valueIds,
        filter: { ...base, date_range: { gte: from.toISOString().slice(0, 10) } },
      });
      continue;
    }
    if (input.date_range !== undefined) {
      resolved.push({ attribute, valueIds, filter: { ...base, date_range: input.date_range } });
    }
  }
  return { resolved, ignored };
}

/** The bounds in the base unit (§8.12.1 rule 6); `unit` when the requested unit is not of the attribute's system. */
function baseBounds(
  attribute: AttributeRow,
  range: { gte?: string | undefined; lte?: string | undefined; unit?: string | undefined },
): { gte?: string; lte?: string } | 'unit' {
  const system = attribute.unit_system;
  const unit = range.unit ?? attribute.unit ?? undefined;
  const convertBound = (text: string): string | undefined => {
    const value = parseDecimal(text);
    if (!value) return undefined;
    if (isCatalogSystem(system) && unit !== undefined)
      return canonical(toBase(value, system, unit));
    return canonical(value);
  };
  if (range.unit !== undefined && (!isCatalogSystem(system) || !hasUnit(system, range.unit))) {
    return 'unit';
  }
  const gte = range.gte === undefined ? undefined : convertBound(range.gte);
  const lte = range.lte === undefined ? undefined : convertBound(range.lte);
  return { ...(gte === undefined ? {} : { gte }), ...(lte === undefined ? {} : { lte }) };
}

// ---------------------------------------------------------------------------------------------
// Value pairs

/**
 * `(vid, pid)` pairs: the values of `attributeId` the products in `products` hold, directly or
 * through a purchasable variant that also satisfies `others` (same-variant semantics, rule 4).
 */
export function pairs(
  filters: DatabaseAttributeFilters,
  attributeId: string,
  products: SQL,
  channelId: string,
  others: readonly AttributeFilter[],
): SQL {
  return sql`select x.attribute_value_id as vid, x.product_id as pid from product_attribute_value x
      where x.attribute_id = ${attributeId}::uuid and x.product_id in (${products})
    union
    select x.attribute_value_id, pv.product_id from variant_attribute_value x
      join product_variant pv on pv.id = x.variant_id and pv.deleted_at is null
      where x.attribute_id = ${attributeId}::uuid and pv.product_id in (${products})
        ${purchasable(sql`pv.id`, channelId)}
        and ${filters.sameVariant(sql`pv.id`, sql`pv.product_id`, others)}`;
}

// ---------------------------------------------------------------------------------------------
// Facets

export type TermFacet = {
  key: string;
  kind: 'term';
  display: string;
  attribute: { id: string; slug: string; name: string; input_type: string };
  values: {
    slug: string;
    name: string;
    count: number;
    selected: boolean;
    swatch?: { hex: string | null; image: { url: string } | null };
  }[];
  has_more: boolean;
};

export type FacetContext = {
  filters: DatabaseAttributeFilters;
  channelId: string;
  locale: string | undefined;
  /** `select id from product …`: the visible candidates. */
  candidates: SQL;
  scale: number;
  maxValues: number;
  resolved: readonly ResolvedFilter[];
  unitSystem: 'metric' | 'imperial' | undefined;
  units: Record<string, string> | undefined;
};

const scaled = (count: number, scale: number) => Math.round(count * scale);

function displayKind(attribute: AttributeRow): string {
  if (attribute.facet_display !== 'auto') return attribute.facet_display;
  switch (attribute.input_type) {
    case 'swatch':
      return 'swatch';
    case 'boolean':
      return 'toggle';
    case 'numeric':
    case 'date':
    case 'date_time':
      return 'range_slider';
    case 'dropdown':
    case 'multiselect':
    case 'plain_text':
    case 'rich_text':
    case 'file':
    case 'url':
    case 'email':
    case 'reference':
    case 'multi_reference':
      return 'checkbox_list';
  }
}

const attributeInfo = (attribute: AttributeRow, name: string) => ({
  id: encodePublicId('atr', attribute.id),
  slug: attribute.slug,
  name,
  input_type: attribute.input_type,
});

/** The products that match every filter except the one on `attribute` (disjunctive facets). */
function othersOf(ctx: FacetContext, attributeId: string): AttributeFilter[] {
  return ctx.resolved
    .filter((entry) => entry.attribute.id !== attributeId)
    .map((entry) => entry.filter);
}

function matchingProducts(ctx: FacetContext, others: readonly AttributeFilter[]): SQL {
  const condition = ctx.filters.matching('product', sql`s.id`, others, {
    channelId: ctx.channelId,
  });
  return sql`select s.id from (${ctx.candidates}) s where ${condition ?? sql`false`}`;
}

export async function termFacet(
  ctx: FacetContext,
  attribute: AttributeRow,
  name: string,
): Promise<TermFacet | undefined> {
  const others = othersOf(ctx, attribute.id);
  const products = matchingProducts(ctx, others);
  const found = await db.execute<{
    id: string;
    slug: string | null;
    name: string;
    sort_order: number;
    swatch_hex: string | null;
    swatch_asset_id: string | null;
    boolean_value: boolean | null;
    n: number;
  }>(
    sql`select v.id, v.slug, v.name, v.sort_order, v.swatch_hex, v.swatch_asset_id, v.boolean_value,
        count(distinct pr.pid)::int as n
      from (${pairs(ctx.filters, attribute.id, products, ctx.channelId, others)}) pr
      join attribute_value v on v.id = pr.vid and v.slug is not null
      group by v.id`,
  );
  const selected = ctx.resolved.find((entry) => entry.attribute.id === attribute.id)?.valueIds;
  const counts = new Map(found.rows.map((row) => [row.id, row]));
  const missing = [...(selected ?? [])].filter((id) => !counts.has(id));
  const extra =
    missing.length === 0
      ? []
      : (
          await db.execute<(typeof found.rows)[number]>(
            sql`select v.id, v.slug, v.name, v.sort_order, v.swatch_hex, v.swatch_asset_id,
              v.boolean_value, 0 as n from attribute_value v where v.id = any(${uuidArray(missing)})`,
          )
        ).rows;
  const rows = [...found.rows, ...extra];
  if (rows.length === 0) return undefined;
  const names = await valueNames(
    rows.map((row) => row.id),
    ctx.locale,
  );
  const delivered = await new DatabaseAssetDelivery().deliver(
    rows.flatMap((row) => (row.swatch_asset_id ? [row.swatch_asset_id] : [])),
  );
  const items: Translated<{
    row: (typeof rows)[number];
    slug: string;
    name: string;
  }>[] = rows.map((row) => ({
    row,
    slug: row.slug ?? row.id,
    name: names.get(row.id) ?? row.name,
    sortOrder: row.sort_order,
  }));
  const ordered = orderValues(items, attribute.value_sort, ctx.locale);
  const values = ordered.map((item) => {
    const image = item.row.swatch_asset_id ? delivered.get(item.row.swatch_asset_id) : undefined;
    return {
      slug: item.slug,
      name: item.name,
      count: scaled(item.row.n, ctx.scale),
      selected: selected?.has(item.row.id) ?? false,
      ...(attribute.input_type === 'swatch'
        ? { swatch: { hex: item.row.swatch_hex, image: image ? { url: image.url } : null } }
        : {}),
    };
  });
  const visible = values.filter((value) => value.count > 0 || value.selected);
  return {
    key: `attr:${attribute.slug}`,
    kind: 'term',
    display: displayKind(attribute),
    attribute: attributeInfo(attribute, name),
    values: visible.slice(0, ctx.maxValues),
    has_more: visible.length > ctx.maxValues,
  };
}

export async function booleanFacet(ctx: FacetContext, attribute: AttributeRow, name: string) {
  const others = othersOf(ctx, attribute.id);
  const products = matchingProducts(ctx, others);
  const found = await db.execute<{ value: boolean | null; n: number }>(
    sql`select v.boolean_value as value, count(distinct pr.pid)::int as n
      from (${pairs(ctx.filters, attribute.id, products, ctx.channelId, others)}) pr
      join attribute_value v on v.id = pr.vid group by v.boolean_value`,
  );
  const count = (flag: boolean) =>
    scaled(found.rows.find((row) => row.value === flag)?.n ?? 0, ctx.scale);
  const trueCount = count(true);
  const falseCount = count(false);
  if (trueCount === 0 && falseCount === 0) return undefined;
  return {
    key: `attr:${attribute.slug}`,
    kind: 'boolean' as const,
    display: displayKind(attribute),
    attribute: attributeInfo(attribute, name),
    true_count: trueCount,
    false_count: falseCount,
  };
}

// --- range facets ----------------------------------------------------------------------------

/** 1, 2, 2.5, 5 × 10^k at or above `value` (§8.12.3 `nice_number`). */
export function niceNumber(value: number): number {
  if (value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const fraction = value / 10 ** exponent;
  const nice = [1, 2, 2.5, 5, 10].find((step) => fraction <= step) ?? 10;
  return nice * 10 ** exponent;
}

/** Bucket edges of §8.12.3 for `lo..hi`: at most 10, half-open, the last one inclusive. */
export function autoEdges(lo: number, hi: number): number[] {
  if (hi === lo) return [lo, hi];
  const step = niceNumber((hi - lo) / 5);
  const start = Math.floor(lo / step) * step;
  const count = Math.min(10, Math.ceil((hi - start) / step));
  return Array.from({ length: count + 1 }, (_, index) => round6(start + index * step));
}
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

export async function rangeFacet(ctx: FacetContext, attribute: AttributeRow, name: string) {
  const numeric = attribute.input_type === 'numeric';
  if (!numeric) return dateFacet(ctx, attribute, name);
  const others = othersOf(ctx, attribute.id);
  const products = matchingProducts(ctx, others);
  const source = pairs(ctx.filters, attribute.id, products, ctx.channelId, others);
  const [span] = (
    await db.execute<{ lo: string | null; hi: string | null }>(
      sql`select min(v.numeric_value_base)::text as lo, max(v.numeric_value_base)::text as hi
        from (${source}) pr join attribute_value v on v.id = pr.vid`,
    )
  ).rows;
  const selectedFilter = ctx.resolved.find((entry) => entry.attribute.id === attribute.id);
  if (!span?.lo || !span.hi) return undefined;
  const system = attribute.unit_system;
  const loBase = decimal(span.lo);
  const hiBase = decimal(span.hi);
  const catalog = isCatalogSystem(system);
  const unit = ((): string | null => {
    if (!catalog) return attribute.unit_label ?? attribute.unit;
    return (
      ctx.units?.[system] ??
      (ctx.unitSystem ? displayUnitFor(system, hiBase, ctx.unitSystem) : undefined) ??
      attribute.unit
    );
  })();
  const toDisplay = (base: Decimal): number =>
    catalog && unit !== null
      ? Number(canonical(convert(base, system, baseUnitOf(system), unit, 6)))
      : Number(canonical(base));
  const toBaseUnit = (shown: number): string =>
    catalog && unit !== null
      ? canonical(toBase(decimal(String(shown)), system, unit))
      : String(shown);
  const symbol = catalog ? (unit ? symbolOf(unit) : '') : (unit ?? '');
  const suffix = symbol === '' ? '' : ` ${symbol}`;
  const lo = toDisplay(loBase);
  const hi = toDisplay(hiBase);
  // The configured buckets are in the unit of the attribute; the automatic ones in the unit shown.
  const configured = attribute.range_buckets;
  const edges: { from: number | null; to: number | null }[] = [];
  if (configured && configured.length > 0) {
    for (const bucket of configured) {
      const own = (text: string | undefined): number | null => {
        if (text === undefined) return null;
        const value = parseDecimal(text);
        if (!value) return null;
        return toDisplay(catalog && attribute.unit ? toBase(value, system, attribute.unit) : value);
      };
      edges.push({ from: own(bucket.from), to: own(bucket.to) });
    }
  } else {
    const points = autoEdges(lo, hi);
    if (points.length === 2 && points[0] === points[1]) edges.push({ from: lo, to: null });
    else {
      points.slice(0, -1).forEach((from, index) => {
        edges.push({ from, to: points[index + 1] ?? null });
      });
    }
  }
  const total = edges.length;
  const columns = edges.map((edge, index) => {
    const parts: SQL[] = [];
    if (edge.from !== null)
      parts.push(sql`v.numeric_value_base >= ${toBaseUnit(edge.from)}::numeric`);
    if (edge.to !== null) {
      const closing = index === total - 1 && configured === null ? sql`<=` : sql`<`;
      parts.push(sql`v.numeric_value_base ${closing} ${toBaseUnit(edge.to)}::numeric`);
    }
    return sql`count(distinct pr.pid) filter (where ${parts.length === 0 ? sql`true` : sql.join(parts, sql` and `)})::int`;
  });
  const [counts] = (
    await db.execute<Record<string, number>>(
      sql`select ${sql.join(
        columns.map((column, index) => sql`${column} as ${sql.raw(`b${String(index)}`)}`),
        sql`, `,
      )} from (${source}) pr join attribute_value v on v.id = pr.vid`,
    )
  ).rows;
  const text = (value: number | null) =>
    value === null ? null : canonical(decimal(String(value)));
  const buckets = edges.map((edge, index) => ({
    from: text(edge.from),
    to: text(edge.to),
    label:
      edge.from === null
        ? `< ${text(edge.to) ?? ''}${suffix}`
        : edge.to === null
          ? `≥ ${text(edge.from) ?? ''}${suffix}`
          : `${text(edge.from) ?? ''}–${text(edge.to) ?? ''}${suffix}`,
    count: scaled(counts?.[`b${String(index)}`] ?? 0, ctx.scale),
  }));
  return {
    key: `attr:${attribute.slug}`,
    kind: 'range' as const,
    display: displayKind(attribute),
    attribute: attributeInfo(attribute, name),
    unit,
    min: text(lo),
    max: text(hi),
    selected: selectedFilter?.range ?? null,
    buckets,
  };
}

/** Dates: the span only; calendar buckets arrive with the F22 index. */
async function dateFacet(ctx: FacetContext, attribute: AttributeRow, name: string) {
  const others = othersOf(ctx, attribute.id);
  const products = matchingProducts(ctx, others);
  const [span] = (
    await db.execute<{ lo: string | null; hi: string | null }>(
      sql`select min(coalesce(v.date_value, v.date_time_value::date))::text as lo,
          max(coalesce(v.date_value, v.date_time_value::date))::text as hi
        from (${pairs(ctx.filters, attribute.id, products, ctx.channelId, others)}) pr
        join attribute_value v on v.id = pr.vid`,
    )
  ).rows;
  if (!span?.lo || !span.hi) return undefined;
  return {
    key: `attr:${attribute.slug}`,
    kind: 'range' as const,
    display: displayKind(attribute),
    attribute: attributeInfo(attribute, name),
    unit: null,
    min: span.lo,
    max: span.hi,
    selected: null,
    buckets: [],
  };
}

export { attributeTexts, decodePublicId };

// --- system facets (B1A.2, F22 §5.1.0 default keys) ------------------------------------------

/** The keys of the system facets; a `facets` request names them like attribute slugs. */
export const SYSTEM_FACETS = ['price', 'on_sale', 'in_stock'] as const;
export type SystemFacet = (typeof SYSTEM_FACETS)[number];
export const isSystemFacet = (slug: string): slug is SystemFacet =>
  (SYSTEM_FACETS as readonly string[]).includes(slug);

/**
 * In stock, as `storefront_product.list` reads it: a variant that can be bought now (purchase
 * date reached, a price, available, an open amount with its bounds). `c` is the product's
 * listing in the channel.
 */
export function buyableSql(now: Date): SQL {
  return sql`(c.available_for_purchase_at is not null and c.available_for_purchase_at <= ${now}
    and exists (select 1 from variant_channel_listing l join product_variant v on v.id = l.variant_id
      where l.product_channel_listing_id = c.id and v.deleted_at is null
        and l.price_amount is not null and l.is_available_for_purchase
        and not (v.is_open_amount and (l.open_amount_min is null or l.open_amount_max is null))))`;
}

/** The effective (lowest shown) price of a product in its listing `c`. */
const effectivePrice = sql`coalesce(c.discounted_price_min_amount, c.price_min_amount)`;

/**
 * A system facet over `products`: `select p.id, c.* …` rows of the products that match every
 * filter except the facet's own (disjunctive).
 */
export async function systemFacet(
  facet: SystemFacet,
  products: SQL,
  now: Date,
  selected: { gte?: string | undefined; lte?: string | undefined } | null,
): Promise<unknown> {
  if (facet === 'price') {
    const [span] = (
      await db.execute<{ lo: string | null; hi: string | null; currency: string | null }>(
        sql`select min(${effectivePrice})::text as lo, max(${effectivePrice})::text as hi,
            min(c.currency) as currency
          from product_channel_listing c where c.id in (select s.listing_id from (${products}) s)`,
      )
    ).rows;
    if (!span?.lo || !span.hi) return undefined;
    const lo = Number(span.lo);
    const hi = Number(span.hi);
    const points = autoEdges(lo, hi);
    const edges: { from: number; to: number | null }[] =
      points.length === 2 && points[0] === points[1]
        ? [{ from: lo, to: null }]
        : points.slice(0, -1).map((from, index) => ({ from, to: points[index + 1] ?? null }));
    const columns = edges.map((edge, index) => {
      const closing = index === edges.length - 1 ? sql`<=` : sql`<`;
      const upper =
        edge.to === null
          ? sql``
          : sql` and ${effectivePrice} ${closing} ${String(edge.to)}::numeric`;
      return sql`count(*) filter (where ${effectivePrice} >= ${String(edge.from)}::numeric${upper})::int as ${sql.raw(`b${String(index)}`)}`;
    });
    const [counts] = (
      await db.execute<Record<string, number>>(
        sql`select ${sql.join(columns, sql`, `)} from product_channel_listing c
          where c.id in (select s.listing_id from (${products}) s)`,
      )
    ).rows;
    const text = (value: number | null) =>
      value === null ? null : canonical(decimal(String(value)));
    const suffix = span.currency ? ` ${span.currency}` : '';
    return {
      key: 'price',
      kind: 'range' as const,
      display: 'range_slider',
      attribute: null,
      unit: span.currency,
      min: text(lo),
      max: text(hi),
      selected,
      buckets: edges.map((edge, index) => ({
        from: text(edge.from),
        to: text(edge.to),
        label:
          edge.to === null
            ? `≥ ${text(edge.from) ?? ''}${suffix}`
            : `${text(edge.from) ?? ''}–${text(edge.to) ?? ''}${suffix}`,
        count: counts?.[`b${String(index)}`] ?? 0,
      })),
    };
  }
  const condition = facet === 'on_sale' ? sql`c.is_on_sale_cached` : buyableSql(now);
  const [row] = (
    await db.execute<{ yes: number; no: number }>(
      sql`select count(*) filter (where ${condition})::int as yes,
          count(*) filter (where not ${condition})::int as no
        from product_channel_listing c where c.id in (select s.listing_id from (${products}) s)`,
    )
  ).rows;
  const yes = row?.yes ?? 0;
  const no = row?.no ?? 0;
  if (yes === 0 && no === 0) return undefined;
  return {
    key: facet,
    kind: 'boolean' as const,
    display: 'toggle',
    attribute: null,
    true_count: yes,
    false_count: no,
  };
}
