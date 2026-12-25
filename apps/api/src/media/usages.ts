import { ApiError, decodePublicId } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { mediaError } from './folders.js';
import type { MediaUsages } from './ports.js';

/**
 * The usage-maintenance contract of F09 §8.9 for the modules that reference assets.
 *
 * - `syncAssetUsages` / `removeEntityUsages` run in the caller's environment scope and transaction
 *   (BR-F09-60): call them where the referencing change is written.
 * - `registerUsageDetacher` lets the owner remove a reference when an asset is deleted with
 *   `on_usage=detach` (§8.9.3); `registerUsageSource` lets the nightly reconciliation rebuild the
 *   rows of an entity type (§8.9.2).
 */

export type UsageEntity = {
  /** The public id prefix of the entity (02), used when a usage is shown; raw uuid when absent. */
  prefix?: string;
  /** Owner module, for diagnostics. */
  owner: string;
  /** Detach is possible only when the owner registers a handler as well; false = never (blocks delete). */
  detachable: boolean;
  /** Usage entity that may only exist for a private asset (BR-F09-11): blocks making an asset public. */
  privateOnly?: boolean;
  /** Types that issue signed links themselves may reference a private asset in a storefront context (BR-F09-12). */
  signedLink?: boolean;
  /** Path of the entity in the dashboard, with `{id}` replaced by the public id. */
  dashboardPath?: string;
};

/** §8.9.1 initial registry. */
export const USAGE_ENTITIES: Record<string, UsageEntity> = {
  product: { prefix: 'prd', owner: 'F07', detachable: true, dashboardPath: '/products/{id}' },
  product_variant: { prefix: 'var', owner: 'F07', detachable: true, dashboardPath: '/products' },
  digital_content: { owner: 'F07', detachable: false, privateOnly: true, signedLink: true },
  attribute_value: { prefix: 'atv', owner: 'F06', detachable: true },
  category: { prefix: 'cat', owner: 'F08', detachable: true, dashboardPath: '/categories/{id}' },
  collection: { prefix: 'col', owner: 'F08', detachable: true, dashboardPath: '/collections/{id}' },
  brand: { prefix: 'brd', owner: 'F08', detachable: true, dashboardPath: '/brands/{id}' },
  page: { prefix: 'pag', owner: 'F21', detachable: true, dashboardPath: '/pages/{id}' },
  menu_item: { prefix: 'mni', owner: 'F21', detachable: true },
  seo_settings: { owner: 'F21', detachable: true },
  store_settings: { owner: 'F05', detachable: true, dashboardPath: '/settings/store' },
  message_template: { prefix: 'tpl', owner: 'F19', detachable: false },
  product_review: { owner: 'F14', detachable: true },
  loyalty_reward: { owner: 'F20', detachable: true },
  loyalty_tier: { owner: 'F20', detachable: true },
  gdpr_request: { owner: 'F14', detachable: false, privateOnly: true },
  order_invoice: { owner: 'F18', detachable: false, privateOnly: true },
  shipment_label: { owner: 'F17', detachable: false, privateOnly: true },
  import_job: { owner: 'F23', detachable: false, privateOnly: true },
  export_job: { owner: 'F23', detachable: false, privateOnly: true },
};

/** New modules register their entity types in code (§8.9.1); unknown types are `INVALID`. */
export function registerUsageEntity(type: string, entity: UsageEntity): void {
  USAGE_ENTITIES[type] = entity;
}

export function privateOnlyTypes(): string[] {
  return Object.entries(USAGE_ENTITIES)
    .filter(([, entity]) => entity.privateOnly === true)
    .map(([type]) => type);
}

export type UsageRef = {
  /** `ast_…` or the raw uuid. */
  assetId: string;
  locale?: string | null;
  subRef?: string | null;
};

export type SyncInput = {
  entityType: string;
  /** Raw uuid of the referencing entity. */
  entityId: string;
  field: string;
  refs: readonly UsageRef[];
  isStorefrontVisible?: boolean;
  actor?: { type: 'user' | 'api_key' | 'app' | 'system'; id: string | null };
};

function toUuid(id: string): string {
  const uuid = id.startsWith('ast_') ? decodePublicId('ast', id) : id;
  if (uuid === undefined || !/^[0-9a-f-]{36}$/i.test(uuid)) {
    throw mediaError('ASSET_NOT_FOUND', 'asset_id', { asset_id: id });
  }
  return uuid.toLowerCase();
}

const keyOf = (r: { assetId: string; locale?: string | null; subRef?: string | null }) =>
  `${r.assetId}\u0000${r.locale ?? ''}\u0000${r.subRef ?? ''}`;

/** Recomputes the cached `usage_count` of assets from the rows of the index. */
async function recount(assetIds: readonly string[], touched: ReadonlySet<string>): Promise<void> {
  if (assetIds.length === 0) return;
  const list = sql.join(
    assetIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await db.execute(sql`
    update asset a
       set usage_count = (select count(*)::int from asset_usage u where u.asset_id = a.id)
     where a.id in (${list})`);
  const added = [...touched];
  if (added.length > 0) {
    await db.execute(sql`
      update asset set last_used_at = now()
       where id in (${sql.join(
         added.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
  }
}

/**
 * `asset_usage.sync` (§8.9.2): makes the references of one field of one entity equal to `refs`.
 * Added references need a live, non-failed asset, and a private asset only where the entity type
 * issues signed links or the usage is not storefront-visible (BR-F09-12). Removing a reference
 * never fails. The cached `usage_count` is recomputed in the same transaction.
 */
export async function syncAssetUsages(
  input: SyncInput,
): Promise<{ added: number; removed: number }> {
  const entity = USAGE_ENTITIES[input.entityType];
  if (!entity)
    throw mediaError('UNKNOWN_USAGE_ENTITY', 'entity_type', { entity_type: input.entityType }, 400);
  if (input.field.length === 0 || input.field.length > 128) {
    throw new ApiError({ code: 'INVALID', field: 'field', details: { reason: 'length' } });
  }
  const visible = input.isStorefrontVisible ?? true;
  const desired = new Map<
    string,
    { assetId: string; locale: string | null; subRef: string | null }
  >();
  for (const ref of input.refs) {
    const normalized = {
      assetId: toUuid(ref.assetId),
      locale: ref.locale ?? null,
      subRef: ref.subRef ?? null,
    };
    desired.set(keyOf(normalized), normalized);
  }
  const current = await db
    .select()
    .from(schema.assetUsage)
    .where(
      sql`${schema.assetUsage.entity_type} = ${input.entityType} and ${schema.assetUsage.entity_id} = ${input.entityId} and ${schema.assetUsage.field} = ${input.field}`,
    );
  const have = new Map(
    current.map((row) => [
      keyOf({ assetId: row.asset_id, locale: row.locale, subRef: row.sub_ref }),
      row,
    ]),
  );
  const toAdd = [...desired].filter(([key]) => !have.has(key)).map(([, value]) => value);
  const toRemove = [...have].filter(([key]) => !desired.has(key)).map(([, row]) => row);
  const changed = new Set<string>([
    ...toAdd.map((r) => r.assetId),
    ...toRemove.map((r) => r.asset_id),
  ]);

  if (toAdd.length > 0) {
    // Ordered locks avoid deadlocks between concurrent syncs; FOR SHARE keeps a delete from racing the insert.
    const ids = [...new Set(toAdd.map((r) => r.assetId))].sort();
    const assets = await db
      .select({
        id: schema.asset.id,
        deleted_at: schema.asset.deleted_at,
        visibility: schema.asset.visibility,
        status: schema.asset.status,
      })
      .from(schema.asset)
      .where(inArray(schema.asset.id, ids))
      .orderBy(schema.asset.id)
      .for('share');
    const byId = new Map(assets.map((a) => [a.id, a]));
    for (const ref of toAdd) {
      const asset = byId.get(ref.assetId);
      if (!asset) throw mediaError('ASSET_NOT_FOUND', 'asset_id', { asset_id: ref.assetId });
      if (asset.deleted_at !== null)
        throw mediaError('ASSET_DELETED', 'asset_id', { asset_id: ref.assetId }, 409);
      if (asset.visibility === 'private' && visible && entity.signedLink !== true) {
        throw mediaError('ASSET_PRIVATE', 'asset_id', { asset_id: ref.assetId });
      }
      if (asset.status === 'failed' || asset.status === 'quarantined') {
        throw mediaError('ASSET_NOT_READY', 'asset_id', { asset_id: ref.assetId });
      }
    }
    await db.insert(schema.assetUsage).values(
      toAdd.map((ref) => ({
        asset_id: ref.assetId,
        entity_type: input.entityType,
        entity_id: input.entityId,
        field: input.field,
        locale: ref.locale,
        sub_ref: ref.subRef,
        is_storefront_visible: visible,
        created_by_type: input.actor?.type ?? null,
        created_by_id: input.actor?.id ?? null,
      })),
    );
  }
  if (toRemove.length > 0) {
    await db.delete(schema.assetUsage).where(
      inArray(
        schema.assetUsage.id,
        toRemove.map((row) => row.id),
      ),
    );
  }
  // Rows that stay but whose visibility flag changed.
  const flagged = current.filter(
    (row) =>
      desired.has(keyOf({ assetId: row.asset_id, locale: row.locale, subRef: row.sub_ref })) &&
      row.is_storefront_visible !== visible,
  );
  if (flagged.length > 0) {
    await db
      .update(schema.assetUsage)
      .set({ is_storefront_visible: visible })
      .where(
        inArray(
          schema.assetUsage.id,
          flagged.map((row) => row.id),
        ),
      );
  }
  await recount([...changed].sort(), new Set(toAdd.map((r) => r.assetId)));
  return { added: toAdd.length, removed: toRemove.length };
}

/** `asset_usage.remove_entity` (§8.9.2): drops every reference of an entity that is gone. Idempotent. */
export async function removeEntityUsages(entityType: string, entityId: string): Promise<number> {
  const removed = await db
    .delete(schema.assetUsage)
    .where(
      sql`${schema.assetUsage.entity_type} = ${entityType} and ${schema.assetUsage.entity_id} = ${entityId}`,
    )
    .returning({ asset_id: schema.assetUsage.asset_id });
  await recount([...new Set(removed.map((r) => r.asset_id))].sort(), new Set());
  return removed.length;
}

// ---------------------------------------------------------------------------------------------
// Detach (§8.9.3)

export type DetachRequest = {
  entityId: string;
  field: string;
  assetId: string;
  subRef: string | null;
  locale: string | null;
};
/**
 * Removes the reference from the owner's data and calls `syncAssetUsages` so the row disappears.
 * Runs in the caller's transaction as the system actor.
 */
export type UsageDetacher = (request: DetachRequest) => Promise<void>;
const detachers = new Map<string, UsageDetacher>();

export function registerUsageDetacher(entityType: string, handler: UsageDetacher): void {
  detachers.set(entityType, handler);
}
export function usageDetacher(entityType: string): UsageDetacher | undefined {
  const entity = USAGE_ENTITIES[entityType];
  return entity?.detachable === true ? detachers.get(entityType) : undefined;
}
/** Test support. */
export function clearUsageHandlers(): void {
  detachers.clear();
  sources.clear();
}

// ---------------------------------------------------------------------------------------------
// Reconciliation (§8.9.2)

export type UsageSourceRef = {
  entityId: string;
  field: string;
  assetId: string;
  locale?: string | null;
  subRef?: string | null;
  isStorefrontVisible?: boolean;
};
/** `list_asset_refs`: every reference of one entity type in the current environment scope. */
export type UsageSource = () => Promise<readonly UsageSourceRef[]>;
const sources = new Map<string, UsageSource>();

export function registerUsageSource(entityType: string, source: UsageSource): void {
  sources.set(entityType, source);
}

/**
 * Rebuilds the rows of every registered entity type from its owner and recomputes all cached
 * counts, in the current environment scope. Returns how many rows were corrected
 * (`media.usage_drift`).
 */
export async function reconcileEnvironmentUsages(): Promise<{ drift: number }> {
  let drift = 0;
  for (const [entityType, source] of sources) {
    const refs = await source();
    const wanted = new Map<string, UsageSourceRef & { assetId: string }>();
    for (const ref of refs) {
      const normalized = { ...ref, assetId: toUuid(ref.assetId) };
      wanted.set(`${ref.entityId}\u0000${ref.field}\u0000${keyOf(normalized)}`, normalized);
    }
    const rows = await db
      .select()
      .from(schema.assetUsage)
      .where(sql`${schema.assetUsage.entity_type} = ${entityType}`);
    const seen = new Set<string>();
    const stale: string[] = [];
    for (const row of rows) {
      const key = `${row.entity_id}\u0000${row.field}\u0000${keyOf({ assetId: row.asset_id, locale: row.locale, subRef: row.sub_ref })}`;
      if (wanted.has(key)) seen.add(key);
      else stale.push(row.id);
    }
    const missing = [...wanted].filter(([key]) => !seen.has(key)).map(([, ref]) => ref);
    if (stale.length > 0)
      await db.delete(schema.assetUsage).where(inArray(schema.assetUsage.id, stale));
    if (missing.length > 0) {
      // Orphans (assets purged meanwhile) are skipped: the owner's reference is dangling, not ours to fix.
      const ids = [...new Set(missing.map((m) => m.assetId))];
      const live = new Set(
        (
          await db
            .select({ id: schema.asset.id })
            .from(schema.asset)
            .where(inArray(schema.asset.id, ids))
        ).map((r) => r.id),
      );
      const insertable = missing.filter((m) => live.has(m.assetId));
      if (insertable.length > 0) {
        await db
          .insert(schema.assetUsage)
          .values(
            insertable.map((ref) => ({
              asset_id: ref.assetId,
              entity_type: entityType,
              entity_id: ref.entityId,
              field: ref.field,
              locale: ref.locale ?? null,
              sub_ref: ref.subRef ?? null,
              is_storefront_visible: ref.isStorefrontVisible ?? true,
            })),
          )
          .onConflictDoNothing();
      }
    }
    drift += stale.length + missing.length;
  }
  const counted = await db.execute<{ n: number }>(sql`
    with fixed as (
      update asset a
         set usage_count = c.n
        from (select a2.id, (select count(*)::int from asset_usage u where u.asset_id = a2.id) as n from asset a2) c
       where a.id = c.id and a.usage_count <> c.n
       returning 1)
    select count(*)::int as n from fixed`);
  drift += counted.rows[0]?.n ?? 0;
  return { drift };
}

// ---------------------------------------------------------------------------------------------
// The port the rest of the media module reads

/** `MediaUsages` over the index (replaces the F09.1 stub). */
export class DatabaseUsages implements MediaUsages {
  async privateOnlyContexts(assetId: string): Promise<string[]> {
    const types = privateOnlyTypes();
    if (types.length === 0) return [];
    const rows = await db
      .selectDistinct({ entity_type: schema.assetUsage.entity_type })
      .from(schema.assetUsage)
      .where(
        sql`${schema.assetUsage.asset_id} = ${assetId} and ${inArray(schema.assetUsage.entity_type, types)}`,
      );
    return rows.map((row) => row.entity_type);
  }
}
