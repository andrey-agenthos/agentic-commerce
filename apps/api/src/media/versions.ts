import { ApiError, encodePublicId } from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import { dimensionColumns, requireAsset, settingsRow } from './assets.js';
import { mediaError, refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { presentAssets } from './present.js';
import { queueRenditions } from './renditions.js';
import type { TrashActor } from './trash.js';

export type VersionRow = typeof schema.assetVersion.$inferSelect;

const eventActor = (a: TrashActor) =>
  ({ type: a.actor.type, id: a.actor.id }) as { type: 'user'; id: string };

export function presentVersion(row: VersionRow) {
  return {
    version_number: row.version_number,
    bytes: row.bytes,
    mime_type: row.mime_type,
    original_filename: row.original_filename,
    width: row.width,
    height: row.height,
    duration_ms: row.duration_ms,
    change_note: row.change_note,
    is_current: row.is_current,
    pipeline_state: row.pipeline_state,
    created_at: row.created_at.toISOString(),
    created_by:
      row.created_by_type === null
        ? null
        : { type: row.created_by_type as string, id: row.created_by_id },
    replaced_at: row.replaced_at?.toISOString() ?? null,
    purge_after: row.purge_after?.toISOString() ?? null,
  };
}

export async function listVersions(reference: string) {
  const asset = await requireAsset(reference);
  const rows = await db
    .select()
    .from(schema.assetVersion)
    .where(eq(schema.assetVersion.asset_id, asset.id))
    .orderBy(sql`${schema.assetVersion.version_number} desc`);
  return rows.map(presentVersion);
}

/**
 * `asset.revert_version` (BR-F09-30, AC-F09-15): an earlier version, still stored and fully
 * processed, becomes current again. The one it replaces starts its own retention window.
 */
export async function revertVersion(
  reference: string,
  versionNumber: number,
  a: TrashActor,
  deps: Pick<MediaDependencies, 'cdn'>,
  writer: AuditWriter,
) {
  const asset = await requireAsset(reference, { lock: true });
  const [target] = await db
    .select()
    .from(schema.assetVersion)
    .where(
      and(
        eq(schema.assetVersion.asset_id, asset.id),
        eq(schema.assetVersion.version_number, versionNumber),
      ),
    )
    .limit(1);
  if (!target) throw new ApiError({ code: 'NOT_FOUND', field: 'version_number' });
  if (target.is_current)
    throw mediaError('VERSION_NOT_REVERTIBLE', 'version_number', { reason: 'current' });
  if (target.replaced_at === null || target.pipeline_state !== 'done') {
    throw mediaError('VERSION_NOT_REVERTIBLE', 'version_number', { reason: 'not_superseded' });
  }
  const settings = await settingsRow();
  const at = new Date();
  await db
    .update(schema.assetVersion)
    .set({
      is_current: false,
      replaced_at: at,
      purge_after: new Date(at.getTime() + settings.version_retention_days * 24 * 3600_000),
    })
    .where(
      and(eq(schema.assetVersion.asset_id, asset.id), eq(schema.assetVersion.is_current, true)),
    );
  const [version] = await db
    .update(schema.assetVersion)
    .set({ is_current: true, replaced_at: null, purge_after: null })
    .where(eq(schema.assetVersion.id, target.id))
    .returning();
  if (!version) throw new ApiError({ code: 'INTERNAL' });
  const extension = /\.([A-Za-z0-9]{1,10})$/.exec(version.original_filename)?.[1]?.toLowerCase();
  const [updated] = await db
    .update(schema.asset)
    .set({
      current_version_id: version.id,
      version_number: version.version_number,
      delivery_rev: sql`${schema.asset.delivery_rev} + 1`,
      original_filename: version.original_filename,
      mime_type: version.mime_type,
      ...(extension === undefined ? {} : { extension }),
      bytes: version.bytes,
      checksum_sha256: version.checksum_sha256,
      scan_status: version.scan_status,
      duration_ms: version.duration_ms,
      page_count: version.page_count,
      ...dimensionColumns(version.width, version.height),
      updated_at: sql`now()`,
      version: sql`${schema.asset.version} + 1`,
    })
    .where(eq(schema.asset.id, asset.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'INTERNAL' });
  await queueRenditions(updated, version);
  await deps.cdn.purge([encodePublicId('ast', asset.id)]).catch(() => undefined);
  const [presented] = await presentAssets([updated]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  await emitEvent({
    type: 'asset.file_replaced',
    subject: { id: asset.id },
    data: {
      asset: presented,
      previous_version_number: asset.version_number,
      new_version_number: version.version_number,
      delivery_rev: updated.delivery_rev,
      reverted_from: asset.version_number,
    },
    actor: eventActor(a),
    ...(a.via ? { actorVia: a.via } : {}),
    correlationId: a.requestId,
  });
  await writer.write({
    operation: 'asset.revert_version',
    action: 'update',
    organizationId: a.organizationId,
    storeId: a.storeId,
    environmentId: a.environmentId,
    resource: { type: 'asset', id: asset.id, display: asset.name },
    actor: a.actor,
    before: { version_number: asset.version_number, delivery_rev: asset.delivery_rev },
    after: { version_number: version.version_number, delivery_rev: updated.delivery_rev },
    requestId: a.requestId,
    ip: a.ip ?? null,
    userAgent: a.userAgent ?? null,
    via: a.via,
  });
  await refreshFolderStats([updated.folder_id]);
  return updated;
}

/**
 * The version purge of §8.10: superseded versions whose retention ended lose their stored
 * file and renditions. The current version and versions still in the pipeline are never touched.
 */
export async function purgeExpiredVersions(
  deps: Pick<MediaDependencies, 'storage'> & { now?: () => Date },
  limit = 500,
): Promise<{ purged: number; bytes_freed: number }> {
  const at = (deps.now ?? (() => new Date()))();
  const due = await runCrossEnv('media_version_purge_scan', async () => {
    const result = await db.execute<{
      id: string;
      environment_id: string;
      organization_id: string;
    }>(sql`
      select v.id, v.environment_id, e.organization_id
        from asset_version v join environment e on e.id = v.environment_id
       where v.purge_after is not null and v.purge_after < ${at} and not v.is_current
       order by v.purge_after
       limit ${limit}`);
    return result.rows;
  });
  let purged = 0;
  let freed = 0;
  for (const item of due) {
    await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      async () => {
        const [version] = await db
          .select()
          .from(schema.assetVersion)
          .where(eq(schema.assetVersion.id, item.id))
          .for('update')
          .limit(1);
        if (!version || version.is_current || version.purge_after === null) return;
        const renditions = await db
          .select({ key: schema.assetRendition.storage_key, bytes: schema.assetRendition.bytes })
          .from(schema.assetRendition)
          .where(eq(schema.assetRendition.asset_version_id, version.id));
        for (const key of [
          version.storage_key,
          ...renditions.flatMap((r) => (r.key === null ? [] : [r.key])),
        ]) {
          await deps.storage.delete(key);
        }
        // Renditions go with the version (ON DELETE CASCADE).
        await db.delete(schema.assetVersion).where(eq(schema.assetVersion.id, version.id));
        purged += 1;
        freed += version.bytes + renditions.reduce((sum, r) => sum + (r.bytes ?? 0), 0);
      },
    );
  }
  return { purged, bytes_freed: freed };
}
