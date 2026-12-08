import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_DIRECT_UPLOAD_BYTES,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { z } from 'zod';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import {
  actorOf,
  auditWrite,
  createAsset,
  findAsset,
  invalid,
  requireAsset,
  settingsRow,
} from './assets.js';
import { loadFolder, mediaError, refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { assetId, folderId, presentAssets } from './present.js';
import {
  extensionOf,
  kindOfMime,
  missingParts,
  multipartPlan,
  nameFromFilename,
  storageFilename,
} from './rules.js';
import type { AssetDefaultsSchema, UploadSession } from '@commerce/contracts';

export type SessionRow = typeof schema.uploadSession.$inferSelect;
type AssetKind = (typeof schema.asset.$inferSelect)['kind'];
type Defaults = z.output<typeof AssetDefaultsSchema>;

/** §5.1 hard ceiling of one object: the multipart limit of the store (5 GiB). */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
const DIRECT_URL_TTL_S = 60 * 60;
export const PART_URL_TTL_S = 24 * 60 * 60;
const DIRECT_SESSION_TTL_H = 24;
const MULTIPART_SESSION_TTL_DAYS = 7;

export const sessionId = (uuid: string): string => encodePublicId('upl', uuid);

export function presentSession(row: SessionRow): UploadSession {
  const total = row.declared_bytes ?? 0;
  const progress =
    row.status === 'completed' || row.status === 'verifying'
      ? 100
      : total === 0
        ? 0
        : Math.min(99, Math.floor((row.received_bytes / total) * 100));
  return {
    id: sessionId(row.id),
    flow: row.flow,
    status: row.status,
    asset_id: row.asset_id === null ? null : assetId(row.asset_id),
    replace_asset_id: row.replace_asset_id === null ? null : assetId(row.replace_asset_id),
    parent_session_id: row.parent_session_id === null ? null : sessionId(row.parent_session_id),
    intended_kind: row.intended_kind,
    filename: row.filename,
    declared_mime_type: row.declared_mime_type,
    declared_bytes: row.declared_bytes,
    declared_checksum_sha256: row.declared_checksum_sha256,
    received_bytes: row.received_bytes,
    progress_percent: progress,
    part_size_bytes: row.part_size_bytes,
    part_count: row.part_count,
    parts: row.parts,
    target_folder_id: row.target_folder_id === null ? null : folderId(row.target_folder_id),
    visibility: row.visibility,
    dedupe_result:
      row.dedupe_result === null
        ? null
        : {
            duplicate_of: assetId(row.dedupe_result.duplicate_of),
            action: row.dedupe_result.action as 'reused' | 'warned',
          },
    source_url: row.source_url,
    zip_options: row.zip_options,
    zip_stats: row.zip_stats,
    error_code: row.error_code,
    error_message: row.error_message,
    expires_at: row.expires_at.toISOString(),
    completed_at: row.completed_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: row.version,
    metadata: row.metadata,
  };
}

export async function loadSession(
  reference: string,
  options: { lock?: boolean } = {},
): Promise<SessionRow> {
  const uuid = decodePublicId('upl', reference);
  const query = uuid
    ? db.select().from(schema.uploadSession).where(eq(schema.uploadSession.id, uuid)).limit(1)
    : undefined;
  const row = query ? (await (options.lock ? query.for('update') : query))[0] : undefined;
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export const stagingKey = (environmentId: string, session: string, filename: string): string =>
  `env/${environmentId}/staging/${session}/${storageFilename(filename)}`;
export const originalKey = (
  environmentId: string,
  asset: string,
  version: number,
  filename: string,
): string =>
  `env/${environmentId}/originals/${asset}/v${String(version)}/${storageFilename(filename)}`;

const sessionAudit = (row: SessionRow) => ({
  flow: row.flow,
  status: row.status,
  asset_id: row.asset_id,
  filename: row.filename,
  declared_bytes: row.declared_bytes,
});

export async function emitSession(
  type: 'upload_session.completed' | 'upload_session.failed',
  row: SessionRow,
  context?: OperationContext,
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: row.id },
    data: presentSession(row),
    actor: context ? actorOf(context) : { type: 'system', id: null },
    ...(context?.via ? { actorVia: context.via } : {}),
    ...(context ? { correlationId: context.requestId } : {}),
  });
}

export async function updateSession(
  id: string,
  patch: Partial<typeof schema.uploadSession.$inferInsert>,
  context?: OperationContext,
): Promise<SessionRow> {
  const actor = context?.principal.actor;
  const [row] = await db
    .update(schema.uploadSession)
    .set({
      ...patch,
      version: sql`${schema.uploadSession.version} + 1`,
      ...(actor ? { updated_by_type: actor.type, updated_by_id: actor.id } : {}),
    })
    .where(eq(schema.uploadSession.id, id))
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return row;
}

/** §8.1.4: an existing, live asset whose file has this SHA-256. */
export async function findDuplicate(
  sha256: string,
  exceptAssetId?: string,
): Promise<string | null> {
  const result = await db.execute<{ id: string }>(sql`
    select a.id from asset a
     where a.deleted_at is null
       and a.status in ('ready', 'processing')
       and ${exceptAssetId === undefined ? sql`true` : sql`a.id <> ${exceptAssetId}::uuid`}
       and (a.checksum_sha256 = ${sha256}
            or exists (select 1 from asset_version v
                        where v.asset_id = a.id and v.is_current
                          and v.uploaded_checksum_sha256 = ${sha256}))
     order by a.created_at asc
     limit 1`);
  return result.rows[0]?.id ?? null;
}

/** Adds tags to an existing asset without touching anything else (reused duplicate, §8.1.4). */
export async function mergeTags(
  assetUuid: string,
  tags: readonly string[] | undefined,
  context: OperationContext,
) {
  if (!tags?.length) return;
  const { normalizeTag } = await import('./rules.js');
  const normalized = [...new Set(tags.map((tag) => normalizeTag(tag)))].filter(
    (tag): tag is string => tag !== null,
  );
  if (normalized.length === 0) return;
  const actor = context.principal.actor;
  await db
    .insert(schema.assetTag)
    .values(
      normalized.map((tag) => ({
        asset_id: assetUuid,
        tag,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`
    update asset set search_tags = coalesce(
      (select string_agg(tag, ' ' order by tag) from asset_tag where asset_id = ${assetUuid}::uuid), '')
     where id = ${assetUuid}::uuid`);
}

export type CreateSessionInput = {
  flow: 'direct' | 'multipart' | 'api_inline';
  filename: string;
  declared_bytes: number;
  declared_mime_type: string;
  declared_checksum_sha256?: string | undefined;
  intended_kind?: AssetKind | undefined;
  target_folder_id?: string | undefined;
  visibility?: 'public' | 'private' | undefined;
  asset_defaults?: Defaults | undefined;
  replace_asset_id?: string | undefined;
  part_size_bytes?: number | undefined;
  change_note?: string | undefined;
  /** F09.8: a ZIP whose entries become assets; no asset is reserved for the archive itself. */
  zip_options?: Record<string, unknown> | undefined;
};

/** §8.1.7 / BR-F09-36: the MIME types of a ZIP import and its size cap (10 GB, store limit 5 GiB). */
export const ZIP_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/zip',
  'application/x-zip-compressed',
]);

export type CreatedSession = {
  row: SessionRow;
  /** The provisional or replaced asset; for a reused duplicate, the existing one. */
  assetUuid: string | null;
  upload:
    | {
        mode: 'direct';
        method: 'PUT';
        url: string;
        headers: Record<string, string>;
        expires_at: string;
      }
    | { mode: 'multipart'; part_size: number; part_count: number }
    | { mode: 'none' };
};

/** §8.1.3 / §8.1.5: validates the declaration, reserves the asset and opens the session. */
export async function createSession(
  input: CreateSessionInput,
  context: OperationContext,
  deps: MediaDependencies,
  audit: AuditWriter,
): Promise<CreatedSession> {
  const settings = await settingsRow();
  const environmentId = context.environment?.id;
  if (!environmentId) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });

  if (input.zip_options !== undefined) {
    return createZipSession(input, context, deps, audit, environmentId);
  }

  // 1. Type: the declared MIME must be allowed (early reject, §8.1.3) and agree with the hint.
  const detected = kindOfMime(settings.allowed_mime_types, input.declared_mime_type);
  if (detected === null) {
    throw new ApiError({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      field: 'declared_mime_type',
      details: { mime_type: input.declared_mime_type },
    });
  }
  if (
    input.intended_kind !== undefined &&
    input.intended_kind !== detected &&
    input.intended_kind !== 'other'
  ) {
    throw new ApiError({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      field: 'intended_kind',
      details: { detected_kind: detected },
    });
  }
  const kind: AssetKind = input.intended_kind ?? detected;

  // 2. Size: the environment's limit for the kind, capped by the plan (F03), and the store's.
  const configured = (settings.max_bytes as Record<string, number | undefined>)[kind];
  const planCap = await deps.entitlements.maxFileBytes(kind);
  const settingsMax = Math.min(configured ?? MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES);
  const max = planCap === null ? settingsMax : Math.min(settingsMax, planCap);
  if (input.declared_bytes > max) {
    const planBinds = planCap !== null && planCap < settingsMax;
    const details = { max_bytes: max, declared_bytes: input.declared_bytes, kind };
    if (planBinds)
      throw new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', field: 'declared_bytes', details });
    throw mediaError('FILE_TOO_LARGE', 'declared_bytes', details, 413);
  }
  const headroom = await deps.entitlements.storageHeadroomBytes();
  if (headroom !== null && input.declared_bytes > headroom) {
    throw new ApiError({
      code: 'QUOTA_EXCEEDED',
      field: 'declared_bytes',
      details: { headroom_bytes: headroom },
    });
  }

  // 3. Flow specifics.
  let plan: { partSize: number; partCount: number } | null = null;
  if (input.flow === 'direct' && input.declared_bytes > MAX_DIRECT_UPLOAD_BYTES) {
    throw invalid('flow', 'use_multipart_above_100_mib');
  }
  if (input.flow === 'multipart') {
    plan = multipartPlan(input.declared_bytes, input.part_size_bytes);
    if (!plan) throw invalid('part_size_bytes', 'part_count_out_of_range');
  }

  // 4. References.
  let folderUuid: string | null = null;
  if (input.target_folder_id !== undefined) {
    folderUuid = decodePublicId('fld', input.target_folder_id) ?? null;
    if (folderUuid === null || !(await loadFolder(folderUuid))) {
      throw invalid('target_folder_id', 'not_found', 'INVALID_REFERENCE');
    }
  }
  let replaced: Awaited<ReturnType<typeof requireAsset>> | null = null;
  if (input.replace_asset_id !== undefined) {
    replaced = await requireAsset(input.replace_asset_id, { lock: true });
    if (replaced.kind === 'external_video') {
      throw mediaError('KIND_MISMATCH', 'replace_asset_id', { asset_kind: replaced.kind });
    }
    if (replaced.kind !== kind && kind !== 'other') {
      throw mediaError('KIND_MISMATCH', 'replace_asset_id', {
        asset_kind: replaced.kind,
        file_kind: kind,
      });
    }
  }
  const defaults = input.asset_defaults ?? {};
  const sessionUuid = newId();
  const actor = context.principal.actor;
  const sessionBase = {
    id: sessionUuid,
    flow: input.flow,
    filename: input.filename,
    declared_mime_type: input.declared_mime_type,
    declared_bytes: input.declared_bytes,
    declared_checksum_sha256: input.declared_checksum_sha256 ?? null,
    intended_kind: input.intended_kind ?? null,
    target_folder_id: folderUuid,
    visibility: input.visibility ?? null,
    asset_defaults: defaults as Record<string, unknown>,
    replace_asset_id: replaced?.id ?? null,
    client: { origin: context.via ? 'mcp' : 'api', ip: context.request.ip },
    created_by_type: actor.type,
    created_by_id: actor.id,
    updated_by_type: actor.type,
    updated_by_id: actor.id,
    ...(input.change_note === undefined ? {} : { metadata: { change_note: input.change_note } }),
  } satisfies Partial<typeof schema.uploadSession.$inferInsert>;

  // 5. Dedupe before anything is stored (§8.1.3): a known checksum may reuse an asset.
  if (
    input.declared_checksum_sha256 !== undefined &&
    replaced === null &&
    settings.dedupe_mode === 'reuse'
  ) {
    const duplicate = await findDuplicate(input.declared_checksum_sha256);
    if (duplicate !== null) {
      await mergeTags(duplicate, defaults.tags, context);
      const [row] = await db
        .insert(schema.uploadSession)
        .values({
          ...sessionBase,
          status: 'completed',
          asset_id: duplicate,
          dedupe_result: { duplicate_of: duplicate, action: 'reused' },
          completed_at: deps.now(),
          received_bytes: 0,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await emitSession('upload_session.completed', row, context);
      return { row, assetUuid: duplicate, upload: { mode: 'none' } };
    }
  }

  // 6. The asset: new in `pending_upload`, or the one being replaced.
  let assetUuid: string;
  if (replaced) {
    assetUuid = replaced.id;
  } else {
    const created = await createAsset(
      {
        kind,
        source: actor.type === 'user' ? 'upload' : 'api',
        name: defaults.name ?? nameFromFilename(input.filename),
        original_filename: input.filename,
        folder_id: folderUuid,
        ...(input.visibility ? { visibility: input.visibility } : {}),
        ...(defaults.alt !== undefined ? { alt: defaults.alt } : {}),
        ...(defaults.title !== undefined ? { title: defaults.title } : {}),
        ...(defaults.tags ? { tags: defaults.tags } : {}),
        ...(defaults.external_reference !== undefined
          ? { external_reference: defaults.external_reference }
          : {}),
        ...(defaults.metadata ? { metadata: defaults.metadata } : {}),
      },
      context,
      audit,
    );
    assetUuid = created.id;
    await applyDefaults(assetUuid, defaults);
  }

  // 7. The session and the storage reservation.
  const key = stagingKey(environmentId, sessionUuid, input.filename);
  const expiresAt =
    input.flow === 'multipart'
      ? new Date(deps.now().getTime() + MULTIPART_SESSION_TTL_DAYS * 86_400_000)
      : new Date(deps.now().getTime() + DIRECT_SESSION_TTL_H * 3_600_000);
  let upload: CreatedSession['upload'] = { mode: 'none' };
  let storageUploadId: string | null = null;
  if (input.flow === 'direct') {
    const signed = await deps.storage.presignPut(key, {
      bytes: input.declared_bytes,
      contentType: input.declared_mime_type,
      ttlSeconds: DIRECT_URL_TTL_S,
    });
    upload = {
      mode: 'direct',
      method: 'PUT',
      url: signed.url,
      headers: signed.headers,
      expires_at: signed.expiresAt.toISOString(),
    };
  } else if (plan) {
    storageUploadId = await deps.storage.createMultipart(key, input.declared_mime_type);
    upload = { mode: 'multipart', part_size: plan.partSize, part_count: plan.partCount };
  }
  const [row] = await db
    .insert(schema.uploadSession)
    .values({
      ...sessionBase,
      status: 'created',
      asset_id: assetUuid,
      staging_key: key,
      storage_upload_id: storageUploadId,
      part_size_bytes: plan?.partSize ?? null,
      part_count: plan?.partCount ?? null,
      expires_at: expiresAt,
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  await auditWrite(audit, context, {
    operation: 'upload_session.create',
    action: 'create',
    resource: { type: 'upload_session', id: row.id, display: row.filename ?? row.id },
    before: null,
    after: sessionAudit(row),
  });
  return { row, assetUuid, upload };
}

/** §8.1.7: the parent session of a ZIP import; the archive is uploaded like any file. */
async function createZipSession(
  input: CreateSessionInput,
  context: OperationContext,
  deps: MediaDependencies,
  audit: AuditWriter,
  environmentId: string,
): Promise<CreatedSession> {
  if (!ZIP_MIME_TYPES.has(input.declared_mime_type)) {
    throw new ApiError({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      field: 'declared_mime_type',
      details: { mime_type: input.declared_mime_type, expected: 'application/zip' },
    });
  }
  if (input.replace_asset_id !== undefined) throw invalid('replace_asset_id', 'not_for_zip');
  if (input.declared_bytes > MAX_UPLOAD_BYTES) {
    throw mediaError('FILE_TOO_LARGE', 'declared_bytes', { max_bytes: MAX_UPLOAD_BYTES });
  }
  if (input.flow === 'direct' && input.declared_bytes > MAX_DIRECT_UPLOAD_BYTES) {
    throw invalid('flow', 'use_multipart_above_100_mib');
  }
  const plan =
    input.flow === 'multipart' ? multipartPlan(input.declared_bytes, input.part_size_bytes) : null;
  if (input.flow === 'multipart' && !plan) {
    throw invalid('part_size_bytes', 'part_count_out_of_range');
  }
  let folderUuid: string | null = null;
  if (input.target_folder_id !== undefined) {
    folderUuid = decodePublicId('fld', input.target_folder_id) ?? null;
    if (folderUuid === null || !(await loadFolder(folderUuid))) {
      throw invalid('target_folder_id', 'not_found', 'INVALID_REFERENCE');
    }
  }
  const sessionUuid = newId();
  const key = stagingKey(environmentId, sessionUuid, input.filename);
  let upload: CreatedSession['upload'];
  let storageUploadId: string | null = null;
  if (plan) {
    storageUploadId = await deps.storage.createMultipart(key, input.declared_mime_type);
    upload = { mode: 'multipart', part_size: plan.partSize, part_count: plan.partCount };
  } else {
    const signed = await deps.storage.presignPut(key, {
      bytes: input.declared_bytes,
      contentType: input.declared_mime_type,
      ttlSeconds: DIRECT_URL_TTL_S,
    });
    upload = {
      mode: 'direct',
      method: 'PUT',
      url: signed.url,
      headers: signed.headers,
      expires_at: signed.expiresAt.toISOString(),
    };
  }
  const actor = context.principal.actor;
  const [row] = await db
    .insert(schema.uploadSession)
    .values({
      id: sessionUuid,
      flow: input.flow,
      status: 'created',
      filename: input.filename,
      declared_mime_type: input.declared_mime_type,
      declared_bytes: input.declared_bytes,
      declared_checksum_sha256: input.declared_checksum_sha256 ?? null,
      target_folder_id: folderUuid,
      visibility: input.visibility ?? null,
      asset_defaults: (input.asset_defaults ?? {}) as Record<string, unknown>,
      zip_options: input.zip_options ?? {},
      zip_stats: { entries_total: 0, entries_done: 0, entries_failed: 0, entries_skipped: 0 },
      staging_key: key,
      storage_upload_id: storageUploadId,
      part_size_bytes: plan?.partSize ?? null,
      part_count: plan?.partCount ?? null,
      client: { origin: context.via ? 'mcp' : 'api', ip: context.request.ip },
      expires_at: new Date(
        deps.now().getTime() +
          (plan ? MULTIPART_SESSION_TTL_DAYS * 86_400_000 : DIRECT_SESSION_TTL_H * 3_600_000),
      ),
      created_by_type: actor.type,
      created_by_id: actor.id,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  await auditWrite(audit, context, {
    operation: 'upload_session.create',
    action: 'create',
    resource: { type: 'upload_session', id: row.id, display: row.filename ?? row.id },
    before: null,
    after: sessionAudit(row),
  });
  return { row, assetUuid: null, upload };
}

/** Focal point and license of `asset_defaults`, which `createAsset` does not take. */
async function applyDefaults(assetUuid: string, defaults: Defaults): Promise<void> {
  const patch: Partial<typeof schema.asset.$inferInsert> = {};
  if (defaults.focal_point) {
    patch.focal_point_x = String(defaults.focal_point.x);
    patch.focal_point_y = String(defaults.focal_point.y);
  }
  if (defaults.license) {
    if (defaults.license.type) patch.license_type = defaults.license.type;
    if (defaults.license.credit !== undefined) patch.credit = defaults.license.credit;
    if (defaults.license.expires_on !== undefined) {
      patch.license_expires_on = defaults.license.expires_on;
      patch.license_status = defaults.license.expires_on === null ? 'none' : 'valid';
    }
  }
  if (Object.keys(patch).length > 0) {
    await db.update(schema.asset).set(patch).where(eq(schema.asset.id, assetUuid));
  }
}

export function assertOpen(
  row: SessionRow,
  deps: MediaDependencies,
  allowed = ['created', 'uploading'],
): void {
  if (!allowed.includes(row.status)) {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { status: row.status, allowed },
    });
  }
  if (row.expires_at.getTime() <= deps.now().getTime()) {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { status: row.status, reason: 'expired' },
    });
  }
}

export type CompleteInput = { parts?: { n: number; etag: string }[] | undefined };

/**
 * §8.1.3 / §8.1.5 completion: assembles a multipart upload, verifies size and checksum, resolves
 * duplicates (§8.1.4), stores the file as a version of the asset and hands it to the pipeline.
 * A failed check throws and leaves the session as it was (the request's transaction rolls back).
 */
export async function completeSession(
  session: SessionRow,
  input: CompleteInput,
  context: OperationContext,
  deps: MediaDependencies,
  audit: AuditWriter,
): Promise<SessionRow> {
  assertOpen(session, deps);
  const environmentId = context.environment?.id;
  const isZip = session.zip_options !== null && session.parent_session_id === null;
  if (!environmentId || session.staging_key === null || (session.asset_id === null && !isZip)) {
    throw new ApiError({ code: 'INTERNAL' });
  }
  const declared = session.declared_bytes ?? 0;

  // Multipart: every part, with the ETag the store knows.
  if (session.flow === 'multipart') {
    const merged = new Map<number, { n: number; etag: string; bytes?: number }>();
    for (const part of session.parts) merged.set(part.n, part);
    for (const part of input.parts ?? []) {
      merged.set(part.n, { ...merged.get(part.n), ...part });
    }
    const all = [...merged.values()];
    const missing = missingParts(session.part_count ?? 0, all);
    if (missing.length > 0) {
      throw mediaError(
        'UPLOAD_INCOMPLETE',
        'parts',
        { missing_parts: missing.slice(0, 1000) },
        422,
      );
    }
    const known = all.every((part) => part.bytes !== undefined);
    const total = all.reduce((sum, part) => sum + (part.bytes ?? 0), 0);
    if (known && total !== declared) {
      throw mediaError('UPLOAD_SIZE_MISMATCH', 'parts', {
        declared_bytes: declared,
        received_bytes: total,
      });
    }
    try {
      await deps.storage.completeMultipart(
        session.staging_key,
        session.storage_upload_id ?? '',
        all.map(({ n, etag }) => ({ n, etag })),
      );
    } catch (error) {
      throw mediaError('UPLOAD_INCOMPLETE', 'parts', {
        reason: 'store_rejected_parts',
        message: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  const stat = await deps.storage.stat(session.staging_key);
  if (!stat) throw mediaError('UPLOAD_INCOMPLETE', undefined, { reason: 'object_missing' });
  if (stat.bytes !== declared) {
    await deps.storage.delete(session.staging_key);
    throw mediaError('UPLOAD_SIZE_MISMATCH', undefined, {
      declared_bytes: declared,
      received_bytes: stat.bytes,
    });
  }
  if (session.declared_checksum_sha256 && session.declared_checksum_sha256 !== stat.sha256) {
    await deps.storage.delete(session.staging_key);
    throw mediaError('CHECKSUM_MISMATCH', undefined, {
      declared: session.declared_checksum_sha256,
    });
  }

  // §8.1.7: the archive waits for the ZIP import runner (`imports.ts`), which creates the entries.
  if (isZip || session.asset_id === null) {
    const uploaded = await updateSession(
      session.id,
      { status: 'uploaded', received_bytes: stat.bytes },
      context,
    );
    await auditWrite(audit, context, {
      operation: 'upload_session.complete',
      action: 'update',
      resource: {
        type: 'upload_session',
        id: uploaded.id,
        display: uploaded.filename ?? uploaded.id,
      },
      before: sessionAudit(session),
      after: sessionAudit(uploaded),
    });
    return uploaded;
  }
  const asset = await requireAsset(assetId(session.asset_id), { lock: true, includeTrashed: true });
  const settings = await settingsRow();
  const replacing = session.replace_asset_id !== null;

  // §8.1.4 dedupe on the verified checksum.
  const duplicate =
    settings.dedupe_mode === 'off' ? null : await findDuplicate(stat.sha256, asset.id);
  let dedupe: SessionRow['dedupe_result'] = null;
  if (duplicate !== null) {
    if (settings.dedupe_mode === 'reuse' && !replacing) {
      await deps.storage.delete(session.staging_key);
      await discardProvisional(asset.id);
      await mergeTags(duplicate, session.asset_defaults['tags'] as string[] | undefined, context);
      const reused = await updateSession(
        session.id,
        {
          status: 'completed',
          asset_id: duplicate,
          received_bytes: stat.bytes,
          dedupe_result: { duplicate_of: duplicate, action: 'reused' },
          completed_at: deps.now(),
        },
        context,
      );
      await emitSession('upload_session.completed', reused, context);
      return reused;
    }
    dedupe = { duplicate_of: duplicate, action: 'warned' };
  }

  // The version row and the final object key.
  const [{ next }] = (
    await db.execute<{ next: number }>(sql`
    select coalesce(max(version_number), 0) + 1 as next from asset_version where asset_id = ${asset.id}::uuid`)
  ).rows as [{ next: number }];
  const filename = session.filename ?? asset.original_filename ?? 'file';
  const finalKey = originalKey(environmentId, asset.id, next, filename);
  await deps.storage.copy(session.staging_key, finalKey);
  await deps.storage.delete(session.staging_key);
  const actor = context.principal.actor;
  const versionId = newId();
  await db.insert(schema.assetVersion).values({
    id: versionId,
    asset_id: asset.id,
    version_number: next,
    storage_key: finalKey,
    original_filename: filename,
    mime_type: session.declared_mime_type ?? 'application/octet-stream',
    declared_mime_type: session.declared_mime_type,
    bytes: stat.bytes,
    uploaded_bytes: stat.bytes,
    checksum_sha256: stat.sha256,
    uploaded_checksum_sha256: stat.sha256,
    scan_status: 'pending',
    upload_session_id: session.id,
    change_note: (session.metadata['change_note'] as string | undefined) ?? null,
    is_current: !replacing,
    created_by_type: actor.type,
    created_by_id: actor.id,
  });
  if (!replacing) {
    await db
      .update(schema.asset)
      .set({
        status: 'processing',
        mime_type: session.declared_mime_type,
        extension: extensionOf(filename),
        bytes: stat.bytes,
        checksum_sha256: stat.sha256,
        current_version_id: versionId,
        version_number: next,
        original_filename: filename,
      })
      .where(eq(schema.asset.id, asset.id));
  }
  // The session stays `verifying` until the pipeline (F09.3) has checked, scanned and cleaned
  // the file; the pipeline completes or fails it (§7.2).
  const done = await updateSession(
    session.id,
    {
      status: 'verifying',
      received_bytes: stat.bytes,
      ...(dedupe ? { dedupe_result: dedupe } : {}),
    },
    context,
  );
  await refreshFolderStats([asset.folder_id]);
  await auditWrite(audit, context, {
    operation: 'upload_session.complete',
    action: 'update',
    resource: { type: 'upload_session', id: done.id, display: done.filename ?? done.id },
    before: sessionAudit(session),
    after: sessionAudit(done),
  });
  await deps.pipeline.enqueue({
    assetId: asset.id,
    versionId,
    reason: replacing ? 'replace' : 'upload',
  });
  return done;
}

/** A provisional asset that never got a file is removed with its tags (§8.1.4 reuse). */
async function discardProvisional(assetUuid: string): Promise<void> {
  const [row] = await db.select().from(schema.asset).where(eq(schema.asset.id, assetUuid)).limit(1);
  await db.delete(schema.assetTag).where(eq(schema.assetTag.asset_id, assetUuid));
  await db.delete(schema.asset).where(eq(schema.asset.id, assetUuid));
  if (row) await refreshFolderStats([row.folder_id]);
}

/**
 * Ends an open session without a file: aborts the store's side, trashes a provisional asset
 * (§7.1) and emits `upload_session.failed`. Used by cancel and by the expiry job.
 */
export async function abandonSession(
  session: SessionRow,
  outcome: { status: 'canceled' | 'expired'; errorCode: string; failureCode: string },
  deps: Pick<MediaDependencies, 'storage'>,
  context?: OperationContext,
): Promise<SessionRow> {
  try {
    if (session.storage_upload_id && session.staging_key) {
      await deps.storage.abortMultipart(session.staging_key, session.storage_upload_id);
    }
    if (session.staging_key) await deps.storage.delete(session.staging_key);
  } catch {
    // Best effort: the store's own lifecycle rule removes stale staging objects.
  }
  if (session.asset_id !== null && session.replace_asset_id === null) {
    const trashed = await db
      .update(schema.asset)
      .set({ status: 'failed', failure_code: outcome.failureCode, deleted_at: sql`now()` })
      .where(
        sql`${schema.asset.id} = ${session.asset_id} and ${schema.asset.status} = 'pending_upload'
            and ${schema.asset.current_version_id} is null and ${schema.asset.deleted_at} is null`,
      )
      .returning({ folder_id: schema.asset.folder_id });
    if (trashed[0]) await refreshFolderStats([trashed[0].folder_id]);
  }
  const row = await updateSession(
    session.id,
    { status: outcome.status, error_code: outcome.errorCode },
    context,
  );
  await emitSession('upload_session.failed', row, context);
  return row;
}

/** Inline bytes of `asset.upload_inline`: the SHA-256 the session declares. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function assetOf(session: SessionRow) {
  if (session.asset_id === null) return null;
  const row = await findAsset(assetId(session.asset_id), { includeTrashed: true });
  if (!row) return null;
  const [presented] = await presentAssets([row]);
  return presented ?? null;
}
