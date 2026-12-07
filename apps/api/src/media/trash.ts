import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { randomUUID } from 'node:crypto';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { requireAsset, settingsRow } from './assets.js';
import { mediaError, refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { assetId, presentAssets, type AssetRow } from './present.js';
import { reconcileEnvironmentUsages, USAGE_ENTITIES, usageDetacher } from './usages.js';

/** Who acts and where: the operation context, or the system when a job runs. */
export type TrashActor = {
  actor: { type: string; id: string | null };
  organizationId: string;
  storeId: string | null;
  environmentId: string;
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
  via?: Record<string, unknown> | undefined;
};

export function actorFromContext(context: OperationContext): TrashActor {
  const environment = context.environment;
  if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return {
    actor: context.principal.actor,
    organizationId: environment.organizationId,
    storeId: environment.storeId,
    environmentId: environment.id,
    requestId: context.requestId,
    ip: context.request.ip,
    userAgent: context.request.userAgent,
    via: context.via,
  };
}

type Deps = Pick<MediaDependencies, 'storage' | 'cdn'>;
export type OnUsage = 'block' | 'detach';

const eventActor = (a: TrashActor) =>
  ({ type: a.actor.type, id: a.actor.id }) as { type: 'user'; id: string };

async function audit(
  writer: AuditWriter,
  a: TrashActor,
  operation: string,
  action: 'update' | 'delete',
  row: AssetRow,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<void> {
  await writer.write({
    operation,
    action,
    organizationId: a.organizationId,
    storeId: a.storeId,
    environmentId: a.environmentId,
    resource: { type: 'asset', id: row.id, display: row.name },
    actor: a.actor,
    before,
    after,
    requestId: a.requestId,
    ip: a.ip ?? null,
    userAgent: a.userAgent ?? null,
    via: a.via,
  });
}

export type UsageRow = typeof schema.assetUsage.$inferSelect;

export function describeUsage(row: UsageRow) {
  const entity = USAGE_ENTITIES[row.entity_type];
  return {
    entity_type: row.entity_type,
    entity_id: entity?.prefix ? encodePublicId(entity.prefix, row.entity_id) : row.entity_id,
    field: row.field,
    locale: row.locale,
    sub_ref: row.sub_ref,
    detachable: usageDetacher(row.entity_type) !== undefined,
  };
}

/**
 * `asset.delete` (BR-F09-61): trashes one asset. `block` refuses while usages exist; `detach` asks
 * each owning module to remove its reference first (in this transaction, so a failure leaves
 * everything as it was) and fails with `DETACH_INCOMPLETE` when a usage cannot be detached.
 */
export async function trashAsset(
  reference: string,
  onUsage: OnUsage | undefined,
  a: TrashActor,
  deps: Deps,
  writer: AuditWriter,
): Promise<{ detached: number; row: AssetRow }> {
  const row = await requireAsset(reference, { lock: true });
  const settings = await settingsRow();
  const policy: OnUsage = onUsage ?? settings.delete_policy;
  const usages = await db
    .select()
    .from(schema.assetUsage)
    .where(eq(schema.assetUsage.asset_id, row.id))
    .orderBy(schema.assetUsage.created_at, schema.assetUsage.id);
  let detached = 0;
  if (usages.length > 0) {
    if (policy === 'block') {
      throw new ApiError({
        code: 'DEPENDENCY',
        details: { total: usages.length, usages: usages.slice(0, 50).map(describeUsage) },
      });
    }
    const blocking = usages.filter((u) => usageDetacher(u.entity_type) === undefined);
    if (blocking.length > 0) {
      throw mediaError(
        'DETACH_INCOMPLETE',
        'id',
        { failure_code: 'DETACH_INCOMPLETE', usages: blocking.slice(0, 50).map(describeUsage) },
        409,
      );
    }
    for (const usage of usages) {
      const handler = usageDetacher(usage.entity_type);
      await handler?.({
        entityId: usage.entity_id,
        field: usage.field,
        assetId: row.id,
        subRef: usage.sub_ref,
        locale: usage.locale,
      });
    }
    const remaining = await db
      .select()
      .from(schema.assetUsage)
      .where(eq(schema.assetUsage.asset_id, row.id));
    if (remaining.length > 0) {
      throw mediaError(
        'DETACH_INCOMPLETE',
        'id',
        { failure_code: 'DETACH_INCOMPLETE', usages: remaining.slice(0, 50).map(describeUsage) },
        409,
      );
    }
    detached = usages.length;
  }
  const [trashed] = await db
    .update(schema.asset)
    .set({
      deleted_at: sql`now()`,
      deleted_by_type: a.actor.type as 'user',
      deleted_by_id: a.actor.id,
      purge_after: sql`now() + make_interval(days => ${settings.trash_retention_days})`,
      usage_count: 0,
      updated_at: sql`now()`,
      version: sql`${schema.asset.version} + 1`,
    })
    .where(eq(schema.asset.id, row.id))
    .returning();
  if (!trashed) throw new ApiError({ code: 'NOT_FOUND' });
  await refreshFolderStats([row.folder_id]);
  await deps.cdn.purge([assetId(row.id)]).catch(() => undefined);
  await emitEvent({
    type: 'asset.deleted',
    subject: { id: row.id },
    data: { asset_id: assetId(row.id), kind: row.kind, detached_usages: detached },
    actor: eventActor(a),
    ...(a.via ? { actorVia: a.via } : {}),
    correlationId: a.requestId,
  });
  await audit(
    writer,
    a,
    'asset.delete',
    'delete',
    row,
    { deleted_at: null, usage_count: row.usage_count },
    { deleted_at: trashed.deleted_at?.toISOString() ?? null, detached_usages: detached },
  );
  return { detached, row: trashed };
}

/** `asset.restore`: a trashed asset returns; its folder is gone → library root (FK set null). */
export async function restoreAsset(
  reference: string,
  a: TrashActor,
  writer: AuditWriter,
): Promise<AssetRow> {
  const row = await requireAsset(reference, { lock: true, includeTrashed: true });
  if (row.deleted_at === null) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'not_trashed' } });
  }
  const [restored] = await db
    .update(schema.asset)
    .set({
      deleted_at: null,
      deleted_by_type: null,
      deleted_by_id: null,
      purge_after: null,
      updated_at: sql`now()`,
      version: sql`${schema.asset.version} + 1`,
    })
    .where(eq(schema.asset.id, row.id))
    .returning();
  if (!restored) throw new ApiError({ code: 'NOT_FOUND' });
  await refreshFolderStats([restored.folder_id]);
  const [presented] = await presentAssets([restored]);
  await emitEvent({
    type: 'asset.restored',
    subject: { id: row.id },
    data: presented ?? ({} as never),
    actor: eventActor(a),
    ...(a.via ? { actorVia: a.via } : {}),
    correlationId: a.requestId,
  });
  await audit(
    writer,
    a,
    'asset.restore',
    'update',
    row,
    { deleted_at: row.deleted_at.toISOString() },
    { deleted_at: null },
  );
  return restored;
}

/**
 * Permanent deletion of a trashed asset (BR-F09-62): stored objects of every version and
 * rendition, the CDN entries, then the row (versions, renditions, translations and tags cascade).
 * Refuses while a usage exists. Storage errors abort before any row is touched.
 */
export async function purgeAsset(
  row: AssetRow,
  a: TrashActor,
  deps: Deps,
  writer: AuditWriter,
): Promise<number> {
  if (row.deleted_at === null) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'not_trashed' } });
  }
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.assetUsage)
    .where(eq(schema.assetUsage.asset_id, row.id));
  if (n > 0) {
    const usages = await db
      .select()
      .from(schema.assetUsage)
      .where(eq(schema.assetUsage.asset_id, row.id))
      .limit(50);
    throw new ApiError({
      code: 'DEPENDENCY',
      details: { total: n, usages: usages.map(describeUsage) },
    });
  }
  const versions = await db
    .select({ key: schema.assetVersion.storage_key, bytes: schema.assetVersion.bytes })
    .from(schema.assetVersion)
    .where(eq(schema.assetVersion.asset_id, row.id));
  const renditions = await db
    .select({ key: schema.assetRendition.storage_key, bytes: schema.assetRendition.bytes })
    .from(schema.assetRendition)
    .where(eq(schema.assetRendition.asset_id, row.id));
  const keys = [
    ...versions.map((v) => v.key),
    ...renditions.flatMap((r) => (r.key ? [r.key] : [])),
  ];
  const freed =
    versions.reduce((sum, v) => sum + (v.bytes ?? 0), 0) +
    renditions.reduce((sum, r) => sum + (r.bytes ?? 0), 0);
  for (const key of keys) await deps.storage.delete(key);
  await db.delete(schema.asset).where(eq(schema.asset.id, row.id));
  await deps.cdn.purge([assetId(row.id)]).catch(() => undefined);
  await emitEvent({
    type: 'asset.purged',
    subject: { id: row.id },
    data: { asset_id: assetId(row.id), kind: row.kind, bytes_freed: freed },
    actor: eventActor(a),
    ...(a.via ? { actorVia: a.via } : {}),
    correlationId: a.requestId,
  });
  await audit(
    writer,
    a,
    'asset.purge',
    'delete',
    row,
    { name: row.name, bytes_freed: freed },
    null,
  );
  return freed;
}

const systemActor = (job: {
  organizationId: string;
  storeId: string | null;
  environmentId: string;
}): TrashActor => ({
  actor: { type: 'system', id: null },
  organizationId: job.organizationId,
  storeId: job.storeId,
  environmentId: job.environmentId,
  requestId: randomUUID(),
});

/**
 * The purge job (§8.10, hourly): trashed assets past `purge_after` without usages. An asset whose
 * usages reappeared (an integrity breach) is skipped and logged through the returned count.
 */
export async function purgeDueAssets(
  deps: Deps & { now?: () => Date },
  writer: AuditWriter,
  limit = 200,
): Promise<{ purged: number; skipped: number }> {
  const at = (deps.now ?? (() => new Date()))();
  const due = await runCrossEnv('media_purge_scan', async () => {
    const result = await db.execute<{
      id: string;
      environment_id: string;
      organization_id: string;
      store_id: string | null;
    }>(sql`
      select a.id, a.environment_id, e.organization_id, e.store_id
        from asset a join environment e on e.id = a.environment_id
       where a.deleted_at is not null and a.purge_after < ${at}
       order by a.purge_after
       limit ${limit}`);
    return result.rows;
  });
  let purged = 0;
  let skipped = 0;
  for (const item of due) {
    const job = {
      organizationId: item.organization_id,
      storeId: item.store_id,
      environmentId: item.environment_id,
    };
    try {
      await runInScope(
        {
          kind: 'environment',
          organizationId: item.organization_id,
          environmentId: item.environment_id,
        },
        async () => {
          const [row] = await db
            .select()
            .from(schema.asset)
            .where(eq(schema.asset.id, item.id))
            .for('update')
            .limit(1);
          if (!row || row.deleted_at === null) return;
          await purgeAsset(row, systemActor(job), deps, writer);
        },
      );
      purged += 1;
    } catch (error) {
      if (error instanceof ApiError) skipped += 1;
      else throw error;
    }
  }
  return { purged, skipped };
}

/** `asset.empty_trash`: purges up to `limit` trashed assets that have no usages. */
export async function emptyTrash(
  a: TrashActor,
  deps: Deps,
  writer: AuditWriter,
  limit = 500,
): Promise<{ purged: number; remaining: number }> {
  const rows = await db
    .select()
    .from(schema.asset)
    .where(
      sql`${schema.asset.deleted_at} is not null and not exists (select 1 from asset_usage u where u.asset_id = ${schema.asset.id})`,
    )
    .orderBy(schema.asset.deleted_at)
    .limit(limit)
    .for('update');
  for (const row of rows) await purgeAsset(row, a, deps, writer);
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.asset)
    .where(sql`${schema.asset.deleted_at} is not null`);
  await refreshFolderStats([...new Set(rows.map((r) => r.folder_id))]);
  return { purged: rows.length, remaining: n };
}

/** The nightly reconciliation (§8.9.2): every environment with a media library, one scope each. */
export async function reconcileAllUsages(): Promise<{ environments: number; drift: number }> {
  const environments = await runCrossEnv('media_usage_reconcile_scan', async () => {
    const result = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select m.environment_id, e.organization_id
        from media_settings m join environment e on e.id = m.environment_id`);
    return result.rows;
  });
  let drift = 0;
  for (const item of environments) {
    const outcome = await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      () => reconcileEnvironmentUsages(),
    );
    drift += outcome.drift;
  }
  return { environments: environments.length, drift };
}
