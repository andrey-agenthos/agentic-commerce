import { db, sql } from '@commerce/db';
import type { IndexedAttribute, SearchAttributeValues } from '../search/projection-ports.js';

// F22 §5.1.1 (slice F22.3): the attribute values of products and variants for the search index,
// keyed by attribute slug. Only attributes shown or filterable in the storefront; files, dates,
// URLs and e-mails are never indexed (BR-F22-008).

type ValueRow = {
  owner_id: string;
  slug: string;
  input_type: string;
  value_id: string;
  name: string | null;
  t_name: string | null;
  plain_text: string | null;
  t_plain_text: string | null;
  numeric_value_base: string | null;
  boolean_value: boolean | null;
};

const INDEXED_INPUT_TYPES = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'plain_text',
  'rich_text',
  'numeric',
  'reference',
  'multi_reference',
];

function collect(rows: readonly ValueRow[]) {
  const out = new Map<string, Record<string, IndexedAttribute>>();
  for (const row of rows) {
    const own = out.get(row.owner_id) ?? {};
    const entry = own[row.slug] ?? { ids: [], values: [] };
    if (!entry.ids.includes(row.value_id)) {
      entry.ids.push(row.value_id);
      if (row.input_type === 'boolean') {
        entry.bool = row.boolean_value === true;
        entry.values.push(String(row.boolean_value === true));
      } else if (row.input_type === 'numeric' && row.numeric_value_base !== null) {
        const value = Number(row.numeric_value_base);
        entry.numeric = [...(entry.numeric ?? []), value];
        entry.values.push(String(value));
      } else {
        const text = row.t_name ?? row.name ?? row.t_plain_text ?? row.plain_text;
        if (text !== null && text.length > 0) entry.values.push(text);
      }
    }
    own[row.slug] = entry;
    out.set(row.owner_id, own);
  }
  return out;
}

const valueColumns = (locale: string) => sql`
  a.slug, a.input_type, av.id as value_id, av.name, t.name as t_name,
  av.plain_text, t.plain_text as t_plain_text, av.numeric_value_base::text, av.boolean_value
  from attribute a
  join attribute_value av on av.attribute_id = a.id
  left join attribute_value_translation t
    on t.attribute_value_id = av.id and t.locale = ${locale} and t.status = 'published'`;

export class DatabaseSearchAttributeValues implements SearchAttributeValues {
  async values(productIds: readonly string[], variantIds: readonly string[], locale: string) {
    const storefront = sql`(a.visible_in_storefront or a.filterable_in_storefront)
      and a.input_type = any(${sql.param(INDEXED_INPUT_TYPES)}::text[])`;
    const products =
      productIds.length === 0
        ? []
        : (
            await db.execute<ValueRow>(sql`
              select pav.product_id as owner_id, ${valueColumns(locale)}
              join product_attribute_value pav
                on pav.attribute_value_id = av.id and pav.attribute_id = a.id
              where pav.product_id = any(${sql.param([...productIds])}::uuid[]) and ${storefront}
              order by pav.product_id, a.slug, pav.sort_order`)
          ).rows;
    const variants =
      variantIds.length === 0
        ? []
        : (
            await db.execute<ValueRow>(sql`
              select vav.variant_id as owner_id, ${valueColumns(locale)}
              join variant_attribute_value vav
                on vav.attribute_value_id = av.id and vav.attribute_id = a.id
              where vav.variant_id = any(${sql.param([...variantIds])}::uuid[]) and ${storefront}
              order by vav.variant_id, a.slug, vav.sort_order`)
          ).rows;
    return { products: collect(products), variants: collect(variants) };
  }
}

/** F22.4 fan-out: the products with a value of the attribute (on the product or a variant). */
export async function attributeMembers(attributeId: string, after: string | null, limit: number) {
  const found = await db.execute<{ id: string }>(sql`
    select id from (
      select product_id as id from product_attribute_value where attribute_id = ${attributeId}
      union select product_id from variant_attribute_value where attribute_id = ${attributeId}
    ) members
    ${after === null ? sql`` : sql`where id > ${after}`}
    order by id limit ${limit}`);
  return found.rows.map((row) => row.id);
}

/** F22.5 facets: slug, name and display of attributes (raw ids), with the locale's name. */
export async function searchFacetAttributes(ids: readonly string[], locale: string) {
  const out = new Map<string, { slug: string; name: string; display: string }>();
  if (ids.length === 0) return out;
  const found = await db.execute<{
    id: string;
    slug: string;
    name: string;
    t_name: string | null;
    facet_display: string;
  }>(sql`
    select a.id, a.slug, a.name, t.name as t_name, a.facet_display from attribute a
    left join attribute_translation t
      on t.attribute_id = a.id and t.locale = ${locale} and t.status = 'published'
    where a.id = any(${sql.param([...ids])}::uuid[])`);
  for (const row of found.rows) {
    out.set(row.id, { slug: row.slug, name: row.t_name ?? row.name, display: row.facet_display });
  }
  return out;
}

/** F22.5 facets: the labels and swatches of attribute values (raw ids) in a locale. */
export async function searchFacetValueLabels(ids: readonly string[], locale: string) {
  const out = new Map<string, { label: string; swatch: string | null; slug: string }>();
  if (ids.length === 0) return out;
  const found = await db.execute<{
    id: string;
    slug: string;
    name: string;
    t_name: string | null;
    plain_text: string | null;
    swatch_hex: string | null;
  }>(sql`
    select av.id, av.slug, av.name, t.name as t_name, av.plain_text, av.swatch_hex from attribute_value av
    left join attribute_value_translation t
      on t.attribute_value_id = av.id and t.locale = ${locale} and t.status = 'published'
    where av.id = any(${sql.param([...ids])}::uuid[])`);
  for (const row of found.rows) {
    out.set(row.id, { label: row.t_name ?? row.name, swatch: row.swatch_hex, slug: row.slug });
  }
  return out;
}
