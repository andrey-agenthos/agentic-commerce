// F09 media library, slice F09.2 (upload sessions): `upload_session.*` and `asset.upload_inline`.
// Handlers: apps/api/src/media/uploads*.ts; URL import, external video and ZIP import (F09.8) in
// apps/api/src/media/imports.ts. Verification, scanning and processing are the pipeline of F09.3.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { AssetSchema, ASSET_KINDS, ASSET_VISIBILITIES, LICENSE_TYPES } from './media.js';
import { registry } from './registry.js';

export const UPLOAD_FLOWS = [
  'direct',
  'multipart',
  'url_import',
  'zip_import',
  'api_inline',
  'app_result',
  'storefront',
] as const;
export const UPLOAD_STATUSES = [
  'created',
  'uploading',
  'uploaded',
  'verifying',
  'completed',
  'failed',
  'expired',
  'canceled',
  'awaiting_app',
] as const;

/** §8.1.3: a single PUT carries at most this many bytes; larger files use multipart. */
export const MAX_DIRECT_UPLOAD_BYTES = 100 * 1024 * 1024;
/** §8.1.5. */
export const MIN_PART_BYTES = 5 * 1024 * 1024;
export const MAX_PART_BYTES = 100 * 1024 * 1024;
export const MAX_PARTS = 10_000;
/** §8.1.8. */
export const MAX_INLINE_UPLOAD_BYTES = 10 * 1024 * 1024;

const UploadRef = z.string().regex(/^upl_[0-9A-Za-z]{22}$/);
const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const FolderRef = z.string().regex(/^fld_[0-9A-Za-z]{22}$/);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const JsonObject = z.record(z.string(), z.unknown());

export const UploadPartSchema = z.object({
  n: z.number().int().min(1).max(10_000),
  etag: z.string().min(1).max(256),
  bytes: z.number().int().min(0),
  uploaded_at: z.iso.datetime(),
});

export const UploadSessionSchema = z.object({
  id: UploadRef,
  flow: z.enum(UPLOAD_FLOWS),
  status: z.enum(UPLOAD_STATUSES),
  asset_id: AssetRef.nullable(),
  replace_asset_id: AssetRef.nullable(),
  parent_session_id: UploadRef.nullable(),
  intended_kind: z.enum(ASSET_KINDS).nullable(),
  filename: z.string().nullable(),
  declared_mime_type: z.string().nullable(),
  declared_bytes: z.number().int().nullable(),
  declared_checksum_sha256: Sha256.nullable(),
  received_bytes: z.number().int(),
  /** 0–100, from the bytes received (multipart) or the final state. */
  progress_percent: z.number().int().min(0).max(100),
  part_size_bytes: z.number().int().nullable(),
  part_count: z.number().int().nullable(),
  parts: z.array(UploadPartSchema),
  target_folder_id: FolderRef.nullable(),
  visibility: z.enum(ASSET_VISIBILITIES).nullable(),
  dedupe_result: z
    .object({ duplicate_of: AssetRef, action: z.enum(['reused', 'warned']) })
    .nullable(),
  /** URL import (F09.8): the URL fetched. */
  source_url: z.string().nullable(),
  /** ZIP import parent (F09.8): the options and the entry counts (`warnings` lists manifest rows that matched nothing). */
  zip_options: JsonObject.nullable(),
  zip_stats: JsonObject.nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  expires_at: z.iso.datetime(),
  completed_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: JsonObject,
});
export type UploadSession = z.infer<typeof UploadSessionSchema>;

/** What the new asset starts with (§5.8 `asset_defaults`). */
export const AssetDefaultsSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  alt: z.string().max(512).nullable().optional(),
  title: z.string().max(255).nullable().optional(),
  tags: z.array(z.string().min(1).max(64)).max(50).optional(),
  external_reference: z.string().min(1).max(128).nullable().optional(),
  metadata: JsonObject.optional(),
  focal_point: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  license: z
    .object({
      type: z.enum(LICENSE_TYPES).optional(),
      credit: z.string().max(255).nullable().optional(),
      expires_on: z.iso.date().nullable().optional(),
    })
    .optional(),
});

/** §5.8 `zip_options` (F09.8); `spin_360` is assembled by F09.10. */
export const ZipOptionsSchema = z.object({
  preserve_folders: z.boolean().default(true),
  skip_hidden: z.boolean().default(true),
  apply_manifest: z.boolean().default(true),
});

const UploadInstructionsSchema = z.discriminatedUnion('mode', [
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
  /** Reused duplicate: nothing to upload. */
  z.object({ mode: z.literal('none') }),
]);

export const uploadSessionCreate = registry.define({
  name: 'upload_session.create',
  surface: 'admin',
  kind: 'create',
  title: 'Start an upload session',
  summary:
    'Starts an upload. `direct` (up to 100 MiB) returns a pre-signed PUT URL; `multipart` (up to the plan limit, 5 GiB by default) returns the part size and count, then get part URLs and report parts. A provisional asset in `pending_upload` is created unless `replace_asset_id` names the asset whose file is being replaced. With `dedupe_mode=reuse` and a known `declared_checksum_sha256` an existing asset is reused and the session completes at once.',
  input: z.object({
    flow: z.enum(['direct', 'multipart']),
    filename: z.string().min(1).max(255),
    declared_bytes: z.number().int().positive(),
    declared_mime_type: z.string().min(1).max(255),
    declared_checksum_sha256: Sha256.optional(),
    intended_kind: z.enum(ASSET_KINDS).optional(),
    target_folder_id: FolderRef.optional(),
    visibility: z.enum(ASSET_VISIBILITIES).optional(),
    asset_defaults: AssetDefaultsSchema.optional(),
    replace_asset_id: AssetRef.optional(),
    part_size_bytes: z.number().int().min(5_242_880).max(104_857_600).optional(),
    change_note: z.string().max(500).optional(),
    /** F09.8: the upload is a ZIP whose entries become assets (§8.1.7); no asset is reserved for it. */
    zip_options: ZipOptionsSchema.optional(),
  }),
  output: z.object({
    session: UploadSessionSchema,
    asset_id: AssetRef.nullable(),
    upload: UploadInstructionsSchema,
  }),
  permissions: ['assets:write'],
});

export const uploadSessionGet = registry.define({
  name: 'upload_session.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an upload session',
  summary:
    'Returns a session with the parts reported so far and its progress, to resume an upload.',
  input: z.object({ id: UploadRef }),
  output: UploadSessionSchema,
  permissions: ['assets:read'],
});

export const uploadSessionList = registry.define({
  name: 'upload_session.list',
  surface: 'admin',
  kind: 'list',
  title: 'List upload sessions',
  summary:
    'Lists upload sessions, newest first. Filter by `status`, `flow`, `parent_session_id` or `created_by_id`.',
  input: listInput(),
  output: listOutput(UploadSessionSchema),
  permissions: ['assets:read'],
});

export const UPLOAD_SESSION_FILTER_FIELDS = {
  status: ['eq', 'neq', 'in', 'nin'],
  flow: ['eq', 'neq', 'in', 'nin'],
  parent_session_id: ['eq', 'in'],
  created_by_id: ['eq', 'in'],
} as const;

export const uploadSessionGetPartUrls = registry.define({
  name: 'upload_session.get_part_urls',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get pre-signed URLs for upload parts',
  summary:
    'Returns a pre-signed PUT URL for each requested part of a multipart session (up to 100 per call). The first call moves the session to `uploading`.',
  input: z.object({
    id: UploadRef,
    part_numbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(100),
  }),
  output: z.object({
    items: z.array(
      z.object({ n: z.number().int(), url: z.string(), expires_at: z.iso.datetime() }),
    ),
  }),
  permissions: ['assets:write'],
  http: { method: 'POST', path: '/upload-session/{id}/get-part-urls' },
});

export const uploadSessionReportParts = registry.define({
  name: 'upload_session.report_parts',
  surface: 'admin',
  kind: 'action',
  title: 'Report uploaded parts',
  summary:
    'Records the ETag of uploaded parts so a reloaded client can resume. A part reported again replaces the earlier entry.',
  input: z.object({
    id: UploadRef,
    parts: z
      .array(
        z.object({
          n: z.number().int().min(1).max(10_000),
          etag: z.string().min(1).max(256),
          bytes: z.number().int().min(0),
        }),
      )
      .min(1)
      .max(100),
  }),
  output: UploadSessionSchema,
  permissions: ['assets:write'],
});

export const uploadSessionComplete = registry.define({
  name: 'upload_session.complete',
  surface: 'admin',
  kind: 'action',
  title: 'Complete an upload',
  summary:
    'Verifies the stored object (size and SHA-256), stores the file as the asset’s version and hands it to the processing pipeline. Multipart sessions merge `parts` with the reported ones and need every part. A failed check leaves the session open for a new attempt.',
  input: z.object({
    id: UploadRef,
    parts: z
      .array(z.object({ n: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(256) }))
      .max(10_000)
      .optional(),
  }),
  output: UploadSessionSchema,
  permissions: ['assets:write'],
});

export const uploadSessionCancel = registry.define({
  name: 'upload_session.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel an upload',
  summary:
    'Aborts an open session, removes what was uploaded and trashes the provisional asset. A finished session cannot be canceled.',
  input: z.object({ id: UploadRef }),
  output: UploadSessionSchema,
  permissions: ['assets:write'],
});

export const uploadSessionRetry = registry.define({
  name: 'upload_session.retry',
  surface: 'admin',
  kind: 'action',
  title: 'Retry a failed upload session',
  summary:
    'Re-queues a failed URL import or ZIP entry. Other sessions are retried by creating a new session.',
  input: z.object({ id: UploadRef }),
  output: UploadSessionSchema,
  permissions: ['assets:write'],
});

export const assetUploadInline = registry.define({
  name: 'asset.upload_inline',
  surface: 'admin',
  kind: 'action',
  title: 'Upload a small file in the request',
  summary:
    'Creates an asset from `content_base64` (at most 10 MiB decoded), for scripts and agents. The session completes in the same call; the asset is returned in `processing`.',
  input: z.object({
    filename: z.string().min(1).max(255),
    content_base64: z.string().min(1),
    declared_mime_type: z.string().min(1).max(255).optional(),
    intended_kind: z.enum(ASSET_KINDS).optional(),
    target_folder_id: FolderRef.optional(),
    visibility: z.enum(ASSET_VISIBILITIES).optional(),
    asset_defaults: AssetDefaultsSchema.optional(),
    replace_asset_id: AssetRef.optional(),
  }),
  output: z.object({ asset: AssetSchema, session: UploadSessionSchema }),
  permissions: ['assets:write'],
  http: { path: '/asset/upload-inline' },
});

// ---------------------------------------------------------------------------------------------
// Events

const SAMPLE_SESSION: UploadSession = {
  id: 'upl_0000000000000000000000',
  flow: 'direct',
  status: 'completed',
  asset_id: 'ast_0000000000000000000000',
  replace_asset_id: null,
  parent_session_id: null,
  source_url: null,
  zip_options: null,
  zip_stats: null,
  intended_kind: null,
  filename: 'photo.jpg',
  declared_mime_type: 'image/jpeg',
  declared_bytes: 3_145_728,
  declared_checksum_sha256: null,
  received_bytes: 3_145_728,
  progress_percent: 100,
  part_size_bytes: null,
  part_count: null,
  parts: [],
  target_folder_id: null,
  visibility: null,
  dedupe_result: null,
  error_code: null,
  error_message: null,
  expires_at: '2026-01-02T00:00:00.000Z',
  completed_at: '2026-01-01T00:00:05.000Z',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:05.000Z',
  version: 3,
  metadata: {},
};

export const uploadSessionCompleted = eventRegistry.define({
  type: 'upload_session.completed',
  emitterModule: 'F09',
  subjectType: 'upload_session',
  description: 'An upload session finished: the file is stored and queued for processing.',
  data: UploadSessionSchema,
  sample: SAMPLE_SESSION,
  requiredPermission: 'assets:read',
});

export const uploadSessionFailed = eventRegistry.define({
  type: 'upload_session.failed',
  emitterModule: 'F09',
  subjectType: 'upload_session',
  description:
    'An upload session ended without a file: canceled, expired or failed (`error_code` says why).',
  data: UploadSessionSchema,
  sample: { ...SAMPLE_SESSION, status: 'canceled', error_code: 'CANCELED', completed_at: null },
  requiredPermission: 'assets:read',
});

/** §9.2 `asset.import_from_url` (F09.8). */
export const ImportFromUrlItemSchema = z.object({
  url: z.string().min(1).max(2048),
  name: z.string().min(1).max(255).optional(),
  folder_id: FolderRef.optional(),
  alt: z.string().max(512).optional(),
  title: z.string().max(255).optional(),
  tags: z.array(z.string().min(1).max(64)).max(50).optional(),
  external_reference: z.string().min(1).max(128).optional(),
  visibility: z.enum(ASSET_VISIBILITIES).optional(),
});

export const assetImportFromUrl = registry.define({
  name: 'asset.import_from_url',
  surface: 'admin',
  kind: 'action',
  title: 'Import assets from URLs',
  summary:
    'Imports up to 100 URLs. YouTube, Vimeo and Wistia links become `external_video` assets at once (the same video again returns the same asset); other URLs start a `url_import` upload session that fetches the file in the background, so `asset_id` stays null until the session completes (read it with `upload_session.get`). Only public http(s) addresses on ports 80/443/8080/8443 are fetched; anything else fails that item with `URL_NOT_ALLOWED`. `on_duplicate` `reuse` returns an existing asset with the same checksum instead of creating one.',
  input: z.object({
    items: z.array(ImportFromUrlItemSchema).min(1).max(100),
    on_duplicate: z.enum(['reuse', 'create']).default('reuse'),
  }),
  output: z.object({
    items: z.array(
      z.object({
        url: z.string(),
        session_id: UploadRef.nullable(),
        asset_id: AssetRef.nullable(),
        error: z.object({ code: z.string(), reason: z.string().nullable() }).nullable(),
      }),
    ),
  }),
  permissions: ['assets:write'],
  http: { path: '/asset/import-from-url' },
});
