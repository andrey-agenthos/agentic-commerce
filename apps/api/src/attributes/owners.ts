import { ApiError, attributeError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { selectionSignature } from '../products/rules.js';
import { selectionAxes } from './assignments.js';
import { assignmentTable, refreshUsage, selectionKey, uuidArray } from './assignment-store.js';
import { saveOwnedValue } from './owned.js';
import type { AttributeDependencies, ProductTypeOwners } from './ports.js';
import { validateOwnedValue } from './validation/validate.js';

type AttributeRow = schema.AttributeRow;

/** Signature of every live variant of a type, optionally without one axis (BR-F06-24). */
export async function typeSignatures(
  typeId: string,
  options: { without?: string; remap?: ReadonlyMap<string, string> } = {},
): Promise<Map<string, { productId: string; signature: string | null }>> {
  const out = new Map<string, { productId: string; signature: string | null }>();
  const axes = ((await selectionAxes([typeId])).get(typeId) ?? []).filter(
    (axis) => axis.id !== options.without,
  );
  const variants = await db.execute<{ id: string; product_id: string }>(
    sql`select v.id, v.product_id from product_variant v join product p on p.id = v.product_id
      where p.product_type_id = ${typeId}::uuid and v.deleted_at is null`,
  );
  if (axes.length === 0) {
    for (const variant of variants.rows) {
      out.set(variant.id, { productId: variant.product_id, signature: null });
    }
    return out;
  }
  const held = await db.execute<{
    variant_id: string;
    attribute_id: string;
    id: string;
    value_kind: schema.InputType;
    numeric_value_base: string | null;
  }>(
    sql`select a.variant_id, a.attribute_id, v.id, v.value_kind, v.numeric_value_base
      from variant_attribute_value a join attribute_value v on v.id = a.attribute_value_id
      join product p on p.id = a.product_id
      where p.product_type_id = ${typeId}::uuid and a.attribute_id = any(${uuidArray(axes.map((axis) => axis.id))})`,
  );
  const byVariant = new Map<string, { attributeId: string; key: string }[]>();
  for (const row of held.rows) {
    const plain = selectionKey(row.value_kind, row as unknown as schema.AttributeValueRow);
    if (plain === null) continue;
    // A merge simulation: the sources count as the target (BR-F06-17).
    const key = options.remap?.get(plain) ?? plain;
    byVariant.set(row.variant_id, [
      ...(byVariant.get(row.variant_id) ?? []),
      { attributeId: row.attribute_id, key },
    ]);
  }
  for (const variant of variants.rows) {
    const pairs = byVariant.get(variant.id) ?? [];
    out.set(variant.id, {
      productId: variant.product_id,
      signature: pairs.length === axes.length ? selectionSignature(pairs) : null,
    });
  }
  return out;
}

/** F06.5's `ProductTypeOwners` on the assignment tables and F07's product and variant tables. */
export class DatabaseProductOwners implements ProductTypeOwners {
  constructor(private readonly deps: Pick<AttributeDependencies, 'assets' | 'store'>) {}

  async productCounts(typeIds: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>(typeIds.map((id) => [id, 0]));
    if (typeIds.length === 0) return out;
    const rows = await db.execute<{ id: string; n: number }>(
      sql`select product_type_id as id, count(*)::int as n from product
        where product_type_id = any(${uuidArray(typeIds)}) group by product_type_id`,
    );
    for (const row of rows.rows) out.set(row.id, row.n);
    return out;
  }

  async multiVariantProductCount(typeId: string): Promise<number> {
    const rows = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from (
          select p.id from product p join product_variant v on v.product_id = p.id and v.deleted_at is null
          where p.product_type_id = ${typeId}::uuid and p.deleted_at is null
          group by p.id having count(*) > 1) t`,
    );
    return rows.rows[0]?.n ?? 0;
  }

  async variantCount(typeId: string): Promise<number> {
    const rows = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from product_variant v join product p on p.id = v.product_id
        where p.product_type_id = ${typeId}::uuid and p.deleted_at is null and v.deleted_at is null`,
    );
    return rows.rows[0]?.n ?? 0;
  }

  async assignmentCount(
    typeId: string,
    attributeId: string,
    level: 'product' | 'variant',
  ): Promise<number> {
    const table = assignmentTable(level);
    const rows = await db.execute<{ n: number }>(
      sql`select count(distinct a.${table.owner})::int as n from ${table.name} a
        join product p on p.id = a.product_id
        where p.product_type_id = ${typeId}::uuid and a.attribute_id = ${attributeId}::uuid`,
    );
    return rows.rows[0]?.n ?? 0;
  }

  async selectionCollisions(typeId: string, attributeId: string): Promise<string[]> {
    const signatures = await typeSignatures(typeId, { without: attributeId });
    const seen = new Set<string>();
    const colliding = new Set<string>();
    for (const { productId, signature } of signatures.values()) {
      if (signature === null) continue;
      const key = `${productId}|${signature}`;
      if (seen.has(key)) colliding.add(productId);
      seen.add(key);
    }
    return [...colliding].map((id) => encodePublicId('prd', id));
  }

  async applySelectionDefault(typeId: string, attributeId: string, value: unknown): Promise<void> {
    const [attribute] = await db
      .select()
      .from(schema.attribute)
      .where(sql`${schema.attribute.id} = ${attributeId}`)
      .limit(1);
    if (!attribute) throw new ApiError({ code: 'NOT_FOUND' });
    const missing = await db.execute<{ id: string; product_id: string }>(
      sql`select v.id, v.product_id from product_variant v join product p on p.id = v.product_id
        where p.product_type_id = ${typeId}::uuid and v.deleted_at is null
          and not exists (select 1 from variant_attribute_value x
            where x.variant_id = v.id and x.attribute_id = ${attributeId}::uuid)`,
    );
    if (missing.rows.length === 0) return;
    const token = defaultToken(attribute.input_type, value);
    if (attribute.input_type === 'numeric') {
      await this.applyNumeric(attribute, token, missing.rows);
      return;
    }
    const valueId = await this.findChoice(attribute, token);
    for (const variant of missing.rows) {
      await db.execute(
        sql`insert into variant_attribute_value (environment_id, variant_id, product_id, attribute_id, attribute_value_id, sort_order)
          values (${attribute.environment_id}::uuid, ${variant.id}::uuid, ${variant.product_id}::uuid, ${attribute.id}::uuid, ${valueId}::uuid, 0)
          on conflict do nothing`,
      );
    }
    await refreshUsage([valueId]);
  }

  private async findChoice(attribute: AttributeRow, token: string | boolean): Promise<string> {
    const field = 'default_value_for_existing';
    let where;
    if (typeof token === 'boolean') {
      where = sql`${schema.attributeValue.boolean_value} = ${token}`;
    } else if (token.startsWith('slug:')) {
      where = sql`${schema.attributeValue.slug} = ${token.slice(5)}`;
    } else if (token.startsWith('ext:')) {
      where = sql`${schema.attributeValue.external_reference} = ${token.slice(4)}`;
    } else {
      const id = decodePublicId('atv', token);
      if (!id) throw attributeError('VALUE_NOT_IN_ATTRIBUTE', field);
      where = sql`${schema.attributeValue.id} = ${id}`;
    }
    const [row] = await db
      .select({ id: schema.attributeValue.id })
      .from(schema.attributeValue)
      .where(sql`${schema.attributeValue.attribute_id} = ${attribute.id} and ${where}`)
      .limit(1);
    if (!row) throw attributeError('VALUE_NOT_IN_ATTRIBUTE', field);
    return row.id;
  }

  private async applyNumeric(
    attribute: AttributeRow,
    token: string | boolean,
    variants: readonly { id: string; product_id: string }[],
  ): Promise<void> {
    const validated = await validateOwnedValue(
      {
        attribute,
        field: 'default_value_for_existing',
        assets: this.deps.assets,
        store: this.deps.store,
      },
      token,
    );
    const context = {
      environment: { id: attribute.environment_id },
      principal: { actor: { type: 'system', id: null } },
    } as unknown as Parameters<typeof saveOwnedValue>[0];
    for (const variant of variants) {
      const saved = await saveOwnedValue(
        context,
        attribute,
        { kind: 'variant', id: variant.id },
        validated,
        this.deps.assets,
      );
      if (!saved) continue;
      await db.execute(
        sql`insert into variant_attribute_value (environment_id, variant_id, product_id, attribute_id, attribute_value_id, sort_order)
          values (${attribute.environment_id}::uuid, ${variant.id}::uuid, ${variant.product_id}::uuid, ${attribute.id}::uuid, ${saved.id}::uuid, 0)
          on conflict do nothing`,
      );
    }
  }

  async deleteAssignments(
    typeId: string,
    attributeIds: readonly string[],
    level: 'product' | 'variant',
  ): Promise<void> {
    if (attributeIds.length === 0) return;
    const table = assignmentTable(level);
    const ownerColumn = sql.raw(level === 'product' ? 'owner_product_id' : 'owner_variant_id');
    const owners =
      level === 'product'
        ? sql`select id from product where product_type_id = ${typeId}::uuid`
        : sql`select v.id from product_variant v join product p on p.id = v.product_id where p.product_type_id = ${typeId}::uuid`;
    const removed = await db.execute<{ attribute_value_id: string }>(
      sql`delete from ${table.name} where attribute_id = any(${uuidArray(attributeIds)})
        and ${table.owner} in (${owners}) returning attribute_value_id`,
    );
    const owned = await db.execute<{ id: string; value_kind: string }>(
      sql`delete from attribute_value where attribute_id = any(${uuidArray(attributeIds)})
        and ${ownerColumn} in (${owners}) returning id, value_kind`,
    );
    for (const row of owned.rows) {
      if (row.value_kind === 'file') await this.deps.assets.recordFileUsage(row.id, null);
    }
    await refreshUsage(removed.rows.map((row) => row.attribute_value_id));
  }

  async recomputeSignatures(typeId: string): Promise<void> {
    const signatures = await typeSignatures(typeId);
    // A swap between two variants must not trip the unique index halfway.
    await db.execute(
      sql`update product_variant set selection_signature = null
        where product_id in (select id from product where product_type_id = ${typeId}::uuid)
          and selection_signature is not null`,
    );
    const rows = [...signatures.entries()]
      .filter(([, value]) => value.signature !== null)
      .map(([id, value]) => ({ id, signature: value.signature }));
    for (let at = 0; at < rows.length; at += 1000) {
      await db.execute(
        sql`update product_variant v set selection_signature = d.signature
          from jsonb_to_recordset(${JSON.stringify(rows.slice(at, at + 1000))}::jsonb) as d(id uuid, signature text)
          where v.id = d.id`,
      );
    }
  }
}

/** The default of a new axis as a token: `atv_…`, `slug:x`, a decimal or a boolean. */
function defaultToken(type: schema.InputType, value: unknown): string | boolean {
  let inner = value;
  if (inner && typeof inner === 'object' && type in inner) {
    inner = (inner as Record<string, unknown>)[type];
  }
  if (inner && typeof inner === 'object' && 'value' in inner) {
    inner = inner.value;
  }
  if (typeof inner === 'string' || typeof inner === 'boolean') return inner;
  if (typeof inner === 'number') return String(inner);
  throw new ApiError({
    code: 'INVALID',
    field: 'default_value_for_existing',
    details: { reason: 'invalid_default' },
  });
}
