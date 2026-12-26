import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  type Asset,
  type assetUpdate,
  type StandardErrorCode,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql, type Transaction } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { z } from 'zod';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { loadFolder, mediaError, refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { assetId, presentAssets, type AssetRow, type FolderRow } from './present.js';
import {
  EDITABLE_MEDIA_DETAILS,
  licenseStatusOf,
  normalizeTag,
  orientationOf,
  PRIVATE_ONLY_FOLDER_KEYS,
  SEO_FILENAME_MAX,
  SEO_FILENAME_PATTERN,
  slugifyFilename,
} from './rules.js';

export type AssetPatch = Omit<z.output<typeof assetUpdate.input>, 'id' | 'expected_version'>;
type Row = AssetRow;
export type MediaTransaction = Transaction;

export function invalid(
  field: string,
  reason: string,
  code: StandardErrorCode = 'INVALID',
): ApiError {
  return new ApiError({ code, field, details: { reason } });
}

export function actorOf(context: OperationContext) {
  return { type: context.principal.actor.type as 'user', id: context.principal.actor.id };
}

/** Writes the audit entry of a mutation in the caller's transaction (F02 §8.12). */
export async function auditWrite(
  audit: AuditWriter,
  context: OperationContext,
  entry: {
    operation: string;
    action: 'create' | 'update' | 'delete';
    resource: { type: string; id: string; display?: string };
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  },
): Promise<void> {
  const environment = context.environment;
  if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  await audit.write({
    ...entry,
    organizationId: environment.organizationId,
    storeId: environment.storeId,
    environmentId: environment.id,
    actor: context.principal.actor,
    requestId: context.requestId,
    ip: context.request.ip,
    userAgent: context.request.userAgent,
    via: context.via,
  });
}

/** `ast_…` or `ext:<external_reference>` to the row; undefined when there is none. */
export async function findAsset(
  reference: string,
  options: { lock?: boolean; includeTrashed?: boolean } = {},
): Promise<Row | undefined> {
  let where;
  if (reference.startsWith('ext:')) {
    where = sql`${schema.asset.external_reference} = ${reference.slice(4)} and ${schema.asset.deleted_at} is null`;
  } else {
    const uuid = decodePublicId('ast', reference);
    if (uuid === undefined) return undefined;
    where = eq(schema.asset.id, uuid);
  }
  const query = db.select().from(schema.asset).where(where).limit(1);
  const row = (await (options.lock ? query.for('update') : query))[0];
  if (row && row.deleted_at !== null && options.includeTrashed !== true) return undefined;
  return row;
}

export async function requireAsset(
  reference: string,
  options: { lock?: boolean; includeTrashed?: boolean } = {},
): Promise<Row> {
  const row = await findAsset(reference, options);
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export async function settingsRow(): Promise<typeof schema.mediaSettings.$inferSelect> {
  const row = (await db.select().from(schema.mediaSettings).limit(1))[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND', details: { reason: 'media_not_provisioned' } });
  return row;
}

/** The effective default visibility of uploads into a folder: its own, else the nearest ancestor's, else the environment's (§5.3). */
export async function defaultVisibilityFor(folderId: string | null): Promise<'public' | 'private'> {
  if (folderId !== null) {
    const folder = await loadFolder(folderId);
    if (folder) {
      const chain = folder.path_ids.length
        ? await db
            .select()
            .from(schema.assetFolder)
            .where(inArray(schema.assetFolder.id, folder.path_ids))
        : [];
      const byId = new Map(chain.map((row) => [row.id, row]));
      const ordered: FolderRow[] = [
        folder,
        ...[...folder.path_ids].reverse().flatMap((id) => {
          const found = byId.get(id);
          return found ? [found] : [];
        }),
      ];
      for (const candidate of ordered) {
        if (candidate.default_visibility !== null) return candidate.default_visibility;
      }
    }
  }
  return (await settingsRow()).default_visibility;
}

export type NewAsset = {
  kind: Row['kind'];
  source: Row['source'];
  name: string;
  status?: Row['status'];
  folder_id?: string | null;
  visibility?: Row['visibility'];
  seo_filename?: string;
  original_filename?: string | null;
  source_url?: string | null;
  source_app_id?: string | null;
  external_reference?: string | null;
  alt?: string | null;
  title?: string | null;
  tags?: string[];
  metadata?: Record<string, unknown>;
  /** F09.8: required together with `kind: 'external_video'` (the table checks it). */
  external?: {
    provider: NonNullable<Row['external_provider']>;
    id: string;
    embed_url: string;
    status: NonNullable<Row['external_status']>;
  };
};

/**
 * The one way an asset row is born (F09.2, F09.8 and apps call it): defaults visibility from the
 * folder and settings, derives the filename slug, adds the tags, refreshes the folder, writes the
 * audit entry and emits `asset.created`, all in the caller's transaction (BR-F04-80).
 */
export async function createAsset(
  input: NewAsset,
  context: OperationContext,
  audit: AuditWriter,
): Promise<Row> {
  const folderId = input.folder_id ?? null;
  if (folderId !== null && !(await loadFolder(folderId))) {
    throw invalid('folder_id', 'not_found', 'INVALID_REFERENCE');
  }
  const tags = [...new Set((input.tags ?? []).map((tag) => normalizeTag(tag)))];
  if (tags.some((tag) => tag === null)) throw invalid('tags', 'invalid_tag');
  const visibility = input.visibility ?? (await defaultVisibilityFor(folderId));
  const actor = context.principal.actor;
  const [row] = await db
    .insert(schema.asset)
    .values({
      kind: input.kind,
      source: input.source,
      status: input.status ?? 'pending_upload',
      visibility,
      name: input.name,
      seo_filename: input.seo_filename ?? slugifyFilename(input.name),
      original_filename: input.original_filename ?? null,
      source_url: input.source_url ?? null,
      source_app_id: input.source_app_id ?? null,
      external_reference: input.external_reference ?? null,
      alt: input.alt ?? null,
      alt_source: input.alt === undefined || input.alt === null ? null : 'human',
      title: input.title ?? null,
      folder_id: folderId,
      search_tags: (tags as string[]).join(' '),
      metadata: input.metadata ?? {},
      ...(input.external
        ? {
            external_provider: input.external.provider,
            external_id: input.external.id,
            external_embed_url: input.external.embed_url,
            external_status: input.external.status,
          }
        : {}),
      created_by_type: actor.type,
      created_by_id: actor.id,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  if (tags.length > 0) {
    await db.insert(schema.assetTag).values(
      (tags as string[]).map((tag) => ({
        asset_id: row.id,
        tag,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })),
    );
  }
  await refreshFolderStats([folderId]);
  const [presented] = await presentAssets([row]);
  await emitEvent({
    type: 'asset.created',
    subject: { id: row.id },
    data: presented,
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
  await auditWrite(audit, context, {
    operation: 'asset.create',
    action: 'create',
    resource: { type: 'asset', id: row.id, display: row.name },
    before: null,
    after: auditSnapshot(row),
  });
  return row;
}

const AUDIT_FIELDS = [
  'kind',
  'status',
  'visibility',
  'name',
  'seo_filename',
  'folder_id',
  'alt',
  'title',
  'caption',
  'description',
  'rotation',
  'license_type',
  'license_expires_on',
  'external_reference',
  'delivery_rev',
] as const;

export function auditSnapshot(row: Row): Record<string, unknown> {
  return Object.fromEntries(AUDIT_FIELDS.map((field) => [field, row[field]]));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Applies an `asset.update` change set to a locked row: validates it, writes the row and the tag
 * set, refreshes folder caches, audits and emits `asset.updated`. Returns the new row, or the
 * current one untouched when nothing changed. Used by `asset.update`, `asset.bulk_update` and
 * `asset.move`, so all three follow the same rules.
 */
export async function updateAssetRow(
  current: Row,
  patch: AssetPatch,
  expectedVersion: number | undefined,
  context: OperationContext,
  deps: MediaDependencies,
  audit: AuditWriter,
): Promise<{ row: Row; changed: boolean }> {
  assertExpectedVersion(current.version, expectedVersion);
  const next: Partial<Row> = {};
  const delta: Record<string, [unknown, unknown]> = {};
  const set = <K extends keyof Row>(key: K, value: Row[K]) => {
    if (!same(current[key], value)) {
      next[key] = value;
      delta[key] = [current[key] ?? null, value ?? null];
    }
  };
  let bumpRevision = false;

  if (patch.name !== undefined) set('name', patch.name);
  if (patch.seo_filename !== undefined) {
    if (
      !SEO_FILENAME_PATTERN.test(patch.seo_filename) ||
      patch.seo_filename.length > SEO_FILENAME_MAX
    ) {
      throw invalid('seo_filename', 'invalid_format', 'INVALID_FORMAT');
    }
    set('seo_filename', patch.seo_filename);
  }
  for (const key of ['alt', 'title', 'caption', 'description'] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    set(key, value);
  }
  if (patch.alt !== undefined && !same(current.alt, patch.alt)) {
    // BR-F09-81: a person editing the alt makes it human-written; clearing it forgets the source.
    set('alt_source', patch.alt === null ? null : 'human');
  }

  let newFolder: FolderRow | undefined;
  if (patch.folder_id !== undefined && patch.folder_id !== null) {
    const uuid = decodePublicId('fld', patch.folder_id);
    newFolder = uuid === undefined ? undefined : await loadFolder(uuid);
    if (!newFolder) throw invalid('folder_id', 'not_found', 'INVALID_REFERENCE');
  }
  if (patch.folder_id !== undefined) set('folder_id', newFolder?.id ?? null);

  if (patch.focal_point !== undefined) {
    const x = patch.focal_point === null ? null : patch.focal_point.x.toFixed(4);
    const y = patch.focal_point === null ? null : patch.focal_point.y.toFixed(4);
    if (!same(current.focal_point_x, x) || !same(current.focal_point_y, y)) {
      set('focal_point_x', x);
      set('focal_point_y', y);
      bumpRevision = true;
    }
  }
  if (patch.default_crop !== undefined && !same(current.default_crop, patch.default_crop)) {
    set('default_crop', patch.default_crop);
    bumpRevision = true;
  }
  if (patch.rotation !== undefined && patch.rotation !== current.rotation) {
    set('rotation', patch.rotation);
    bumpRevision = true;
  }

  const folderForRules =
    newFolder ?? (patch.folder_id === undefined ? await currentFolder(current) : undefined);
  const visibility = patch.visibility ?? current.visibility;
  if (patch.visibility !== undefined && patch.visibility !== current.visibility) {
    set('visibility', patch.visibility);
    bumpRevision = true;
  }
  if (
    visibility === 'public' &&
    folderForRules?.system_key &&
    PRIVATE_ONLY_FOLDER_KEYS.has(folderForRules.system_key)
  ) {
    // BR-F09-13: imports, exports, invoices and labels cannot be made public at all.
    if (patch.visibility === 'public' || patch.folder_id !== undefined) {
      throw mediaError('ASSET_IN_PRIVATE_CONTEXT', 'visibility', { reason: 'system_folder' }, 409);
    }
  }
  if (patch.visibility === 'public' && current.visibility === 'private') {
    const blocking = await deps.usages.privateOnlyContexts(current.id);
    if (blocking.length > 0) {
      throw mediaError('ASSET_IN_PRIVATE_CONTEXT', 'visibility', { entity_types: blocking }, 409);
    }
  }

  if (patch.license !== undefined) {
    const license = patch.license;
    if (license.type !== undefined) set('license_type', license.type);
    if (license.credit !== undefined) set('credit', license.credit);
    if (license.copyright_holder !== undefined) set('copyright_holder', license.copyright_holder);
    if (license.url !== undefined) set('license_url', license.url);
    if (license.notes !== undefined) set('rights_notes', license.notes);
    if (license.expires_on !== undefined) {
      if (license.expires_on !== null && Number.isNaN(Date.parse(license.expires_on))) {
        throw invalid('license.expires_on', 'invalid_date', 'INVALID_FORMAT');
      }
      set('license_expires_on', license.expires_on);
    }
  }
  if ('license_expires_on' in next) {
    // BR-F09-72: a new date recomputes the status at once; UTC stands in for the store's day until F09.11.
    const settings = await settingsRow();
    const status = licenseStatusOf(
      next.license_expires_on ?? null,
      settings.license_warning_days,
      deps.now().toISOString().slice(0, 10),
    );
    set('license_status', status);
    if (
      settings.license_expiry_action === 'block_delivery' &&
      (status === 'expired') !== (current.license_status === 'expired')
    ) {
      bumpRevision = true;
    }
  }

  if (patch.external_reference !== undefined) {
    if (
      patch.external_reference !== null &&
      patch.external_reference !== current.external_reference
    ) {
      const taken = await db
        .select({ id: schema.asset.id })
        .from(schema.asset)
        .where(
          sql`${schema.asset.external_reference} = ${patch.external_reference} and ${schema.asset.deleted_at} is null and ${schema.asset.id} <> ${current.id}`,
        )
        .limit(1);
      if (taken.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
    }
    set('external_reference', patch.external_reference);
  }

  if (patch.media_details !== undefined) {
    const allowed = EDITABLE_MEDIA_DETAILS[current.kind] ?? [];
    for (const key of Object.keys(patch.media_details)) {
      if (!allowed.includes(key)) throw invalid(`media_details.${key}`, 'not_editable');
    }
    set('media_details', { ...current.media_details, ...patch.media_details });
  }
  if (patch.metadata !== undefined) set('metadata', patch.metadata);
  if (patch.private_metadata !== undefined) set('private_metadata', patch.private_metadata);

  // Tags replace the whole set (§9.2); the cached search text follows.
  let tagChange: { next: string[]; previous: string[] } | undefined;
  if (patch.tags !== undefined) {
    const normalized = patch.tags.map((tag, index) => {
      const value = normalizeTag(tag);
      if (value === null) throw invalid(`tags[${String(index)}]`, 'invalid_tag', 'INVALID_FORMAT');
      return value;
    });
    const unique = [...new Set(normalized)];
    if (unique.length > 50) throw invalid('tags', 'too_many', 'TOO_LONG');
    const previous = (
      await db
        .select({ tag: schema.assetTag.tag })
        .from(schema.assetTag)
        .where(eq(schema.assetTag.asset_id, current.id))
        .orderBy(schema.assetTag.tag)
    ).map((r) => r.tag);
    if (!same(previous, [...unique].sort())) {
      tagChange = { next: unique, previous };
      delta['tags'] = [previous, [...unique].sort()];
      next.search_tags = unique.join(' ');
    }
  }

  if (Object.keys(next).length === 0 && tagChange === undefined)
    return { row: current, changed: false };

  if (bumpRevision) next.delivery_rev = current.delivery_rev + 1;
  const actor = context.principal.actor;
  const [updated] = await db
    .update(schema.asset)
    .set({
      ...next,
      version: sql`${schema.asset.version} + 1`,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .where(eq(schema.asset.id, current.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'NOT_FOUND' });

  if (tagChange) {
    const actorColumns = { created_by_type: actor.type, created_by_id: actor.id };
    await db.delete(schema.assetTag).where(eq(schema.assetTag.asset_id, current.id));
    if (tagChange.next.length > 0) {
      await db
        .insert(schema.assetTag)
        .values(tagChange.next.map((tag) => ({ asset_id: current.id, tag, ...actorColumns })));
    }
  }
  if ('folder_id' in next) await refreshFolderStats([current.folder_id, updated.folder_id]);

  const [presented] = await presentAssets([updated]);
  await emitEvent({
    type: 'asset.updated',
    subject: { id: updated.id },
    data: presented,
    changes: delta,
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
  await auditWrite(audit, context, {
    operation: 'asset.update',
    action: 'update',
    resource: { type: 'asset', id: updated.id, display: updated.name },
    before: auditSnapshot(current),
    after: auditSnapshot(updated),
  });
  return { row: updated, changed: true };
}

async function currentFolder(row: Row): Promise<FolderRow | undefined> {
  return row.folder_id === null ? undefined : loadFolder(row.folder_id);
}

/** Dimensions changed by the pipeline keep `orientation` in step (F09.3 calls it). */
export function dimensionColumns(width: number | null, height: number | null) {
  return { width, height, orientation: orientationOf(width, height) };
}

export { assetId };
export type { Asset };
