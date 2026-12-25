import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { canonical, decimal } from './validation/decimal.js';
import { REFERENCE_PREFIX } from './references.js';

// The storage side of the assignment service (F06 §5.10–5.12): the three assignment tables, the
// owners that hold values and what a held value looks like to the callers (selection keys,
// previews, change payloads). No rules live here; `assignments.ts` decides what may be written.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type OwnerKind = 'product' | 'variant' | 'page';
/** Every kind that holds values, in the order results are reported. */
export const OWNER_KINDS = ['product', 'variant', 'page'] as const satisfies readonly OwnerKind[];
export type OwnerRef = { kind: OwnerKind; id: string };

/** The table and owner column of an owner kind, and the owner column of its owned values. */
export const assignmentTable = (kind: OwnerKind) => ({
  name: sql.raw(`${kind}_attribute_value`),
  owner: sql.raw(`${kind}_id`),
  owned: sql.raw(`owner_${kind}_id`),
});

export type HeldUsage = {
  products: number;
  variants: number;
  pages: number;
  /** Assignment rows over all three tables. */
  rows: number;
  /** Active products that hold a value, on themselves or on a variant. */
  published: number;
};

/** How many owners hold values of an attribute, or any of the given values (§8.8). */
export async function heldUsage(
  held: { attributeId: string } | { valueIds: readonly string[] },
): Promise<HeldUsage> {
  const where =
    'attributeId' in held
      ? sql`attribute_id = ${held.attributeId}::uuid`
      : sql`attribute_value_id = any(${uuidArray(held.valueIds)})`;
  const found = await db.execute<HeldUsage>(
    sql`with prd as (select product_id from product_attribute_value where ${where}),
        var as (select variant_id, product_id from variant_attribute_value where ${where}),
        pag as (select page_id from page_attribute_value where ${where})
      select
        (select count(distinct product_id) from prd)::int as products,
        (select count(distinct variant_id) from var)::int as variants,
        (select count(distinct page_id) from pag)::int as pages,
        ((select count(*) from prd) + (select count(*) from var) + (select count(*) from pag))::int as rows,
        (select count(*) from product p where p.status = 'active' and p.id in (
            select product_id from prd union select product_id from var))::int as published`,
  );
  return found.rows[0] ?? { products: 0, variants: 0, pages: 0, rows: 0, published: 0 };
}

/** `array['…'::uuid, …]::uuid[]`, for ids that are known uuids. */
export function uuidArray(ids: readonly string[]): SQL {
  if (ids.length === 0) return sql`'{}'::uuid[]`;
  return sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}

export type OwnerInfo = {
  kind: OwnerKind;
  id: string;
  /** The owning product (the owner itself for a product); null for a page. */
  productId: string | null;
  /** `product_type.id`, or `page_type.id` of a page. */
  typeId: string;
  environmentId: string;
  deleted: boolean;
};

export async function loadOwner(owner: OwnerRef): Promise<OwnerInfo | undefined> {
  if (owner.kind === 'product') {
    const [row] = await db
      .select({
        id: schema.product.id,
        typeId: schema.product.product_type_id,
        environmentId: schema.product.environment_id,
        deletedAt: schema.product.deleted_at,
      })
      .from(schema.product)
      .where(sql`${schema.product.id} = ${owner.id}`)
      .limit(1);
    return row
      ? {
          kind: 'product',
          id: row.id,
          productId: row.id,
          typeId: row.typeId,
          environmentId: row.environmentId,
          deleted: row.deletedAt !== null,
        }
      : undefined;
  }
  if (owner.kind === 'page') {
    const [row] = await db
      .select({
        id: schema.page.id,
        typeId: schema.page.page_type_id,
        environmentId: schema.page.environment_id,
        deletedAt: schema.page.deleted_at,
      })
      .from(schema.page)
      .where(sql`${schema.page.id} = ${owner.id}`)
      .limit(1);
    return row
      ? {
          kind: 'page',
          id: row.id,
          productId: null,
          typeId: row.typeId,
          environmentId: row.environmentId,
          deleted: row.deletedAt !== null,
        }
      : undefined;
  }
  const [row] = await db
    .select({
      id: schema.productVariant.id,
      productId: schema.productVariant.product_id,
      typeId: schema.product.product_type_id,
      environmentId: schema.productVariant.environment_id,
      deletedAt: schema.productVariant.deleted_at,
    })
    .from(schema.productVariant)
    .innerJoin(schema.product, sql`${schema.product.id} = ${schema.productVariant.product_id}`)
    .where(sql`${schema.productVariant.id} = ${owner.id}`)
    .limit(1);
  return row
    ? {
        kind: 'variant',
        id: row.id,
        productId: row.productId,
        typeId: row.typeId,
        environmentId: row.environmentId,
        deleted: row.deletedAt !== null,
      }
    : undefined;
}

/** An attribute a type assigns at the owner's level. */
export type AllowedAttribute = {
  attribute: AttributeRow;
  override: boolean | null;
  selection: boolean;
  sort: number;
  /** B1A.4: a key specification of the type. */
  keySpec: boolean;
};

/** The attributes the type assigns at the level of `kind`, by attribute id. */
export async function allowedAttributes(
  kind: OwnerKind,
  typeId: string,
): Promise<Map<string, AllowedAttribute>> {
  const out = new Map<string, AllowedAttribute>();
  if (kind === 'product') {
    const rows = await db
      .select({
        attribute: schema.attribute,
        override: schema.productTypeAttribute.value_required_override,
        sort: schema.productTypeAttribute.sort_order,
        keySpec: schema.productTypeAttribute.is_key_spec,
      })
      .from(schema.productTypeAttribute)
      .innerJoin(
        schema.attribute,
        sql`${schema.attribute.id} = ${schema.productTypeAttribute.attribute_id}`,
      )
      .where(sql`${schema.productTypeAttribute.product_type_id} = ${typeId}`);
    for (const row of rows) {
      out.set(row.attribute.id, { ...row, selection: false });
    }
    return out;
  }
  if (kind === 'page') {
    const rows = await db
      .select({
        attribute: schema.attribute,
        override: schema.pageTypeAttribute.is_required,
        sort: schema.pageTypeAttribute.sort,
      })
      .from(schema.pageTypeAttribute)
      .innerJoin(
        schema.attribute,
        sql`${schema.attribute.id} = ${schema.pageTypeAttribute.attribute_id}`,
      )
      .where(sql`${schema.pageTypeAttribute.page_type_id} = ${typeId}`);
    for (const row of rows) {
      out.set(row.attribute.id, { ...row, selection: false, keySpec: false });
    }
    return out;
  }
  const rows = await db
    .select({
      attribute: schema.attribute,
      override: schema.productTypeVariantAttribute.value_required_override,
      selection: schema.productTypeVariantAttribute.is_variant_selection,
      sort: schema.productTypeVariantAttribute.sort_order,
      keySpec: schema.productTypeVariantAttribute.is_key_spec,
    })
    .from(schema.productTypeVariantAttribute)
    .innerJoin(
      schema.attribute,
      sql`${schema.attribute.id} = ${schema.productTypeVariantAttribute.attribute_id}`,
    )
    .where(sql`${schema.productTypeVariantAttribute.product_type_id} = ${typeId}`);
  for (const row of rows) out.set(row.attribute.id, row);
  return out;
}

export const isMultiValued = (type: schema.InputType): boolean =>
  type === 'multiselect' || type === 'multi_reference';

export type HeldRow = { attributeId: string; sort: number; value: ValueRow };

/** What an owner holds for `attributeIds` (all attributes when null), in the order it was entered. */
export async function heldRows(
  kind: OwnerKind,
  ownerIds: readonly string[],
  attributeIds: readonly string[] | null,
): Promise<Map<string, HeldRow[]>> {
  const out = new Map<string, HeldRow[]>();
  if (ownerIds.length === 0) return out;
  const table = assignmentTable(kind);
  const filter =
    attributeIds === null ? sql`true` : sql`a.attribute_id = any(${uuidArray(attributeIds)})`;
  const found = await db.execute<ValueRow & { owner_id: string; assignment_sort: number }>(
    sql`select v.*, a.${table.owner} as owner_id, a.sort_order as assignment_sort
      from ${table.name} a join attribute_value v on v.id = a.attribute_value_id
      where a.${table.owner} = any(${uuidArray(ownerIds)}) and ${filter}
      order by a.sort_order, v.sort_order, v.id`,
  );
  for (const row of found.rows) {
    const { owner_id: ownerId, assignment_sort: sort, ...value } = row;
    const list = out.get(ownerId) ?? [];
    list.push({ attributeId: value.attribute_id, sort, value: value });
    out.set(ownerId, list);
  }
  return out;
}

/** The stable key a value has in the selection signature (§8.3); null for types that cannot be an axis. */
export function selectionKey(type: schema.InputType, value: ValueRow): string | null {
  if (type === 'dropdown' || type === 'swatch' || type === 'boolean') return value.id;
  if (type === 'numeric') {
    return value.numeric_value_base === null ? null : canonical(decimal(value.numeric_value_base));
  }
  return null;
}

const REFERENCE_FIELDS = [
  ['reference_product_id', 'product'],
  ['reference_variant_id', 'product_variant'],
  ['reference_category_id', 'category'],
  ['reference_collection_id', 'collection'],
  ['reference_page_id', 'page'],
  ['reference_brand_id', 'brand'],
] as const;

/** The value as an event payload (§10.2): a slug for choices, the label of an owned value, the target id of a reference. */
export function describeValue(type: schema.InputType, value: ValueRow): string {
  if (type === 'rich_text') return value.name;
  for (const [field, entity] of REFERENCE_FIELDS) {
    const target = value[field];
    if (target) return encodePublicId(REFERENCE_PREFIX[entity], target);
  }
  if (type === 'boolean') return value.boolean_value === true ? 'true' : 'false';
  return value.slug ?? value.name;
}

/** One value or a list, or null, as `{ old, new }` carries it. */
export function describeHeld(
  attribute: Pick<AttributeRow, 'input_type'>,
  rows: readonly HeldRow[],
) {
  if (rows.length === 0) return null;
  const parts = rows.map((row) => describeValue(attribute.input_type, row.value));
  return isMultiValued(attribute.input_type) ? parts : (parts[0] ?? null);
}

/** Refreshes the `usage_count` cache of values. */
export async function refreshUsage(valueIds: readonly string[]): Promise<void> {
  if (valueIds.length === 0) return;
  await db.execute(
    sql`update attribute_value v set usage_count =
        (select count(*) from product_attribute_value a where a.attribute_value_id = v.id)
        + (select count(*) from variant_attribute_value b where b.attribute_value_id = v.id)
        + (select count(*) from page_attribute_value c where c.attribute_value_id = v.id)
      where v.id = any(${uuidArray([...new Set(valueIds)])})`,
  );
}

/** A selection axis of a type with how the storefront shows it, in the order of the axes. */
export type SelectionAxis = { attribute: AttributeRow; display: string; sort: number };

/** The selection attributes of the type in `sort_order` (the order of the pickers, BR-F06-30). */
export async function selectionAxesOf(typeId: string): Promise<SelectionAxis[]> {
  const rows = await db
    .select({
      attribute: schema.attribute,
      display: schema.productTypeVariantAttribute.selection_display,
      sort: schema.productTypeVariantAttribute.sort_order,
    })
    .from(schema.productTypeVariantAttribute)
    .innerJoin(
      schema.attribute,
      sql`${schema.attribute.id} = ${schema.productTypeVariantAttribute.attribute_id}`,
    )
    .where(
      sql`${schema.productTypeVariantAttribute.product_type_id} = ${typeId}
        and ${schema.productTypeVariantAttribute.is_variant_selection}`,
    )
    .orderBy(schema.productTypeVariantAttribute.sort_order);
  return rows;
}
