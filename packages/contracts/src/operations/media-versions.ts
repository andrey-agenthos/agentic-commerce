// F09 media library, slice F09.6 (versioning & replace): `asset.replace_file`, `asset.versions`,
// `asset.revert_version`. The replacement itself is an upload session with `replace_asset_id` (F09.2);
// the pipeline (F09.3) makes the new version current and emits `asset.file_replaced`. Superseded
// versions are purged after `version_retention_days` by the `media.version_purge` job (§8.10).
import { z } from 'zod';
import { AssetSchema } from './media.js';
import { registry } from './registry.js';
import { UploadSessionSchema } from './upload-sessions.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const AssetVersionSchema = z.object({
  version_number: z.number().int(),
  bytes: z.number().int(),
  mime_type: z.string(),
  original_filename: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  duration_ms: z.number().int().nullable(),
  change_note: z.string().nullable(),
  is_current: z.boolean(),
  /** `queued`, `running`, `done` or `failed`: a version that is not `done` cannot be reverted to. */
  pipeline_state: z.string(),
  created_at: z.iso.datetime(),
  created_by: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
  replaced_at: z.iso.datetime().nullable(),
  purge_after: z.iso.datetime().nullable(),
});
export type AssetVersion = z.infer<typeof AssetVersionSchema>;

export const assetReplaceFile = registry.define({
  name: 'asset.replace_file',
  surface: 'admin',
  kind: 'action',
  title: 'Replace the file of an asset',
  summary:
    'Starts an upload session whose result becomes a new version of this asset. The asset keeps its id and its usages; when the pipeline finishes, `version_number` and `delivery_rev` increase, old delivery URLs redirect to the new revision and `asset.file_replaced` is emitted. A file of another kind is refused with `KIND_MISMATCH`.',
  input: z.object({
    id: AssetRef,
    upload: z.object({
      flow: z.enum(['direct', 'multipart']),
      filename: z.string().min(1).max(255),
      declared_bytes: z.number().int().positive(),
      declared_mime_type: z.string().min(1).max(255),
      declared_checksum_sha256: Sha256.optional(),
      part_size_bytes: z.number().int().min(5_242_880).max(104_857_600).optional(),
    }),
    change_note: z.string().max(500).optional(),
  }),
  output: z.object({
    session: UploadSessionSchema,
    asset_id: AssetRef,
    upload: z.discriminatedUnion('mode', [
      z.object({
        mode: z.literal('direct'),
        method: z.literal('PUT'),
        url: z.string(),
        headers: z.record(z.string(), z.string()),
        expires_at: z.iso.datetime(),
      }),
      z.object({
        mode: z.literal('multipart'),
        part_size: z.number().int(),
        part_count: z.number().int(),
      }),
    ]),
  }),
  permissions: ['assets:write'],
  http: { path: '/asset/{id}/replace-file' },
});

export const assetVersions = registry.define({
  name: 'asset.versions',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the versions of an asset',
  summary:
    'Lists every stored version of an asset, newest first, with the date its file is purged when it is not the current one.',
  input: z.object({ id: AssetRef }),
  output: z.object({ items: z.array(AssetVersionSchema) }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/{id}/versions' },
});

export const assetRevertVersion = registry.define({
  name: 'asset.revert_version',
  surface: 'admin',
  kind: 'action',
  title: 'Revert an asset to an earlier version',
  summary:
    'Makes an earlier version current again. `delivery_rev` increases and `asset.file_replaced` is emitted with `reverted_from`. A version that was purged, is still processing or is already current is refused.',
  input: z.object({ id: AssetRef, version_number: z.number().int().min(1) }),
  output: AssetSchema,
  permissions: ['assets:write'],
  http: { path: '/asset/{id}/revert-version' },
});
