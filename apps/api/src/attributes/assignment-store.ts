import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { canonical, decimal } from './validation/decimal.js';
import { REFERENCE_PREFIX } from './references.js';

// The storage side of the assignment service (F06 §5.10, §5.11): the two assignment tables, the
// owners that hold values and what a held value looks like to the callers (selection keys,
// previews, change payloads). No rules live here; `assignments.ts` decides what may be written.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type OwnerKind = 'product' | 'variant';
export type OwnerRef = { kind: OwnerKind; id: string };

/** The table and owner column of an owner kind. */
export const assignmentTable = (kind: OwnerKind) =>
  kind === 'product'
    ? { name: sql.raw('product_attribute_value'), owner: sql.raw('product_id') }
    : { name: sql.raw('variant_attribute_value'), owner: sql.raw('variant_id') };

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
  /** The owning product (the owner itself for a product). */
  productId: string;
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
