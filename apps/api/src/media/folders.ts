import { ApiError } from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { FolderRow } from './present.js';
import { MAX_FOLDER_DEPTH } from './rules.js';

/** A domain error of F09 (§9.4, §13): 422 unless the spec gives another status. */
const MESSAGES = {
  FOLDER_DEPTH_EXCEEDED: 'Folders can be nested at most 8 levels deep.',
  FOLDER_CYCLE: 'A folder cannot be moved into its own subfolder.',
  SYSTEM_FOLDER_READONLY: 'System folders cannot be renamed, moved or deleted.',
  ASSET_IN_PRIVATE_CONTEXT:
    'The asset is used where it must stay private, so it cannot be made public.',
  SYSTEM_PRESET_READONLY: 'System presets cannot be deleted, and their slug cannot change.',
  PRESET_PREGENERATE_LIMIT: 'At most 10 presets may pre-generate renditions.',
  TRANSFORM_PARAM_INVALID: 'A transform parameter is unknown or out of range.',
  SIGNATURE_REQUIRED: 'This transform needs a signed URL.',
  ASSET_PRIVATE: 'Private assets are delivered through signed URLs, not public transforms.',
  FILE_TOO_LARGE: 'The file is larger than the limit for its kind.',
  KIND_MISMATCH: 'The file is of a different kind than the asset it should replace.',
  UPLOAD_INCOMPLETE: 'The upload is not complete: parts or the object are missing.',
  UPLOAD_SIZE_MISMATCH: 'The uploaded size differs from the declared size.',
  CHECKSUM_MISMATCH: 'The uploaded file does not match the declared checksum.',
  ASSET_NOT_FOUND: 'The asset does not exist.',
  ASSET_DELETED: 'The asset is in the trash and cannot be referenced.',
  ASSET_NOT_READY: 'The asset failed processing or is quarantined and cannot be referenced.',
  UNKNOWN_USAGE_ENTITY: 'The entity type is not registered in the usage index.',
  ASSET_NOT_DELIVERABLE:
    'The asset cannot be delivered: it is not ready, not scanned or blocked by its license.',
  VERSION_NOT_REVERTIBLE:
    'This version cannot be made current: it is already current, still processing or no longer stored.',
  DETACH_INCOMPLETE: 'Some usages of the asset cannot be removed automatically.',
  ALT_TEXT_PROVIDER_MISSING: 'No installed app provides alt text suggestions.',
} as const;
export type MediaErrorCode = keyof typeof MESSAGES;

export function mediaError(
  code: MediaErrorCode,
  field?: string,
  details: Record<string, unknown> = {},
  status = 422,
): ApiError {
  return new ApiError(
    {
      code,
      ...(field === undefined ? {} : { field }),
      message: MESSAGES[code],
      messageKey: `errors.${code}`,
      details,
    },
    { status },
  );
}

export async function loadFolder(id: string, lock = false): Promise<FolderRow | undefined> {
  const query = db.select().from(schema.assetFolder).where(eq(schema.assetFolder.id, id)).limit(1);
  return (await (lock ? query.for('update') : query))[0];
}

/** Folders strictly below `folder`, whatever the depth. */
export async function descendantsOf(folder: FolderRow): Promise<FolderRow[]> {
  return db
    .select()
    .from(schema.assetFolder)
    .where(sql`${schema.assetFolder.path_ids} @> ARRAY[${folder.id}]::uuid[]`)
    .orderBy(schema.assetFolder.depth);
}

/** A sibling with this name (case-insensitive) under the parent, other than `exceptId`. */
export async function siblingNamed(
  parentId: string | null,
  name: string,
  exceptId?: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.assetFolder.id })
    .from(schema.assetFolder)
    .where(
      sql`coalesce(${schema.assetFolder.parent_id}, '00000000-0000-0000-0000-000000000000'::uuid)
          = coalesce(${parentId}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
        and lower(${schema.assetFolder.name}) = lower(${name})
        ${exceptId === undefined ? sql`` : sql`and ${schema.assetFolder.id} <> ${exceptId}`}`,
    )
    .limit(1);
  return rows.length > 0;
}

/** Path columns of a child named `name` under `parent` (null = library root). */
export function childPath(
  parent: FolderRow | null,
  name: string,
): { path_ids: string[]; path_names: string; depth: number } {
  const depth = parent === null ? 0 : parent.depth + 1;
  if (depth > MAX_FOLDER_DEPTH) throw mediaError('FOLDER_DEPTH_EXCEEDED', 'parent_id');
  return {
    path_ids: parent === null ? [] : [...parent.path_ids, parent.id],
    path_names: parent === null ? name : `${parent.path_names}/${name}`,
    depth,
  };
}

/**
 * Recomputes the cached `asset_count` (direct children) and `total_bytes` (subtree) of the given
 * folders and all their ancestors. Call it after assets move, appear or disappear.
 */
export async function refreshFolderStats(folderIds: readonly (string | null)[]): Promise<void> {
  const direct = [...new Set(folderIds.filter((id): id is string => id !== null))];
  if (direct.length === 0) return;
  const rows = await db
    .select({ id: schema.assetFolder.id, path_ids: schema.assetFolder.path_ids })
    .from(schema.assetFolder)
    .where(inArray(schema.assetFolder.id, direct));
  const affected = new Set<string>(direct);
  for (const row of rows) for (const ancestor of row.path_ids) affected.add(ancestor);
  const list = sql.join(
    [...affected].map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await db.execute(sql`
    update asset_folder f set
      asset_count = (select count(*)::int from asset a where a.folder_id = f.id and a.deleted_at is null),
      total_bytes = coalesce((
        select sum(a.bytes) from asset a join asset_folder d on d.id = a.folder_id
         where a.deleted_at is null and (d.id = f.id or d.path_ids @> ARRAY[f.id])), 0)
    where f.id in (${list})`);
}
