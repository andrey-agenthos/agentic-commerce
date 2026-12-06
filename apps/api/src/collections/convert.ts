import { ApiError, MAX_MANUAL_COLLECTION_PRODUCTS } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { EventContext } from '../attributes/support.js';
import { listMembers } from './members.js';
import { applyManualOrder, recountCollection, snapshotOf, type CollectionRow } from './store.js';

/**
 * BR-F08-37: a smart collection becomes manual. The current effective members (the union of the
 * channels) are frozen as manual rows in the current order; the rules and exclusions go.
 */
export async function freezeToManual(
  environmentId: string,
  collection: CollectionRow,
  context: EventContext,
  actor: { type: string; id: string | null },
): Promise<CollectionRow> {
  let members;
  try {
    members = await listMembers({
      environmentId,
      collection,
      channelId: null,
      includeExcluded: false,
      strategy: 'default',
      storefront: false,
      limit: MAX_MANUAL_COLLECTION_PRODUCTS,
      offset: 0,
    });
  } catch (error) {
    // Price sorts need a channel; the frozen order then follows the newest products.
    if (!(error instanceof ApiError)) throw error;
    members = await listMembers({
      environmentId,
      collection: { ...collection, sort_strategy: 'newest' },
      channelId: null,
      includeExcluded: false,
      strategy: 'default',
      storefront: false,
      limit: MAX_MANUAL_COLLECTION_PRODUCTS,
      offset: 0,
    });
  }
  const ordered = members.map((member) => member.id);
  await db.execute(sql`delete from collection_product
    where environment_id = ${environmentId} and collection_id = ${collection.id}`);
  await db
    .delete(schema.collectionRule)
    .where(sql`${schema.collectionRule.collection_id} = ${collection.id}`);
  await db.execute(
    sql`delete from collection_dirty_product where collection_id = ${collection.id}`,
  );
  await applyManualOrder(environmentId, collection.id, ordered, actor);
  const [after] = await db
    .update(schema.collection)
    .set({
      kind: 'manual',
      rule_match: null,
      evaluation_scope: null,
      rule_fields: [],
      rules_version: sql`${schema.collection.rules_version} + 1`,
      materialization_status: 'idle',
      materialization_error: null,
      materialization_attempts: 0,
      materialization_retry_at: null,
      materialization_started_at: null,
      version: sql`${schema.collection.version} + 1`,
    })
    .where(sql`${schema.collection.id} = ${collection.id}`)
    .returning();
  if (!after) throw new ApiError({ code: 'INTERNAL' });
  await recountCollection(environmentId, collection.id);
  return after;
}

export { emit, snapshotOf };
