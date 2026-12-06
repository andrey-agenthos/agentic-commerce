import { db, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { freezeToManual } from './convert.js';
import { ruleFieldsOf } from './rules.js';
import { findCollection, snapshotOf, col } from './store.js';

// F08 §9.6 `ReferenceRewrite`: rule values name brands, tags, categories and manual collections.
// When one of them is merged or deleted the rules follow (BR-F08-51, BR-F08-52, BR-F08-57).

const FIELDS: Record<'brand' | 'tag' | 'collection' | 'category', readonly string[]> = {
  brand: ['brand'],
  tag: ['tag'],
  collection: ['collection'],
  category: ['category', 'primary_category'],
};

/**
 * Replaces `fromIds` with `toId` (or removes them when `toId` is null) in the rule values of every
 * smart collection. An emptied rule is deleted; a collection left without rules becomes a manual
 * one with its current members frozen. Affected collections are queued for a new run.
 * Returns the ids of the collections that changed.
 */
export async function rewriteRuleValues(
  environmentId: string,
  entity: keyof typeof FIELDS,
  fromIds: readonly string[],
  toId: string | null,
  context: EventContext,
): Promise<string[]> {
  if (fromIds.length === 0) return [];
  const rows = await db.execute<{
    id: string;
    collection_id: string;
    value: { ids?: string[] } & Record<string, unknown>;
  }>(sql`
    select r.id, r.collection_id, r.value from collection_rule r
    where r.environment_id = ${environmentId} and r.field in (${sql.join(
      FIELDS[entity].map((f) => sql`${f}`),
      sql`, `,
    )})
      and r.value -> 'ids' ?| ${sql`array[${sql.join(
        fromIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::text[]`}`);
  const touched = new Set<string>();
  for (const rule of rows.rows) {
    touched.add(rule.collection_id);
    const ids = rule.value.ids ?? [];
    const kept = ids.filter((id) => !fromIds.includes(id));
    const next = toId !== null && !kept.includes(toId) ? [...kept, toId] : kept;
    if (next.length === 0) {
      await db.delete(schema.collectionRule).where(sql`${schema.collectionRule.id} = ${rule.id}`);
    } else {
      await db
        .update(schema.collectionRule)
        .set({ value: { ...rule.value, ids: next }, updated_at: new Date() })
        .where(sql`${schema.collectionRule.id} = ${rule.id}`);
    }
  }
  const changed: string[] = [];
  for (const collectionId of touched) {
    const remaining = await db
      .select()
      .from(schema.collectionRule)
      .where(sql`${schema.collectionRule.collection_id} = ${collectionId}`)
      .orderBy(schema.collectionRule.position);
    // Positions stay dense after a deleted rule: moving down in ascending order never collides.
    for (const [position, rule] of remaining.entries()) {
      if (rule.position === position) continue;
      await db
        .update(schema.collectionRule)
        .set({ position })
        .where(sql`${schema.collectionRule.id} = ${rule.id}`);
    }
    let collection = await findCollection(environmentId, col(collectionId), { lock: true });
    if (remaining.length === 0) {
      collection = await freezeToManual(
        environmentId,
        collection,
        context,
        context.principal.actor,
      );
      // BR-F08-51: the dashboard notification is F25's; the audit entry and event say what happened.
    } else {
      await db
        .update(schema.collection)
        .set({
          rule_fields: ruleFieldsOf(remaining),
          rules_version: sql`${schema.collection.rules_version} + 1`,
          materialization_status: 'pending',
          materialization_attempts: 0,
          version: sql`${schema.collection.version} + 1`,
        })
        .where(sql`${schema.collection.id} = ${collectionId}`);
      collection = await findCollection(environmentId, col(collectionId));
    }
    await emit(context, 'collection.updated', collectionId, await snapshotOf(collection), {
      rules_changed: [false, true],
    });
    changed.push(collectionId);
  }
  return changed;
}
