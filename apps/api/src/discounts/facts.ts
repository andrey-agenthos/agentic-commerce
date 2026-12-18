import { db, sql } from '@commerce/db';
import type { Facts, PredicateNode } from './predicate.js';

// F13 §8.1.1 / §8.2.2: the catalogue facts of a variant that catalogue predicates read, and the
// adapter that hands them to the three-valued evaluator. Materialization (F13.4), the price cache
// and the engine (F13.5) all evaluate through this one adapter, so they cannot disagree.

export type AttributeFact = {
  attribute_id: string;
  attribute_slug: string;
  level: 'product' | 'variant';
  value_ids: string[];
  value_slugs: string[];
  numbers: number[];
  booleans: boolean[];
};

export type ChannelFact = {
  currency: string;
  price: string | null;
  compare_at: string | null;
  is_published: boolean;
};

export type VariantFacts = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  product_type_id: string;
  product_kind: string;
  brand_id: string | null;
  tag_ids: string[];
  /** Primary and secondary categories. */
  category_ids: string[];
  /** `category_ids` and all their ancestors (for `in_tree`). */
  category_tree_ids: string[];
  primary_category_id: string | null;
  primary_tree_ids: string[];
  collection_ids: string[];
  attributes: AttributeFact[];
  /** Channel id → listing facts (price, compare-at, published). */
  channels: Record<string, ChannelFact>;
};

/** Fields whose value depends on the evaluation channel; never materialized (§5.6 note). */
export const CHANNEL_FIELDS = new Set(['price', 'on_sale', 'is_published']);

/** Whether a predicate reads a channel-dependent field (`needs_runtime_check` of the rule cache). */
export function needsRuntimeCheck(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(needsRuntimeCheck);
  if (typeof node !== 'object' || node === null) return false;
  const record = node as Record<string, unknown>;
  if (typeof record['field'] === 'string' && CHANNEL_FIELDS.has(record['field'])) return true;
  return ['and', 'or', 'not'].some((key) => key in record && needsRuntimeCheck(record[key]));
}

const decimal = (value: string | null): number | undefined =>
  value === null ? undefined : Number(value);

/**
 * The evaluator's view of a variant. Without `channel`, channel-dependent leaves are unknown
 * (materialization keeps the variant as a candidate and the rule is re-checked at runtime). With a
 * channel, `price` reads `basePrice` when given (the engine's base unit price, before catalogue
 * discounts) and the listing price otherwise.
 */
export function catalogueFacts(
  facts: VariantFacts,
  channel?: { id: string; currency: string; basePrice?: string | null },
): Facts {
  const attributeValues = (leaf: PredicateNode): AttributeFact[] => {
    const attribute = leaf['attribute'];
    const wanted = typeof attribute === 'string' ? attribute : '';
    const level = (leaf['level'] as string | undefined) ?? 'any';
    return facts.attributes.filter(
      (entry) =>
        (entry.attribute_id === wanted || entry.attribute_slug === wanted) &&
        (level === 'any' || entry.level === level),
    );
  };
  const listing = channel ? facts.channels[channel.id] : undefined;
  return {
    currency: channel?.currency ?? '',
    get(field, leaf) {
      const op = String(leaf['op']);
      switch (field) {
        case 'product':
          return [facts.product_id];
        case 'variant':
          return [facts.variant_id];
        case 'category':
          return op === 'in' || op === 'not_in' ? facts.category_ids : facts.category_tree_ids;
        case 'primary_category':
          return op === 'in'
            ? facts.primary_category_id === null
              ? []
              : [facts.primary_category_id]
            : facts.primary_tree_ids;
        case 'collection':
          return facts.collection_ids;
        case 'brand':
          return facts.brand_id === null ? [] : [facts.brand_id];
        case 'tag':
          return facts.tag_ids;
        case 'product_type':
          return [facts.product_type_id];
        case 'product_kind':
          return [facts.product_kind];
        case 'sku':
          return facts.sku ?? '';
        case 'attribute': {
          const held = attributeValues(leaf);
          if (op === 'exists') return held.length === 0 ? null : held;
          if (['gt', 'gte', 'lt', 'lte', 'between'].includes(op)) {
            return held.flatMap((entry) => entry.numbers)[0];
          }
          if (op === 'eq') {
            const flag = held.flatMap((entry) => entry.booleans)[0];
            if (flag !== undefined) return flag;
            const number = held.flatMap((entry) => entry.numbers)[0];
            if (number !== undefined) return number;
            return held.flatMap((entry) => entry.value_slugs)[0] ?? null;
          }
          return held.flatMap((entry) => [...entry.value_ids, ...entry.value_slugs]);
        }
        case 'price':
          if (!channel) return undefined;
          return decimal(channel.basePrice ?? listing?.price ?? null);
        case 'on_sale': {
          if (!channel) return undefined;
          const price = decimal(channel.basePrice ?? listing?.price ?? null);
          const compareAt = decimal(listing?.compare_at ?? null);
          return price !== undefined && compareAt !== undefined && compareAt > price;
        }
        case 'is_published':
          if (!channel) return undefined;
          return listing?.is_published ?? false;
        default:
          return undefined;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Loading (read-only over the catalog of F06/F07/F08; behind the `CatalogueFactsSource` port)

export interface CatalogueFactsSource {
  /** Facts of the given variants (deleted variants and products are left out). */
  forVariants(variantIds: readonly string[]): Promise<Map<string, VariantFacts>>;
  /** Facts of every live variant of the given products. */
  forProducts(productIds: readonly string[]): Promise<VariantFacts[]>;
  /** Live products of the environment in scope, by id, after `after` (keyset paging). */
  productIds(after: string | null, limit: number): Promise<string[]>;
  /** Name and thumbnail asset (raw id: the `thumbnail` role, else the first gallery image). */
  summaries(
    productIds: readonly string[],
  ): Promise<Map<string, { name: string; thumbnailAssetId: string | null }>>;
}

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

type BaseRow = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  product_type_id: string;
  product_kind: string;
  brand_id: string | null;
  primary_category_id: string | null;
};

export class DbCatalogueFacts implements CatalogueFactsSource {
  async forVariants(variantIds: readonly string[]): Promise<Map<string, VariantFacts>> {
    if (variantIds.length === 0) return new Map();
    const base = await db.execute<BaseRow>(sql`
      select v.id as variant_id, p.id as product_id, v.sku::text as sku, p.product_type_id,
             pt.kind as product_kind, p.brand_id, p.primary_category_id
      from product_variant v
      join product p on p.id = v.product_id
      join product_type pt on pt.id = p.product_type_id
      where v.id in (${uuidList(variantIds)}) and v.deleted_at is null and p.deleted_at is null`);
    const list = await this.#complete(base.rows);
    return new Map(list.map((facts) => [facts.variant_id, facts]));
  }

  async forProducts(productIds: readonly string[]): Promise<VariantFacts[]> {
    if (productIds.length === 0) return [];
    const base = await db.execute<BaseRow>(sql`
      select v.id as variant_id, p.id as product_id, v.sku::text as sku, p.product_type_id,
             pt.kind as product_kind, p.brand_id, p.primary_category_id
      from product_variant v
      join product p on p.id = v.product_id
      join product_type pt on pt.id = p.product_type_id
      where p.id in (${uuidList(productIds)}) and v.deleted_at is null and p.deleted_at is null
      order by p.id, v.id`);
    return this.#complete(base.rows);
  }

  async productIds(after: string | null, limit: number): Promise<string[]> {
    const rows = await db.execute<{ id: string }>(sql`
      select id from product where deleted_at is null
        ${after === null ? sql`` : sql`and id > ${after}::uuid`}
      order by id limit ${limit}`);
    return rows.rows.map((row) => row.id);
  }

  async summaries(
    productIds: readonly string[],
  ): Promise<Map<string, { name: string; thumbnailAssetId: string | null }>> {
    if (productIds.length === 0) return new Map();
    const rows = await db.execute<{ id: string; name: string; asset_id: string | null }>(sql`
      select p.id, p.name,
        (select m.asset_id from product_media m
          where m.product_id = p.id and m.role in ('thumbnail', 'gallery')
          order by (m.role = 'thumbnail') desc, m.sort_order, m.id limit 1) as asset_id
      from product p where p.id in (${uuidList(productIds)})`);
    return new Map(
      rows.rows.map((row) => [row.id, { name: row.name, thumbnailAssetId: row.asset_id }]),
    );
  }

  async #complete(rows: BaseRow[]): Promise<VariantFacts[]> {
    if (rows.length === 0) return [];
    const productIds = [...new Set(rows.map((row) => row.product_id))];
    const variantIds = rows.map((row) => row.variant_id);
    const [categories, tags, collections, productValues, variantValues, listings] =
      await Promise.all([
        db.execute<{ product_id: string; category_id: string; is_primary: boolean }>(sql`
          select p.id as product_id, p.primary_category_id as category_id, true as is_primary
            from product p where p.id in (${uuidList(productIds)}) and p.primary_category_id is not null
          union
          select pc.product_id, pc.category_id, false from product_category pc
            where pc.product_id in (${uuidList(productIds)})`),
        db.execute<{ product_id: string; tag_id: string }>(sql`
          select product_id, tag_id from product_tag where product_id in (${uuidList(productIds)})`),
        db.execute<{ product_id: string; collection_id: string }>(sql`
          select distinct product_id, collection_id from collection_product
          where product_id in (${uuidList(productIds)}) and not is_excluded`),
        db.execute<AttributeRow & { owner_id: string }>(sql`
          select pav.product_id as owner_id, a.id as attribute_id, a.slug as attribute_slug,
                 av.id as value_id, av.slug as value_slug, av.numeric_value::text as numeric_value,
                 av.boolean_value
          from product_attribute_value pav
          join attribute a on a.id = pav.attribute_id
          join attribute_value av on av.id = pav.attribute_value_id
          where pav.product_id in (${uuidList(productIds)})`),
        db.execute<AttributeRow & { owner_id: string }>(sql`
          select vav.variant_id as owner_id, a.id as attribute_id, a.slug as attribute_slug,
                 av.id as value_id, av.slug as value_slug, av.numeric_value::text as numeric_value,
                 av.boolean_value
          from variant_attribute_value vav
          join attribute a on a.id = vav.attribute_id
          join attribute_value av on av.id = vav.attribute_value_id
          where vav.variant_id in (${uuidList(variantIds)})`),
        db.execute<{
          variant_id: string;
          channel_id: string;
          currency: string;
          price_amount: string | null;
          compare_at_amount: string | null;
          is_published: boolean;
        }>(sql`
          select l.variant_id, l.channel_id, l.currency, l.price_amount::text as price_amount,
                 l.compare_at_amount::text as compare_at_amount, pcl.is_published
          from variant_channel_listing l
          join product_channel_listing pcl on pcl.id = l.product_channel_listing_id
          where l.variant_id in (${uuidList(variantIds)})`),
      ]);
    const categoryIds = [...new Set(categories.rows.map((row) => row.category_id))];
    const ancestors = new Map<string, string[]>();
    if (categoryIds.length > 0) {
      const tree = await db.execute<{ id: string; ancestor_id: string }>(sql`
        select c.id, a.id as ancestor_id from category c
        join category a on c.path like a.path || '%'
        where c.id in (${uuidList(categoryIds)})`);
      for (const row of tree.rows) {
        const list = ancestors.get(row.id) ?? [];
        list.push(row.ancestor_id);
        ancestors.set(row.id, list);
      }
    }
    const group = <T, K extends keyof T>(items: readonly T[], key: K) => {
      const out = new Map<T[K], T[]>();
      for (const item of items) {
        const list = out.get(item[key]) ?? [];
        list.push(item);
        out.set(item[key], list);
      }
      return out;
    };
    const categoriesOf = group(categories.rows, 'product_id');
    const tagsOf = group(tags.rows, 'product_id');
    const collectionsOf = group(collections.rows, 'product_id');
    const productAttributes = group(productValues.rows, 'owner_id');
    const variantAttributes = group(variantValues.rows, 'owner_id');
    const listingsOf = group(listings.rows, 'variant_id');
    const treeOf = (ids: readonly string[]) =>
      [...new Set(ids.flatMap((id) => ancestors.get(id) ?? [id]))].sort();
    return rows.map((row) => {
      const cats = categoriesOf.get(row.product_id) ?? [];
      const categoryList = [...new Set(cats.map((entry) => entry.category_id))].sort();
      const channels: Record<string, ChannelFact> = {};
      for (const listing of listingsOf.get(row.variant_id) ?? []) {
        channels[listing.channel_id] = {
          currency: listing.currency,
          price: listing.price_amount,
          compare_at: listing.compare_at_amount,
          is_published: listing.is_published,
        };
      }
      return {
        variant_id: row.variant_id,
        product_id: row.product_id,
        sku: row.sku,
        product_type_id: row.product_type_id,
        product_kind: row.product_kind,
        brand_id: row.brand_id,
        tag_ids: (tagsOf.get(row.product_id) ?? []).map((entry) => entry.tag_id).sort(),
        category_ids: categoryList,
        category_tree_ids: treeOf(categoryList),
        primary_category_id: row.primary_category_id,
        primary_tree_ids: row.primary_category_id === null ? [] : treeOf([row.primary_category_id]),
        collection_ids: [
          ...new Set((collectionsOf.get(row.product_id) ?? []).map((e) => e.collection_id)),
        ].sort(),
        attributes: [
          ...attributeFacts(productAttributes.get(row.product_id) ?? [], 'product'),
          ...attributeFacts(variantAttributes.get(row.variant_id) ?? [], 'variant'),
        ],
        channels,
      };
    });
  }
}

type AttributeRow = {
  attribute_id: string;
  attribute_slug: string;
  value_id: string;
  value_slug: string | null;
  numeric_value: string | null;
  boolean_value: boolean | null;
};

function attributeFacts(rows: readonly AttributeRow[], level: 'product' | 'variant') {
  const byAttribute = new Map<string, AttributeFact>();
  for (const row of rows) {
    const entry = byAttribute.get(row.attribute_id) ?? {
      attribute_id: row.attribute_id,
      attribute_slug: row.attribute_slug,
      level,
      value_ids: [],
      value_slugs: [],
      numbers: [],
      booleans: [],
    };
    entry.value_ids.push(row.value_id);
    if (row.value_slug !== null) entry.value_slugs.push(row.value_slug);
    if (row.numeric_value !== null) entry.numbers.push(Number(row.numeric_value));
    if (row.boolean_value !== null) entry.booleans.push(row.boolean_value);
    byAttribute.set(row.attribute_id, entry);
  }
  return [...byAttribute.values()];
}
