import { ApiError, attributeError, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { environmentOf } from './support.js';
import { canonical, decimal } from './validation/decimal.js';
import { OWNED_TYPES, type OwnedValue, type ValidatedValue } from './validation/validate.js';
import { urlUniqueKey } from './validation/formats.js';

// Owned value storage (F06 §5.3, §8.6): one `attribute_value` row per (attribute, owner) for the
// free-value types. The assignment service (F06.6) calls `saveOwnedValue` with what
// `validateOwnedValue` returned; nothing else writes these rows.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type OwnerRef = { kind: 'product' | 'variant' | 'page'; id: string };

const OWNER_COLUMN = {
  product: 'owner_product_id',
  variant: 'owner_variant_id',
  page: 'owner_page_id',
} as const;
const OWNER_PREFIX = { product: 'prd', variant: 'var', page: 'pag' } as const;

const ownerColumn = (owner: OwnerRef) => sql.raw(OWNER_COLUMN[owner.kind]);
export const publicOwner = (kind: OwnerRef['kind'], id: string) => ({
  type: kind,
  id: encodePublicId(OWNER_PREFIX[kind], id),
});

export const isOwnedType = (type: schema.InputType): boolean => OWNED_TYPES.includes(type);

/** The uniqueness key of a stored row (§8.6), or null when its value has none. */
export function uniqueKeyOf(type: schema.InputType, row: ValueRow): string | null {
  switch (type) {
    case 'plain_text':
      return row.plain_text === null ? null : row.plain_text.normalize('NFC').trim().toLowerCase();
    case 'numeric':
      return row.numeric_value_base === null ? null : canonical(decimal(row.numeric_value_base));
    case 'url':
      return row.url_value === null ? null : urlUniqueKey(row.url_value);
    case 'email':
      return row.email_value === null ? null : row.email_value.toLowerCase();
    case 'date':
      return row.date_value;
    case 'dropdown':
    case 'multiselect':
    case 'swatch':
    case 'boolean':
    case 'rich_text':
    case 'date_time':
    case 'file':
    case 'reference':
    case 'multi_reference':
      return null;
  }
}

type RowOwners = Pick<ValueRow, 'owner_product_id' | 'owner_variant_id' | 'owner_page_id'>;
/** The owner of an owned value row as `{type, id}`; undefined for a shared row. */
export function ownerOfRow(row: RowOwners): { type: OwnerRef['kind']; id: string } | undefined {
  if (row.owner_product_id) return publicOwner('product', row.owner_product_id);
  if (row.owner_variant_id) return publicOwner('variant', row.owner_variant_id);
  if (row.owner_page_id) return publicOwner('page', row.owner_page_id);
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Uniqueness

/** BR-F06-06: turning `is_unique` on needs every held value to differ; turning it off drops the keys. */
export async function applyUniqueness(
  context: OperationContext,
  attribute: Pick<AttributeRow, 'id' | 'input_type'>,
  enable: boolean,
): Promise<void> {
  const environment = environmentOf(context);
  if (!enable) {
    await db.execute(
      sql`update attribute_value set unique_key = null
        where environment_id = ${environment.id} and attribute_id = ${attribute.id} and unique_key is not null`,
    );
    return;
  }
  const rows = await db
    .select()
    .from(schema.attributeValue)
    .where(
      sql`${schema.attributeValue.environment_id} = ${environment.id}
        and ${schema.attributeValue.attribute_id} = ${attribute.id}`,
    );
  const groups = new Map<string, ValueRow[]>();
  const keyed: { id: string; key: string }[] = [];
  for (const row of rows) {
    const key = uniqueKeyOf(attribute.input_type, row);
    if (key === null) continue;
    keyed.push({ id: row.id, key });
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const duplicates = [...groups.entries()]
    .filter(([, members]) => members.length > 1)
    .slice(0, 100)
    .map(([key, members]) => ({
      value: members[0]?.name ?? key,
      owners: members.flatMap((member) => ownerOfRow(member) ?? []),
    }));
  if (duplicates.length > 0) {
    throw attributeError('ATTRIBUTE_VALUE_NOT_UNIQUE', 'is_unique', { duplicates });
  }
  if (keyed.length > 0) {
    await db.execute(
      sql`update attribute_value v set unique_key = d.key
        from jsonb_to_recordset(${JSON.stringify(keyed)}::jsonb) as d(id uuid, key text)
        where v.id = d.id`,
    );
  }
}

async function assertKeyFree(
  context: OperationContext,
  attribute: Pick<AttributeRow, 'id'>,
  key: string,
  owner: OwnerRef,
  field: string,
): Promise<void> {
  const environment = environmentOf(context);
  const found = await db.execute<RowOwners & { id: string }>(
    sql`select id, owner_product_id, owner_variant_id, owner_page_id from attribute_value
      where environment_id = ${environment.id} and attribute_id = ${attribute.id}
        and unique_key = ${key} and not (${ownerColumn(owner)} is not distinct from ${owner.id}::uuid)
      limit 1`,
  );
  const conflict = found.rows[0];
  if (conflict) {
    throw attributeError('ATTRIBUTE_VALUE_NOT_UNIQUE', field, {
      conflicting_owner: ownerOfRow(conflict),
      // F07 soft-deletes owners and keeps their rows until purge; the flag arrives with F06.6.
      soft_deleted: false,
    });
  }
}

const isUniqueViolation = (error: unknown): boolean => {
  const code = (error as { code?: string; cause?: { code?: string } } | null) ?? {};
  return code.code === '23505' || code.cause?.code === '23505';
};

// ---------------------------------------------------------------------------------------------
// Save and clear

/**
 * Writes the owned value of `owner` for `attribute`: inserts it, replaces what the owner held, or
 * (for a cleared value) removes it. Returns the row, or null when nothing is held afterwards.
 */
export async function saveOwnedValue(
  context: OperationContext,
  attribute: Pick<AttributeRow, 'id' | 'input_type' | 'is_unique'>,
  owner: OwnerRef,
  validated: ValidatedValue,
  files: { recordFileUsage(valueId: string, assetId: string | null): Promise<void> },
  field: string = attribute.input_type,
): Promise<ValueRow | null> {
  const environment = environmentOf(context);
  const existing = (
    await db.execute<ValueRow>(
      sql`select * from attribute_value
        where environment_id = ${environment.id} and attribute_id = ${attribute.id}
          and ${ownerColumn(owner)} = ${owner.id}::uuid for update`,
    )
  ).rows[0];

  if (validated.kind === 'clear') {
    if (existing) {
      await db.execute(sql`delete from attribute_value where id = ${existing.id}`);
      if (attribute.input_type === 'file') await files.recordFileUsage(existing.id, null);
    }
    return null;
  }
  if (!isOwnedType(attribute.input_type)) throw new ApiError({ code: 'INTERNAL' });
  if (validated.uniqueKey !== null) {
    await assertKeyFree(context, attribute, validated.uniqueKey, owner, field);
  }
  const actor = {
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  };
  const columns = columnsOf(validated);
  try {
    // A savepoint, so a concurrent writer's unique violation does not poison the transaction.
    const saved = await db.transaction(async (tx) => {
      if (existing) {
        const [updated] = await tx
          .update(schema.attributeValue)
          .set({
            ...columns,
            name: validated.name,
            unique_key: validated.uniqueKey,
            version: sql`${schema.attributeValue.version} + 1`,
            ...actor,
          })
          .where(sql`${schema.attributeValue.id} = ${existing.id}`)
          .returning();
        return updated;
      }
      const [inserted] = await tx
        .insert(schema.attributeValue)
        .values({
          environment_id: environment.id,
          attribute_id: attribute.id,
          value_kind: attribute.input_type,
          name: validated.name,
          unique_key: validated.uniqueKey,
          [OWNER_COLUMN[owner.kind]]: owner.id,
          ...columns,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actor,
        })
        .returning();
      return inserted;
    });
    if (!saved) throw new ApiError({ code: 'INTERNAL' });
    if (attribute.input_type === 'file') {
      await files.recordFileUsage(saved.id, saved.file_asset_id);
    }
    return saved;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw attributeError('ATTRIBUTE_VALUE_NOT_UNIQUE', field);
    }
    throw error;
  }
}

/** The typed columns of a validated value, with the ones it does not use set to null. */
function columnsOf(validated: OwnedValue) {
  const { date_time_value: dateTime, ...rest } = validated.columns;
  return {
    plain_text: null,
    rich_text: null,
    rich_text_plaintext: null,
    numeric_value: null,
    numeric_value_base: null,
    date_value: null,
    file_asset_id: null,
    url_value: null,
    email_value: null,
    ...rest,
    date_time_value: dateTime === undefined ? null : new Date(dateTime),
  };
}
