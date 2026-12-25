import { ApiError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { assignmentTable, uuidArray, type OwnerKind, type OwnerRef } from './assignment-store.js';
import type { AttributeEntry } from '../products/ports.js';
import type { AttributeDependencies } from './ports.js';
import { valueSourceHash } from './present.js';
import { environmentOf, findAttribute } from './support.js';
import { validateOwnedValue } from './validation/validate.js';

// F06 §5.13.5 and §5.13.6: a text an owner holds in an attribute, in the other languages. The
// owner's module calls this from its own translate operation, which also audits it.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type TextTranslation = {
  ownerId: string;
  attributeId: string;
  locale: string;
  plain_text: string | null;
  rich_text: Record<string, unknown> | null;
  isOutdated: boolean;
};

/** A unique text or one with a pattern is a code, the same in every language. */
export const isTranslatableText = (
  attribute: Pick<AttributeRow, 'input_type' | 'is_unique' | 'input_config'>,
): boolean =>
  attribute.input_type === 'rich_text' ||
  (attribute.input_type === 'plain_text' &&
    !attribute.is_unique &&
    !attribute.input_config['regex']);

/**
 * Writes the texts in a language; an empty one goes back to the original. The status is that of the
 * whole translation, so the texts that are not named get it too.
 */
export async function translateTexts(
  deps: AttributeDependencies,
  owner: OwnerRef,
  entries: readonly AttributeEntry[],
  into: { locale: string; status: 'draft' | 'published'; translatedBy: 'human' | 'machine' },
  context: OperationContext,
): Promise<void> {
  const environment = environmentOf(context);
  const table = assignmentTable(owner.kind);
  for (const [index, entry] of entries.entries()) {
    const field = `attributes[${String(index)}]`;
    const refuse = (reason: string) =>
      new ApiError({ code: 'INVALID', field: `${field}.attribute`, details: { reason } });
    const attribute = await findAttribute(environment.id, entry.attribute, {
      field: `${field}.attribute`,
    });
    if (!isTranslatableText(attribute)) throw refuse('not_translatable');
    const [value] = (
      await db.execute<ValueRow>(sql`select v.* from ${table.name} a
        join attribute_value v on v.id = a.attribute_value_id
        where a.${table.owner} = ${owner.id}::uuid and a.attribute_id = ${attribute.id}::uuid
        for update of v`)
    ).rows;
    const key = attribute.input_type;
    if (!(key in entry)) throw new ApiError({ code: 'REQUIRED', field: `${field}.${key}` });
    const validated = await validateOwnedValue(
      { attribute, field: `${field}.${key}`, assets: deps.assets, store: deps.store },
      entry[key],
    );
    if (validated.kind === 'clear') {
      if (!value) continue;
      await db.execute(sql`delete from attribute_value_translation
        where attribute_value_id = ${value.id} and locale = ${into.locale}`);
      continue;
    }
    if (!value) throw refuse('no_value');
    const written = {
      name: validated.name,
      plain_text: validated.columns.plain_text ?? null,
      rich_text: validated.columns.rich_text ?? null,
      rich_text_plaintext: validated.columns.rich_text_plaintext ?? null,
      status: into.status,
      translated_by: into.translatedBy,
      source_hash: valueSourceHash(value),
      updated_at: new Date(),
    };
    await db
      .insert(schema.attributeValueTranslation)
      .values({
        environment_id: environment.id,
        attribute_value_id: value.id,
        locale: into.locale,
        ...written,
      })
      .onConflictDoUpdate({
        target: [
          schema.attributeValueTranslation.attribute_value_id,
          schema.attributeValueTranslation.locale,
        ],
        set: written,
      });
  }
  await db.execute(sql`update attribute_value_translation t set status = ${into.status}
    from ${table.name} a
    where a.${table.owner} = ${owner.id}::uuid and t.attribute_value_id = a.attribute_value_id
      and t.locale = ${into.locale} and t.status <> ${into.status}
      and exists (select 1 from attribute_value v where v.id = t.attribute_value_id
        and v.${table.owned} = ${owner.id}::uuid)`);
}

/** The translated texts the owners hold, drafts included. */
export async function textTranslationsOf(
  kind: OwnerKind,
  ownerIds: readonly string[],
): Promise<TextTranslation[]> {
  if (ownerIds.length === 0) return [];
  const table = assignmentTable(kind);
  const found = await db.execute<
    Pick<ValueRow, 'name' | 'plain_text' | 'rich_text' | 'attribute_id'> & {
      owner: string;
      locale: string;
      t_plain_text: string | null;
      t_rich_text: Record<string, unknown> | null;
      source_hash: string;
    }
  >(sql`select a.${table.owner} as owner, v.attribute_id, v.name, v.plain_text, v.rich_text,
      t.locale, t.plain_text as t_plain_text, t.rich_text as t_rich_text, t.source_hash
    from ${table.name} a
    join attribute_value v on v.id = a.attribute_value_id
    join attribute_value_translation t on t.attribute_value_id = v.id
    where a.${table.owner} = any(${uuidArray(ownerIds)})
      and v.value_kind in ('plain_text', 'rich_text')
    order by owner, v.attribute_id, t.locale`);
  return found.rows.map((row) => ({
    ownerId: row.owner,
    attributeId: row.attribute_id,
    locale: row.locale,
    plain_text: row.t_plain_text,
    rich_text: row.t_rich_text,
    isOutdated: row.source_hash !== valueSourceHash(row),
  }));
}
