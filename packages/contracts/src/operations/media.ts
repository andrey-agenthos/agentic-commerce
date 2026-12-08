// F09 media library, slice F09.1 (core data model & CRUD): `asset.get/list/facets/update/
// bulk_update/move`, translations, `asset_folder.*`, `asset_tag.*` and `media_settings.get`.
// Handlers: apps/api/src/media. Upload sessions (F09.2), the processing pipeline (F09.3),
// delivery (F09.4), usage and trash (F09.5) and the rest add their operations in later slices.
//
// Deviation from F09 §9.2.1, recorded in the spec: `asset.list` takes the F04 predicate grammar in
// `filter` for scalar fields (kind, status, width, …) and the library-specific filters
// (folder, tags, missing alt, unused, trash) as their own input fields.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const ASSET_KINDS = [
  'image',
  'video',
  'external_video',
  'audio',
  'document',
  'model_3d',
  'spin_360',
  'other',
] as const;
export const ASSET_STATUSES = [
  'pending_upload',
  'processing',
  'ready',
  'failed',
  'quarantined',
] as const;
export const ASSET_VISIBILITIES = ['public', 'private'] as const;
export const ASSET_SOURCES = [
  'upload',
  'url_import',
  'zip_import',
  'api',
  'app',
  'migration',
  'system',
  'storefront',
] as const;
export const LICENSE_TYPES = [
  'owned',
  'royalty_free',
  'rights_managed',
  'creative_commons',
  'editorial_only',
  'supplier_provided',
  'unknown',
] as const;
export const LICENSE_STATUSES = ['none', 'valid', 'expiring', 'expired'] as const;
export const SCAN_STATUSES = ['pending', 'clean', 'infected', 'error', 'skipped'] as const;

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const FolderRef = z.string().regex(/^fld_[0-9A-Za-z]{22}$/);
const Locale = z.string().min(2).max(35);
const JsonObject = z.record(z.string(), z.unknown());
/** §5.6: trimmed, lowercased, whitespace collapsed; letters, digits and ` _-.:/`. */
export const TAG_PATTERN = /^[\p{L}\p{N} _\-.:/]+$/u;
const TagInput = z.string().min(1).max(64);
export const MAX_TAGS_PER_ASSET = 50;

export const FocalPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export const CropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
});

export const AssetLicenseSchema = z.object({
  type: z.enum(LICENSE_TYPES),
  credit: z.string().nullable(),
  copyright_holder: z.string().nullable(),
  url: z.string().nullable(),
  expires_on: z.string().nullable(),
  status: z.enum(LICENSE_STATUSES),
  notes: z.string().nullable(),
});

export const AssetSchema = z.object({
  id: AssetRef,
  kind: z.enum(ASSET_KINDS),
  status: z.enum(ASSET_STATUSES),
  visibility: z.enum(ASSET_VISIBILITIES),
  name: z.string(),
  seo_filename: z.string(),
  original_filename: z.string().nullable(),
  extension: z.string().nullable(),
  mime_type: z.string().nullable(),
  bytes: z.number().int().nullable(),
  checksum_sha256: z.string().nullable(),
  version_number: z.number().int(),
  delivery_rev: z.number().int(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  orientation: z.enum(['landscape', 'portrait', 'square']).nullable(),
  has_alpha: z.boolean().nullable(),
  is_animated: z.boolean().nullable(),
  frame_count: z.number().int().nullable(),
  duration_ms: z.number().int().nullable(),
  frame_rate: z.string().nullable(),
  has_audio_track: z.boolean().nullable(),
  page_count: z.number().int().nullable(),
  dominant_colors: z.array(z.object({ hex: z.string(), ratio: z.number() })).nullable(),
  placeholder: z.object({ blurhash: z.string().nullable(), lqip_data_uri: z.string().nullable() }),
  focal_point: FocalPointSchema.nullable(),
  default_crop: CropSchema.nullable(),
  rotation: z.number().int(),
  alt: z.string().nullable(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  description: z.string().nullable(),
  alt_source: z.enum(['human', 'ai', 'import']).nullable(),
  ai_alt_suggestion: z.string().nullable(),
  ai_labels: z.array(z.object({ label: z.string(), confidence: z.number() })),
  tags: z.array(z.string()),
  folder: z.object({ id: FolderRef, path: z.string() }).nullable(),
  source: z.enum(ASSET_SOURCES),
  source_url: z.string().nullable(),
  license: AssetLicenseSchema,
  usage_count: z.number().int(),
  last_used_at: z.iso.datetime().nullable(),
  scan_status: z.enum(SCAN_STATUSES),
  failure_code: z.string().nullable(),
  failure_message: z.string().nullable(),
  external: z
    .object({
      provider: z.string(),
      id: z.string().nullable(),
      embed_url: z.string().nullable(),
      status: z.string().nullable(),
      oembed: JsonObject.nullable(),
    })
    .nullable(),
  media_details: JsonObject,
  exif: JsonObject.nullable(),
  metadata_stripped: z.boolean(),
  external_reference: z.string().nullable(),
  uploaded_at: z.iso.datetime().nullable(),
  ready_at: z.iso.datetime().nullable(),
  deleted_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: JsonObject,
  private_metadata: JsonObject,
});
export type Asset = z.infer<typeof AssetSchema>;

export const AssetFolderSchema = z.object({
  id: FolderRef,
  parent_id: FolderRef.nullable(),
  name: z.string(),
  path_ids: z.array(FolderRef),
  path_names: z.string(),
  depth: z.number().int(),
  sort: z.number().int(),
  color: z.string().nullable(),
  description: z.string().nullable(),
  default_visibility: z.enum(ASSET_VISIBILITIES).nullable(),
  is_system: z.boolean(),
  system_key: z.string().nullable(),
  asset_count: z.number().int(),
  total_bytes: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: JsonObject,
});
export type AssetFolder = z.infer<typeof AssetFolderSchema>;

export const AssetTranslationSchema = z.object({
  asset_id: AssetRef,
  locale: z.string(),
  alt: z.string().nullable(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  description: z.string().nullable(),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  /** The default-locale alt/title/caption/description changed after this translation was saved. */
  outdated: z.boolean(),
  updated_at: z.iso.datetime(),
});
export type AssetTranslation = z.infer<typeof AssetTranslationSchema>;

// ---------------------------------------------------------------------------------------------
// Assets

export const assetGet = registry.define({
  name: 'asset.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an asset',
  summary:
    'Reads one asset by id, or by `ext:<external_reference>`. With `locale`, alt, title, caption and description come from the published translation when there is one.',
  input: z.object({ id: z.string().min(1).max(300), locale: Locale.optional() }),
  output: AssetSchema,
  permissions: ['assets:read'],
});

const NumberFilter = ['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'between'] as const;
/** Fields of `asset.list`'s `filter` (predicate grammar of F04 §9.3.3) and the operators each takes. */
export const ASSET_FILTER_FIELDS = {
  kind: ['eq', 'neq', 'in', 'nin'],
  status: ['eq', 'neq', 'in', 'nin'],
  visibility: ['eq', 'neq'],
  orientation: ['eq', 'neq', 'in', 'nin'],
  mime_type: ['eq', 'neq', 'in', 'nin'],
  source: ['eq', 'neq', 'in', 'nin'],
  license_status: ['eq', 'neq', 'in', 'nin'],
  license_type: ['eq', 'neq', 'in', 'nin'],
  scan_status: ['eq', 'neq', 'in', 'nin'],
  has_alpha: ['eq'],
  is_animated: ['eq'],
  name: ['eq', 'contains', 'starts_with'],
  width: NumberFilter,
  height: NumberFilter,
  bytes: NumberFilter,
  duration_ms: NumberFilter,
  usage_count: NumberFilter,
  license_expires_on: NumberFilter,
  folder_id: ['eq', 'neq', 'in', 'nin'],
  checksum_sha256: ['eq', 'in'],
} as const;
export const ASSET_SORT_FIELDS = [
  'created_at',
  'updated_at',
  'name',
  'bytes',
  'usage_count',
  'width',
  'license_expires_on',
  'relevance',
] as const;

const BooleanQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');
const TagList = z.union([z.array(TagInput).max(50), z.string().max(2000)]);
/** Up to 100 asset ids, as an array or comma-separated (GET query). */
const IdList = z.union([z.array(AssetRef).max(100), z.string().max(3000)]);

export const assetList = registry.define({
  name: 'asset.list',
  surface: 'admin',
  kind: 'list',
  title: 'List assets',
  summary:
    'Lists assets of the library. `filter` (scalar fields), `ids`, `folder_id`, `tags_*`, `missing_alt`, `is_used` narrow the result; `search` matches name, alt, title, tags, caption and description; sort by `relevance` needs `search`. Trashed assets are listed only with `include_trashed`.',
  input: listInput({
    ids: IdList.optional(),
    folder_id: z.union([FolderRef, z.literal('root')]).optional(),
    include_subfolders: BooleanQuery.optional(),
    tags_all: TagList.optional(),
    tags_any: TagList.optional(),
    tags_none: TagList.optional(),
    missing_alt: BooleanQuery.optional(),
    missing_alt_locale: Locale.optional(),
    is_used: BooleanQuery.optional(),
    include_trashed: BooleanQuery.optional(),
    only_trashed: BooleanQuery.optional(),
  }),
  output: listOutput(AssetSchema),
  permissions: ['assets:read'],
});

export const AssetFacetsSchema = z.object({
  kind: z.record(z.string(), z.number().int()),
  status: z.record(z.string(), z.number().int()),
  visibility: z.record(z.string(), z.number().int()),
  orientation: z.record(z.string(), z.number().int()),
  license_status: z.record(z.string(), z.number().int()),
  tags: z.array(z.object({ tag: z.string(), count: z.number().int() })),
  folders: z.array(z.object({ id: FolderRef, name: z.string(), count: z.number().int() })),
  missing_alt: z.number().int(),
  unused: z.number().int(),
  total: z.number().int(),
});

export const assetFacets = registry.define({
  name: 'asset.facets',
  surface: 'admin',
  kind: 'read_action',
  title: 'Count assets by facet',
  summary:
    'Counts the assets matching the filter by kind, status, visibility, orientation, license status and tag (top 50), the children of the filtered folder, and the missing-alt and unused totals.',
  input: z.object({
    folder_id: z.union([FolderRef, z.literal('root')]).optional(),
    include_subfolders: BooleanQuery.optional(),
    search: z.string().min(1).max(200).optional(),
    filter: z.union([JsonObject, z.string().max(8192)]).optional(),
    include_trashed: BooleanQuery.optional(),
  }),
  output: AssetFacetsSchema,
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/facets' },
});

const LicenseInput = z
  .object({
    type: z.enum(LICENSE_TYPES).optional(),
    credit: z.string().max(255).nullable().optional(),
    copyright_holder: z.string().max(255).nullable().optional(),
    url: z.url().max(2048).nullable().optional(),
    expires_on: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

/** Fields `asset.update` and `asset.bulk_update` share (§9.2). `null` clears an optional value. */
const AssetEditable = {
  name: z.string().min(1).max(255).optional(),
  seo_filename: z.string().min(1).max(120).optional(),
  /** `""` marks the image decorative (BR-F09-82). */
  alt: z.string().max(512).nullable().optional(),
  title: z.string().max(255).nullable().optional(),
  caption: z.string().max(1000).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
  folder_id: FolderRef.nullable().optional(),
  tags: z.array(TagInput).max(MAX_TAGS_PER_ASSET).optional(),
  focal_point: FocalPointSchema.nullable().optional(),
  default_crop: CropSchema.nullable().optional(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  visibility: z.enum(ASSET_VISIBILITIES).optional(),
  license: LicenseInput.optional(),
  external_reference: z.string().min(1).max(255).nullable().optional(),
  /** Kind-editable keys only (poster, loop_clip, spin settings, model camera/ar, external player). */
  media_details: JsonObject.optional(),
  metadata: JsonObject.optional(),
  private_metadata: JsonObject.optional(),
};

export const assetUpdate = registry.define({
  name: 'asset.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an asset',
  summary:
    'Changes the descriptive fields of an asset: name, filename slug, alt, title, caption, description, folder, tags (replaces the set), focal point, crop, rotation, visibility, license, external reference, kind-specific media details and metadata. A focal point, crop, rotation or visibility change bumps `delivery_rev`.',
  input: z.object({ id: AssetRef, ...AssetEditable }),
  output: AssetSchema,
  permissions: ['assets:write'],
});

export const BulkItemResultSchema = z.object({
  id: AssetRef,
  ok: z.boolean(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  asset: AssetSchema.nullable(),
});

export const assetBulkUpdate = registry.define({
  name: 'asset.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update many assets',
  summary:
    'Applies one change set to up to 100 assets: folder, tags to add or remove, visibility, license, alt (only where empty) and title. Each asset succeeds or fails on its own.',
  input: z.object({
    ids: z.array(AssetRef).min(1).max(100),
    set: z
      .object({
        folder_id: FolderRef.nullable().optional(),
        add_tags: z.array(TagInput).max(MAX_TAGS_PER_ASSET).optional(),
        remove_tags: z.array(TagInput).max(MAX_TAGS_PER_ASSET).optional(),
        visibility: z.enum(ASSET_VISIBILITIES).optional(),
        license: LicenseInput.optional(),
        alt: z.string().max(512).optional(),
        title: z.string().max(255).optional(),
      })
      .strict(),
  }),
  output: z.object({ items: z.array(BulkItemResultSchema) }),
  permissions: ['assets:write'],
  bulk: true,
  http: { path: '/asset/bulk-update' },
});

export const assetMove = registry.define({
  name: 'asset.move',
  surface: 'admin',
  kind: 'action',
  title: 'Move assets to a folder',
  summary: 'Moves up to 100 assets to a folder, or to the library root with `folder_id` null.',
  input: z.object({
    ids: z.array(AssetRef).min(1).max(100),
    folder_id: FolderRef.nullable(),
  }),
  output: z.object({ items: z.array(BulkItemResultSchema) }),
  permissions: ['assets:write'],
  bulk: true,
  http: { path: '/asset/move' },
});

export const assetTranslate = registry.define({
  name: 'asset.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate an asset',
  summary:
    'Sets alt, title, caption and description of an asset in one non-default locale. Fields not sent keep their value; `null` clears one. The row records the default-locale text it was written against, so a later change of the source shows it as outdated.',
  input: z.object({
    id: AssetRef,
    locale: Locale,
    alt: z.string().max(512).nullable().optional(),
    title: z.string().max(255).nullable().optional(),
    caption: z.string().max(1000).nullable().optional(),
    description: z.string().max(5000).nullable().optional(),
    status: z.enum(['draft', 'published']).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: AssetTranslationSchema,
  permissions: ['assets:write'],
});

export const assetTranslations = registry.define({
  name: 'asset.translations',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the translations of an asset',
  summary:
    'Lists the translations of an asset, each flagged `outdated` when the source text changed.',
  input: z.object({ id: AssetRef }),
  output: z.object({ items: z.array(AssetTranslationSchema) }),
  permissions: ['assets:read'],
});

// ---------------------------------------------------------------------------------------------
// Folders

export const assetFolderList = registry.define({
  name: 'asset_folder.list',
  surface: 'admin',
  kind: 'list',
  title: 'List asset folders',
  summary:
    'Lists folders with their asset counts. `parent_id` lists one level (`root` for the top level); `recursive` returns the whole subtree; `search` matches the folder path.',
  input: listInput({
    parent_id: z.union([FolderRef, z.literal('root')]).optional(),
    recursive: BooleanQuery.optional(),
  }),
  output: listOutput(AssetFolderSchema),
  permissions: ['assets:read'],
});

const HexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const FolderName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[^/\\]+$/);

export const assetFolderCreate = registry.define({
  name: 'asset_folder.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an asset folder',
  summary:
    'Creates a folder under `parent_id` (the library root when absent). Names are unique among siblings, case-insensitively; the tree is at most 8 levels deep.',
  input: z.object({
    name: FolderName,
    parent_id: FolderRef.nullable().optional(),
    color: HexColor.nullable().optional(),
    description: z.string().max(500).nullable().optional(),
    default_visibility: z.enum(ASSET_VISIBILITIES).nullable().optional(),
  }),
  output: AssetFolderSchema,
  permissions: ['assets:write'],
});

export const assetFolderUpdate = registry.define({
  name: 'asset_folder.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an asset folder',
  summary:
    'Renames, recolors, reorders or moves a folder (`parent_id`). A folder cannot move into its own subtree. System folders are read-only.',
  input: z.object({
    id: FolderRef,
    name: FolderName.optional(),
    parent_id: FolderRef.nullable().optional(),
    color: HexColor.nullable().optional(),
    description: z.string().max(500).nullable().optional(),
    default_visibility: z.enum(ASSET_VISIBILITIES).nullable().optional(),
    sort: z.number().int().optional(),
  }),
  output: AssetFolderSchema,
  permissions: ['assets:write'],
});

export const assetFolderDelete = registry.define({
  name: 'asset_folder.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an asset folder',
  summary:
    'Deletes a folder. A non-empty folder needs `mode`: `move_contents_to_parent` (default) moves assets and subfolders up one level; `trash_contents` trashes the assets (refused while any is in use) and removes the subfolders.',
  input: z.object({
    id: FolderRef,
    mode: z.enum(['move_contents_to_parent', 'trash_contents']).default('move_contents_to_parent'),
  }),
  output: z.object({
    deleted: z.literal(true),
    moved_assets: z.number().int(),
    trashed_assets: z.number().int(),
  }),
  permissions: ['assets:delete'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Tags

export const assetTagList = registry.define({
  name: 'asset_tag.list',
  surface: 'admin',
  kind: 'list',
  title: 'List asset tags',
  summary:
    'Lists the tags in use with the number of assets carrying each; `search` matches by prefix.',
  input: listInput(),
  output: listOutput(z.object({ id: z.string(), tag: z.string(), count: z.number().int() })),
  permissions: ['assets:read'],
});

export const assetTagRename = registry.define({
  name: 'asset_tag.rename',
  surface: 'admin',
  kind: 'action',
  title: 'Rename an asset tag',
  summary: 'Renames a tag on every asset. When an asset already has the target tag the two merge.',
  input: z.object({ from: TagInput, to: TagInput }),
  output: z.object({ affected: z.number().int() }),
  permissions: ['assets:write'],
  http: { path: '/asset-tag/rename' },
});

export const assetTagDelete = registry.define({
  name: 'asset_tag.delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete an asset tag',
  summary: 'Removes a tag from every asset that carries it.',
  input: z.object({ tag: TagInput }),
  output: z.object({ affected: z.number().int() }),
  permissions: ['assets:write'],
  http: { path: '/asset-tag/delete' },
});

// ---------------------------------------------------------------------------------------------
// Settings

export const MediaSettingsSchema = z.object({
  environment_id: z.string(),
  signing_mode: z.enum(['off', 'presets_unsigned', 'required']),
  allowed_widths: z.array(z.number().int()),
  max_output_dimension: z.number().int(),
  default_quality: z.number().int(),
  auto_format: z.boolean(),
  allowed_mime_types: z.record(z.string(), z.array(z.string())),
  max_bytes: z.record(z.string(), z.number().int()),
  max_image_megapixels: z.number().int(),
  max_video_duration_s: z.number().int(),
  default_visibility: z.enum(ASSET_VISIBILITIES),
  dedupe_mode: z.enum(['off', 'warn', 'reuse']),
  strip_metadata: z.boolean(),
  strip_gps: z.boolean(),
  retain_exif_fields: z.array(z.string()),
  virus_scan: z.enum(['all', 'non_images', 'off']),
  svg_policy: z.enum(['sanitize', 'rasterize_only', 'reject']),
  video_ladder_profile: z.enum(['economy', 'standard', 'premium']),
  video_formats: z.array(z.string()),
  loop_clip_default: JsonObject,
  delete_policy: z.enum(['block', 'detach']),
  trash_retention_days: z.number().int(),
  version_retention_days: z.number().int(),
  private_url_ttl_s: z.number().int(),
  license_warning_days: z.number().int(),
  license_expiry_action: z.enum(['warn', 'block_delivery']),
  hotlink_allowed_referrers: z.array(z.string()).nullable(),
  ai_alt_text: z.enum(['off', 'suggest', 'auto_fill']),
  storefront_uploads: JsonObject,
  updated_at: z.iso.datetime(),
  version: z.number().int(),
});
export type MediaSettings = z.infer<typeof MediaSettingsSchema>;

export const mediaSettingsGet = registry.define({
  name: 'media_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get media settings',
  summary:
    'Reads the media settings of the environment: upload limits, allowed types, dedupe, metadata stripping, delivery and retention defaults. Signing secrets and the path token are never returned.',
  input: z.object({}),
  output: MediaSettingsSchema,
  permissions: ['assets:read'],
  http: { path: '/media-settings' },
});

// ---------------------------------------------------------------------------------------------
// Events (F09 §10.1)

export const SAMPLE_ASSET: Asset = {
  id: 'ast_0000000000000000000000',
  kind: 'image',
  status: 'pending_upload',
  visibility: 'public',
  name: 'Navy wool suit - front',
  seo_filename: 'navy-wool-suit-front',
  original_filename: null,
  extension: null,
  mime_type: null,
  bytes: null,
  checksum_sha256: null,
  version_number: 0,
  delivery_rev: 1,
  width: null,
  height: null,
  orientation: null,
  has_alpha: null,
  is_animated: null,
  frame_count: null,
  duration_ms: null,
  frame_rate: null,
  has_audio_track: null,
  page_count: null,
  dominant_colors: null,
  placeholder: { blurhash: null, lqip_data_uri: null },
  focal_point: null,
  default_crop: null,
  rotation: 0,
  alt: null,
  title: null,
  caption: null,
  description: null,
  alt_source: null,
  ai_alt_suggestion: null,
  ai_labels: [],
  tags: [],
  folder: null,
  source: 'upload',
  source_url: null,
  license: {
    type: 'unknown',
    credit: null,
    copyright_holder: null,
    url: null,
    expires_on: null,
    status: 'none',
    notes: null,
  },
  usage_count: 0,
  last_used_at: null,
  scan_status: 'pending',
  failure_code: null,
  failure_message: null,
  external: null,
  media_details: {},
  exif: null,
  metadata_stripped: false,
  external_reference: null,
  uploaded_at: null,
  ready_at: null,
  deleted_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 1,
  metadata: {},
  private_metadata: {},
};

export const assetCreated = eventRegistry.define({
  type: 'asset.created',
  emitterModule: 'F09',
  subjectType: 'asset',
  description: 'An asset row was created (any source; it may still be waiting for its upload).',
  data: AssetSchema,
  sample: SAMPLE_ASSET,
  requiredPermission: 'assets:read',
});

export const assetUpdated = eventRegistry.define({
  type: 'asset.updated',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'Metadata, folder, tags, focal point, visibility or license of an asset changed. `changes` carries `{ field: [old, new] }`.',
  data: AssetSchema,
  sample: SAMPLE_ASSET,
  requiredPermission: 'assets:read',
});

export const assetTranslationUpdated = eventRegistry.define({
  type: 'asset.translation.updated',
  emitterModule: 'F09',
  subjectType: 'asset',
  description: 'The translation of an asset in one locale was created or changed.',
  data: z.object({ asset_id: AssetRef, locale: z.string(), fields: z.array(z.string()) }),
  sample: { asset_id: 'ast_0000000000000000000000', locale: 'pl', fields: ['alt'] },
  requiredPermission: 'assets:read',
});

const FolderEventData = AssetFolderSchema;
const SAMPLE_FOLDER: AssetFolder = {
  id: 'fld_0000000000000000000000',
  parent_id: null,
  name: 'Products',
  path_ids: [],
  path_names: 'Products',
  depth: 0,
  sort: 0,
  color: null,
  description: null,
  default_visibility: null,
  is_system: false,
  system_key: null,
  asset_count: 0,
  total_bytes: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 1,
  metadata: {},
};
for (const verb of ['created', 'updated', 'deleted'] as const) {
  eventRegistry.define({
    type: `asset_folder.${verb}`,
    emitterModule: 'F09',
    subjectType: 'asset_folder',
    description: `An asset folder was ${verb}.`,
    data: FolderEventData,
    sample: SAMPLE_FOLDER,
    requiredPermission: 'assets:read',
  });
}
