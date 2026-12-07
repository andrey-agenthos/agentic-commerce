// F09 media & digital asset management. One writer: the T0-D track (slices F09.1–F09.3).
// Spec: spec/features/F09-media-assets.md §5. F09.1 owns `asset`, `asset_version`, `asset_folder`,
// `asset_tag`, `asset_translation` and `media_settings`; F09.2 adds `upload_session`.
// F09.4 adds `image_transform_preset` and `asset_rendition`; F09.5 adds `asset_usage`.
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgPolicy,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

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
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ASSET_STATUSES = [
  'pending_upload',
  'processing',
  'ready',
  'failed',
  'quarantined',
] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_VISIBILITIES = ['public', 'private'] as const;
export const ASSET_ORIENTATIONS = ['landscape', 'portrait', 'square'] as const;
export const ASSET_ALT_SOURCES = ['human', 'ai', 'import'] as const;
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
export type AssetSource = (typeof ASSET_SOURCES)[number];
export const EXTERNAL_PROVIDERS = ['youtube', 'vimeo', 'wistia'] as const;
export const EXTERNAL_STATUSES = ['available', 'unavailable', 'unknown'] as const;
export const SCAN_STATUSES = ['pending', 'clean', 'infected', 'error', 'skipped'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];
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
export const STORAGE_CLASSES = ['standard', 'infrequent', 'archive'] as const;
export const ASSET_TRANSLATED_BY = ['human', 'machine'] as const;
export const ASSET_TRANSLATION_STATUSES = ['draft', 'published'] as const;

/** §5.3: system folders, their `system_key`, and the path they appear under. */
export const SYSTEM_FOLDERS = [
  { key: 'imports', name: 'Imports' },
  { key: 'exports', name: 'Exports' },
  { key: 'invoices', name: 'Invoices' },
  { key: 'labels', name: 'Labels' },
  { key: 'reviews', name: 'Reviews' },
  { key: 'app_uploads', name: 'App uploads' },
  { key: 'digital_products', name: 'Digital products' },
] as const;
export const SYSTEM_FOLDER_ROOT_NAME = 'System';
/** BR-F09-13: these never serve public files. */
export const PRIVATE_ONLY_SYSTEM_FOLDERS = ['imports', 'exports', 'invoices', 'labels'] as const;

/** §8.1.2. Sniffed MIME types allowed per kind; `*` in a subtype matches a family. */
export type AllowedMimeTypes = Record<
  'image' | 'video' | 'audio' | 'document' | 'model_3d' | 'spin_360' | 'other',
  string[]
>;
export const DEFAULT_ALLOWED_MIME_TYPES: AllowedMimeTypes = {
  image: [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/avif',
    'image/gif',
    'image/heic',
    'image/heif',
    'image/tiff',
    'image/svg+xml',
    'image/bmp',
  ],
  video: [
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'video/x-matroska',
    'video/x-msvideo',
    'video/mpeg',
  ],
  audio: [
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/wav',
    'audio/x-wav',
    'audio/flac',
    'audio/ogg',
  ],
  document: [
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.*',
    'application/msword',
    'application/vnd.ms-excel',
    'application/epub+zip',
    'application/rtf',
    'application/json',
    'application/xml',
  ],
  model_3d: ['model/gltf-binary', 'model/gltf+json', 'model/vnd.usdz+zip'],
  spin_360: ['image/jpeg', 'image/png', 'image/webp'],
  other: [
    'application/zip',
    'application/x-7z-compressed',
    'application/gzip',
    'font/*',
    'application/octet-stream',
  ],
};

/** §5.10 `max_bytes` default per kind. */
export const DEFAULT_MAX_BYTES = {
  image: 52_428_800,
  video: 5_368_709_120,
  audio: 524_288_000,
  document: 209_715_200,
  model_3d: 209_715_200,
  other: 2_147_483_648,
} as const;

export const DEFAULT_ALLOWED_WIDTHS = [
  16, 32, 48, 64, 96, 128, 160, 240, 320, 400, 480, 560, 640, 768, 960, 1024, 1280, 1440, 1600,
  1920, 2048, 2560, 3200, 3840,
] as const;
export const DEFAULT_RETAIN_EXIF_FIELDS = [
  'Make',
  'Model',
  'LensModel',
  'ISO',
  'ExposureTime',
  'FNumber',
  'DateTimeOriginal',
] as const;
export const DEFAULT_LOOP_CLIP = { enabled: true, start_ms: 0, duration_ms: 5000, height: 720 };
export const DEFAULT_STOREFRONT_UPLOADS = {
  enabled: false,
  max_bytes: 10_485_760,
  kinds: ['image'],
  per_customer_per_day: 20,
};

export const SIGNING_MODES = ['off', 'presets_unsigned', 'required'] as const;
export const DEDUPE_MODES = ['off', 'warn', 'reuse'] as const;
export const VIRUS_SCAN_MODES = ['all', 'non_images', 'off'] as const;
export const SVG_POLICIES = ['sanitize', 'rasterize_only', 'reject'] as const;
export const VIDEO_LADDER_PROFILES = ['economy', 'standard', 'premium'] as const;
export const UPLOAD_FLOWS = [
  'direct',
  'multipart',
  'url_import',
  'zip_import',
  'api_inline',
  'app_result',
  'storefront',
] as const;
export type UploadFlow = (typeof UPLOAD_FLOWS)[number];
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
export type UploadStatus = (typeof UPLOAD_STATUSES)[number];
export const PIPELINE_STATES = ['queued', 'running', 'done', 'failed'] as const;
export type PipelineState = (typeof PIPELINE_STATES)[number];
export type UploadPart = { n: number; etag: string; bytes: number; uploaded_at: string };
export const DELETE_POLICIES = ['block', 'detach'] as const;
export const LICENSE_EXPIRY_ACTIONS = ['warn', 'block_delivery'] as const;
export const AI_ALT_TEXT_MODES = ['off', 'suggest', 'auto_fill'] as const;

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const uuidArray = customType<{ data: string[]; driverData: string | string[] }>({
  dataType: () => 'uuid[]',
  toDriver: (value) => `{${value.join(',')}}`,
  fromDriver: (value) =>
    Array.isArray(value) ? value : value === '{}' ? [] : value.slice(1, -1).split(','),
});
const textArray = customType<{ data: string[]; driverData: string | string[] }>({
  dataType: () => 'text[]',
  toDriver: (value) => `{${value.map((item) => `"${item.replaceAll('"', '\\"')}"`).join(',')}}`,
  fromDriver: (value) => {
    if (Array.isArray(value)) return value;
    if (value === '{}') return [];
    return value
      .slice(1, -1)
      .split(',')
      .map((item) => item.replace(/^"|"$/g, ''));
  },
});
const integerArray = customType<{ data: number[]; driverData: string | number[] }>({
  dataType: () => 'integer[]',
  toDriver: (value) => `{${value.join(',')}}`,
  fromDriver: (value) =>
    Array.isArray(value)
      ? value
      : value === '{}'
        ? []
        : value
            .slice(1, -1)
            .split(',')
            .map((item) => Number(item)),
});

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export type DominantColor = { hex: string; ratio: number };
export type ProcessingState = {
  steps?: { key: string; status: string; at?: string; detail?: unknown }[];
  attempt?: number;
  [key: string]: unknown;
};

/** §5.3 `asset_folder`. Declared first: `asset.folder_id` points at it. */
export const assetFolder = pgTable(
  'asset_folder',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id),
    parent_id: uuid('parent_id').references((): AnyPgColumn => assetFolder.id, {
      onDelete: 'restrict',
    }),
    name: text('name').notNull(),
    path_ids: uuidArray('path_ids')
      .notNull()
      .default(sql`'{}'::uuid[]`),
    path_names: text('path_names').notNull(),
    depth: smallint('depth').notNull().default(0),
    sort: integer('sort').notNull().default(0),
    color: text('color'),
    description: text('description'),
    default_visibility: text('default_visibility', { enum: ASSET_VISIBILITIES }),
    is_system: boolean('is_system').notNull().default(false),
    system_key: text('system_key'),
    asset_count: integer('asset_count').notNull().default(0),
    total_bytes: bigint('total_bytes', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('asset_folder_sibling_name_uq').on(
      t.environment_id,
      sql`coalesce(${t.parent_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`lower(${t.name})`,
    ),
    index('asset_folder_env_parent_sort_idx').on(t.environment_id, t.parent_id, t.sort),
    index('asset_folder_env_path_gin').using('gin', t.environment_id, t.path_ids),
    uniqueIndex('asset_folder_env_system_key_uq')
      .on(t.environment_id, t.system_key)
      .where(sql`${t.system_key} is not null`),
    check('asset_folder_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check('asset_folder_name_chars', sql`${t.name} !~ '[/\\\\]'`),
    check('asset_folder_depth_range', sql`${t.depth} between 0 and 7`),
    check('asset_folder_color_format', sql`${t.color} is null or ${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check(
      'asset_folder_description_length',
      sql`${t.description} is null or char_length(${t.description}) <= 500`,
    ),
  ],
);

/** §5.1 `asset`. */
export const asset = pgTable(
  'asset',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id),
    kind: text('kind', { enum: ASSET_KINDS }).$type<AssetKind>().notNull(),
    status: text('status', { enum: ASSET_STATUSES })
      .$type<AssetStatus>()
      .notNull()
      .default('pending_upload'),
    visibility: text('visibility', { enum: ASSET_VISIBILITIES }).notNull().default('public'),
    name: text('name').notNull(),
    seo_filename: text('seo_filename').notNull(),
    original_filename: text('original_filename'),
    extension: text('extension'),
    mime_type: text('mime_type'),
    bytes: bigint('bytes', { mode: 'number' }),
    checksum_sha256: char('checksum_sha256', { length: 64 }),
    /** FK → asset_version.id (set when the first version becomes current). */
    current_version_id: uuid('current_version_id').references((): AnyPgColumn => assetVersion.id, {
      onDelete: 'set null',
    }),
    version_number: integer('version_number').notNull().default(0),
    delivery_rev: integer('delivery_rev').notNull().default(1),
    width: integer('width'),
    height: integer('height'),
    orientation: text('orientation', { enum: ASSET_ORIENTATIONS }),
    has_alpha: boolean('has_alpha'),
    is_animated: boolean('is_animated'),
    frame_count: integer('frame_count'),
    duration_ms: integer('duration_ms'),
    frame_rate: numeric('frame_rate', { precision: 6, scale: 3 }),
    has_audio_track: boolean('has_audio_track'),
    page_count: integer('page_count'),
    dominant_colors: jsonb('dominant_colors').$type<DominantColor[]>(),
    blurhash: text('blurhash'),
    lqip_data_uri: text('lqip_data_uri'),
    focal_point_x: numeric('focal_point_x', { precision: 5, scale: 4 }),
    focal_point_y: numeric('focal_point_y', { precision: 5, scale: 4 }),
    default_crop: jsonb('default_crop').$type<{ x: number; y: number; w: number; h: number }>(),
    rotation: smallint('rotation').notNull().default(0),
    alt: text('alt'),
    title: text('title'),
    caption: text('caption'),
    description: text('description'),
    alt_source: text('alt_source', { enum: ASSET_ALT_SOURCES }),
    ai_alt_suggestion: text('ai_alt_suggestion'),
    ai_labels: jsonb('ai_labels')
      .$type<{ label: string; confidence: number }[]>()
      .notNull()
      .default([]),
    source: text('source', { enum: ASSET_SOURCES }).$type<AssetSource>().notNull(),
    source_url: text('source_url'),
    /** FK → app.id (ON DELETE SET NULL) arrives with F04 apps. */
    source_app_id: uuid('source_app_id'),
    folder_id: uuid('folder_id').references(() => assetFolder.id, { onDelete: 'set null' }),
    external_provider: text('external_provider', { enum: EXTERNAL_PROVIDERS }),
    external_id: text('external_id'),
    external_embed_url: text('external_embed_url'),
    external_status: text('external_status', { enum: EXTERNAL_STATUSES }),
    oembed: jsonb('oembed').$type<Record<string, unknown>>(),
    media_details: jsonb('media_details').$type<Record<string, unknown>>().notNull().default({}),
    exif: jsonb('exif').$type<Record<string, unknown>>(),
    metadata_stripped: boolean('metadata_stripped').notNull().default(false),
    scan_status: text('scan_status', { enum: SCAN_STATUSES })
      .$type<ScanStatus>()
      .notNull()
      .default('pending'),
    scan_signature: text('scan_signature'),
    processing: jsonb('processing').$type<ProcessingState>().notNull().default({}),
    failure_code: text('failure_code'),
    failure_message: text('failure_message'),
    credit: text('credit'),
    copyright_holder: text('copyright_holder'),
    license_type: text('license_type', { enum: LICENSE_TYPES }).notNull().default('unknown'),
    license_url: text('license_url'),
    license_expires_on: date('license_expires_on', { mode: 'string' }),
    license_status: text('license_status', { enum: LICENSE_STATUSES }).notNull().default('none'),
    rights_notes: text('rights_notes'),
    usage_count: integer('usage_count').notNull().default(0),
    last_used_at: timestamptz('last_used_at'),
    /** Tags joined for full-text search (B weight); maintained with `asset_tag`. */
    search_tags: text('search_tags').notNull().default(''),
    search_text: tsvector('search_text').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', coalesce(name, '')), 'A') || setweight(to_tsvector('simple', coalesce(alt, '') || ' ' || coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(search_tags, '')), 'B') || setweight(to_tsvector('simple', coalesce(caption, '') || ' ' || coalesce(description, '')), 'C')`,
    ),
    uploaded_at: timestamptz('uploaded_at'),
    ready_at: timestamptz('ready_at'),
    external_reference: text('external_reference'),
    deleted_at: timestamptz('deleted_at'),
    deleted_by_type: text('deleted_by_type').$type<ActorType>(),
    deleted_by_id: uuid('deleted_by_id'),
    purge_after: timestamptz('purge_after'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('asset_env_folder_idx')
      .on(t.environment_id, t.folder_id, sql`${t.created_at} desc`)
      .where(sql`${t.deleted_at} is null`),
    index('asset_env_kind_idx')
      .on(t.environment_id, t.kind, t.status)
      .where(sql`${t.deleted_at} is null`),
    index('asset_env_checksum_idx')
      .on(t.environment_id, t.checksum_sha256)
      .where(sql`${t.deleted_at} is null`),
    uniqueIndex('asset_env_extref_uq')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} is not null and ${t.deleted_at} is null`),
    index('asset_env_search_gin').using('gin', t.search_text),
    index('asset_env_name_trgm').using('gin', t.environment_id, sql`${t.name} gin_trgm_ops`),
    index('asset_env_unused_idx')
      .on(t.environment_id, t.usage_count, t.created_at)
      .where(sql`${t.deleted_at} is null`),
    index('asset_env_license_idx')
      .on(t.environment_id, t.license_expires_on)
      .where(sql`${t.license_expires_on} is not null`),
    index('asset_env_missing_alt_idx')
      .on(t.environment_id, t.kind)
      .where(
        sql`${t.alt} is null and ${t.kind} in ('image', 'spin_360') and ${t.deleted_at} is null`,
      ),
    index('asset_purge_idx')
      .on(t.purge_after)
      .where(sql`${t.deleted_at} is not null`),
    uniqueIndex('asset_env_external_uq')
      .on(t.environment_id, t.external_provider, t.external_id)
      .where(sql`${t.kind} = 'external_video' and ${t.deleted_at} is null`),
    index('asset_env_current_version_idx').on(t.current_version_id),
    oneOf('asset_kind_enum', t.kind, ASSET_KINDS),
    oneOf('asset_status_enum', t.status, ASSET_STATUSES),
    oneOf('asset_visibility_enum', t.visibility, ASSET_VISIBILITIES),
    oneOf('asset_source_enum', t.source, ASSET_SOURCES),
    oneOf('asset_scan_status_enum', t.scan_status, SCAN_STATUSES),
    oneOf('asset_license_type_enum', t.license_type, LICENSE_TYPES),
    oneOf('asset_license_status_enum', t.license_status, LICENSE_STATUSES),
    check('asset_name_length', sql`char_length(${t.name}) between 1 and 255`),
    check(
      'asset_seo_filename_format',
      sql`${t.seo_filename} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.seo_filename}) <= 120`,
    ),
    check('asset_bytes_nonneg', sql`${t.bytes} is null or ${t.bytes} >= 0`),
    check('asset_version_number_nonneg', sql`${t.version_number} >= 0`),
    check('asset_delivery_rev_positive', sql`${t.delivery_rev} >= 1`),
    check(
      'asset_dimensions_range',
      sql`(${t.width} is null or ${t.width} between 1 and 65535) and (${t.height} is null or ${t.height} between 1 and 65535)`,
    ),
    check(
      'asset_focal_point_range',
      sql`(${t.focal_point_x} is null) = (${t.focal_point_y} is null) and (${t.focal_point_x} is null or (${t.focal_point_x} between 0 and 1 and ${t.focal_point_y} between 0 and 1))`,
    ),
    check('asset_rotation_values', sql`${t.rotation} in (0, 90, 180, 270)`),
    check(
      'asset_text_lengths',
      sql`(${t.alt} is null or char_length(${t.alt}) <= 512) and (${t.title} is null or char_length(${t.title}) <= 255) and (${t.caption} is null or char_length(${t.caption}) <= 1000) and (${t.description} is null or char_length(${t.description}) <= 5000)`,
    ),
    check(
      'asset_external_video_fields',
      sql`(${t.kind} = 'external_video') = (${t.external_provider} is not null)`,
    ),
    check('asset_usage_count_nonneg', sql`${t.usage_count} >= 0`),
  ],
);

/** §5.4 `asset_version` (prefix `asv`): one uploaded file of an asset. */
export const assetVersion = pgTable(
  'asset_version',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id),
    asset_id: uuid('asset_id')
      .notNull()
      .references((): AnyPgColumn => asset.id, { onDelete: 'cascade' }),
    version_number: integer('version_number').notNull(),
    storage_key: text('storage_key').notNull(),
    storage_class: text('storage_class', { enum: STORAGE_CLASSES }).notNull().default('standard'),
    original_filename: text('original_filename').notNull(),
    mime_type: text('mime_type').notNull(),
    declared_mime_type: text('declared_mime_type'),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    uploaded_bytes: bigint('uploaded_bytes', { mode: 'number' }).notNull(),
    checksum_sha256: char('checksum_sha256', { length: 64 }).notNull(),
    uploaded_checksum_sha256: char('uploaded_checksum_sha256', { length: 64 }).notNull(),
    width: integer('width'),
    height: integer('height'),
    duration_ms: integer('duration_ms'),
    page_count: integer('page_count'),
    scan_status: text('scan_status', { enum: SCAN_STATUSES }).notNull().default('pending'),
    upload_session_id: uuid('upload_session_id').references((): AnyPgColumn => uploadSession.id, {
      onDelete: 'set null',
    }),
    change_note: text('change_note'),
    /** F09.3 job state: the worker claims `queued` versions, and `running` ones whose lock expired. */
    pipeline_state: text('pipeline_state', { enum: PIPELINE_STATES }).notNull().default('queued'),
    pipeline_attempt: integer('pipeline_attempt').notNull().default(0),
    pipeline_next_at: timestamptz('pipeline_next_at'),
    pipeline_locked_until: timestamptz('pipeline_locked_until'),
    pipeline_started_at: timestamptz('pipeline_started_at'),
    is_current: boolean('is_current').notNull().default(false),
    replaced_at: timestamptz('replaced_at'),
    purge_after: timestamptz('purge_after'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('asset_version_number_uq').on(t.environment_id, t.asset_id, t.version_number),
    uniqueIndex('asset_version_storage_key_uq').on(t.storage_key),
    uniqueIndex('asset_version_current_uq')
      .on(t.asset_id)
      .where(sql`${t.is_current}`),
    index('asset_version_checksum_idx').on(t.environment_id, t.uploaded_checksum_sha256),
    index('asset_version_purge_idx')
      .on(t.purge_after)
      .where(sql`${t.purge_after} is not null`),
    oneOf('asset_version_storage_class_enum', t.storage_class, STORAGE_CLASSES),
    oneOf('asset_version_scan_status_enum', t.scan_status, SCAN_STATUSES),
    oneOf('asset_version_pipeline_state_enum', t.pipeline_state, PIPELINE_STATES),
    index('asset_version_pipeline_idx')
      .on(t.pipeline_state, t.pipeline_next_at)
      .where(sql`${t.pipeline_state} in ('queued', 'running')`),
    check('asset_version_number_positive', sql`${t.version_number} >= 1`),
    check(
      'asset_version_change_note_length',
      sql`${t.change_note} is null or char_length(${t.change_note}) <= 500`,
    ),
  ],
);

/** §5.8 `upload_session` (prefix `upl`). */
export const uploadSession = pgTable(
  'upload_session',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id),
    flow: text('flow', { enum: UPLOAD_FLOWS }).notNull(),
    status: text('status', { enum: UPLOAD_STATUSES }).notNull().default('created'),
    asset_id: uuid('asset_id').references((): AnyPgColumn => asset.id, { onDelete: 'set null' }),
    replace_asset_id: uuid('replace_asset_id').references((): AnyPgColumn => asset.id, {
      onDelete: 'set null',
    }),
    parent_session_id: uuid('parent_session_id').references((): AnyPgColumn => uploadSession.id, {
      onDelete: 'cascade',
    }),
    intended_kind: text('intended_kind', { enum: ASSET_KINDS }),
    filename: text('filename'),
    declared_mime_type: text('declared_mime_type'),
    declared_bytes: bigint('declared_bytes', { mode: 'number' }),
    declared_checksum_sha256: char('declared_checksum_sha256', { length: 64 }),
    received_bytes: bigint('received_bytes', { mode: 'number' }).notNull().default(0),
    part_size_bytes: integer('part_size_bytes'),
    part_count: integer('part_count'),
    parts: jsonb('parts').$type<UploadPart[]>().notNull().default([]),
    storage_upload_id: text('storage_upload_id'),
    staging_key: text('staging_key'),
    source_url: text('source_url'),
    source_headers: jsonb('source_headers').$type<Record<string, string>>(),
    target_folder_id: uuid('target_folder_id').references(() => assetFolder.id),
    visibility: text('visibility', { enum: ASSET_VISIBILITIES }),
    asset_defaults: jsonb('asset_defaults').$type<Record<string, unknown>>().notNull().default({}),
    zip_options: jsonb('zip_options').$type<Record<string, unknown>>(),
    zip_stats: jsonb('zip_stats').$type<Record<string, unknown>>(),
    app_action: jsonb('app_action').$type<Record<string, unknown>>(),
    dedupe_result: jsonb('dedupe_result').$type<{ duplicate_of: string; action: string }>(),
    client: jsonb('client').$type<Record<string, unknown>>(),
    error_code: text('error_code'),
    error_message: text('error_message'),
    expires_at: timestamptz('expires_at')
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    completed_at: timestamptz('completed_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('upload_session_env_status_expiry_idx').on(t.environment_id, t.status, t.expires_at),
    index('upload_session_env_parent_idx').on(t.environment_id, t.parent_session_id),
    index('upload_session_env_creator_idx').on(t.environment_id, t.created_by_id, t.created_at),
    index('upload_session_env_checksum_idx').on(t.environment_id, t.declared_checksum_sha256),
    oneOf('upload_session_flow_enum', t.flow, UPLOAD_FLOWS),
    oneOf('upload_session_status_enum', t.status, UPLOAD_STATUSES),
    check('upload_session_filename_length', sql`char_length(${t.filename}) <= 255`),
    check('upload_session_declared_bytes', sql`${t.declared_bytes} > 0`),
    check('upload_session_part_count', sql`${t.part_count} between 1 and 10000`),
    check('upload_session_source_url_length', sql`char_length(${t.source_url}) <= 2048`),
  ],
);

/** §5.2 `asset_translation`. */
export const assetTranslation = pgTable(
  'asset_translation',
  {
    environment_id: environmentId().references(() => environment.id),
    asset_id: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    alt: text('alt'),
    title: text('title'),
    caption: text('caption'),
    description: text('description'),
    translated_by: text('translated_by', { enum: ASSET_TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: ASSET_TRANSLATION_STATUSES }).notNull().default('published'),
    /** sha256 of the default-locale `alt|title|caption|description` when this row was saved. */
    source_hash: char('source_hash', { length: 64 }).notNull(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.asset_id, t.locale] }),
    index('asset_translation_locale_idx').on(t.environment_id, t.locale, t.status),
    oneOf('asset_translation_by_enum', t.translated_by, ASSET_TRANSLATED_BY),
    oneOf('asset_translation_status_enum', t.status, ASSET_TRANSLATION_STATUSES),
    check(
      'asset_translation_text_lengths',
      sql`(${t.alt} is null or char_length(${t.alt}) <= 512) and (${t.title} is null or char_length(${t.title}) <= 255) and (${t.caption} is null or char_length(${t.caption}) <= 1000) and (${t.description} is null or char_length(${t.description}) <= 5000)`,
    ),
  ],
);

/** §5.6 `asset_tag`: free-text media tags, independent of F08 `tag`. */
export const assetTag = pgTable(
  'asset_tag',
  {
    environment_id: environmentId().references(() => environment.id),
    asset_id: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'cascade' }),
    tag: text('tag').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.asset_id, t.tag] }),
    index('asset_tag_env_tag_idx').on(t.environment_id, t.tag),
    check('asset_tag_length', sql`char_length(${t.tag}) between 1 and 64`),
  ],
);

/** §5.7 `asset_usage` (F09.5): the reverse index of references, written by the owning modules in their own transaction. */
export const assetUsage = pgTable(
  'asset_usage',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id),
    asset_id: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'restrict' }),
    entity_type: text('entity_type').notNull(),
    entity_id: uuid('entity_id').notNull(),
    field: text('field').notNull(),
    locale: text('locale'),
    sub_ref: text('sub_ref'),
    is_storefront_visible: boolean('is_storefront_visible').notNull().default(true),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('asset_usage_key_uq').on(
      t.environment_id,
      t.asset_id,
      t.entity_type,
      t.entity_id,
      t.field,
      sql`coalesce(${t.locale}, '')`,
      sql`coalesce(${t.sub_ref}, '')`,
    ),
    index('asset_usage_entity_idx').on(t.environment_id, t.entity_type, t.entity_id),
    index('asset_usage_asset_idx').on(t.environment_id, t.asset_id),
    check('asset_usage_field_length', sql`char_length(${t.field}) between 1 and 128`),
    check(
      'asset_usage_sub_ref_length',
      sql`${t.sub_ref} is null or char_length(${t.sub_ref}) <= 64`,
    ),
  ],
);

const environmentKey = () =>
  uuid('environment_id')
    .primaryKey()
    .default(sql`current_setting('app.environment_id')::uuid`)
    .references(() => environment.id, { onDelete: 'cascade' });

/** §5.10 `media_settings`: 1:1 with the environment, keyed by `environment_id`. */
export const mediaSettings = pgTable(
  'media_settings',
  {
    environment_id: environmentKey(),
    media_path_token: char('media_path_token', { length: 10 }).notNull(),
    /** Rotation (F09.7): the old token keeps redirecting to the new one until it expires. */
    previous_media_path_token: char('previous_media_path_token', { length: 10 }),
    previous_path_token_expires_at: timestamptz('previous_path_token_expires_at'),
    /** FK → environment_domain.id (type `media`) arrives with F09.7. */
    custom_domain_id: uuid('custom_domain_id'),
    signing_mode: text('signing_mode', { enum: SIGNING_MODES })
      .notNull()
      .default('presets_unsigned'),
    /** Reference into the secret store (F09.7 rotates it); never a secret itself. */
    signing_secret_ref: text('signing_secret_ref').notNull(),
    previous_signing_secret_ref: text('previous_signing_secret_ref'),
    previous_secret_expires_at: timestamptz('previous_secret_expires_at'),
    allowed_widths: integerArray('allowed_widths')
      .notNull()
      .default(sql.raw(`'{${DEFAULT_ALLOWED_WIDTHS.join(',')}}'::integer[]`)),
    max_output_dimension: integer('max_output_dimension').notNull().default(4096),
    default_quality: smallint('default_quality').notNull().default(80),
    auto_format: boolean('auto_format').notNull().default(true),
    allowed_mime_types: jsonb('allowed_mime_types')
      .$type<AllowedMimeTypes>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_ALLOWED_MIME_TYPES)}'::jsonb`)),
    max_bytes: jsonb('max_bytes')
      .$type<Record<string, number>>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_MAX_BYTES)}'::jsonb`)),
    max_image_megapixels: integer('max_image_megapixels').notNull().default(100),
    max_video_duration_s: integer('max_video_duration_s').notNull().default(1800),
    default_visibility: text('default_visibility', { enum: ASSET_VISIBILITIES })
      .notNull()
      .default('public'),
    dedupe_mode: text('dedupe_mode', { enum: DEDUPE_MODES }).notNull().default('warn'),
    strip_metadata: boolean('strip_metadata').notNull().default(true),
    strip_gps: boolean('strip_gps').notNull().default(true),
    retain_exif_fields: textArray('retain_exif_fields')
      .notNull()
      .default(sql.raw(`'{${DEFAULT_RETAIN_EXIF_FIELDS.join(',')}}'::text[]`)),
    virus_scan: text('virus_scan', { enum: VIRUS_SCAN_MODES }).notNull().default('all'),
    svg_policy: text('svg_policy', { enum: SVG_POLICIES }).notNull().default('sanitize'),
    video_ladder_profile: text('video_ladder_profile', { enum: VIDEO_LADDER_PROFILES })
      .notNull()
      .default('standard'),
    video_formats: textArray('video_formats')
      .notNull()
      .default(sql`'{hls,dash,mp4}'::text[]`),
    loop_clip_default: jsonb('loop_clip_default')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_LOOP_CLIP)}'::jsonb`)),
    delete_policy: text('delete_policy', { enum: DELETE_POLICIES }).notNull().default('block'),
    trash_retention_days: smallint('trash_retention_days').notNull().default(30),
    version_retention_days: smallint('version_retention_days').notNull().default(30),
    private_url_ttl_s: integer('private_url_ttl_s').notNull().default(900),
    license_warning_days: smallint('license_warning_days').notNull().default(30),
    license_expiry_action: text('license_expiry_action', { enum: LICENSE_EXPIRY_ACTIONS })
      .notNull()
      .default('warn'),
    hotlink_allowed_referrers: textArray('hotlink_allowed_referrers'),
    ai_alt_text: text('ai_alt_text', { enum: AI_ALT_TEXT_MODES }).notNull().default('suggest'),
    ai_alt_app_id: uuid('ai_alt_app_id'),
    storefront_uploads: jsonb('storefront_uploads')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_STOREFRONT_UPLOADS)}'::jsonb`)),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    pgPolicy('tenant_isolation', {
      as: 'permissive',
      for: 'all',
      using: sql`environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)`,
      withCheck: sql`environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)`,
    }),
    uniqueIndex('media_settings_path_token_uq').on(t.media_path_token),
    uniqueIndex('media_settings_previous_path_token_uq')
      .on(t.previous_media_path_token)
      .where(sql`${t.previous_media_path_token} is not null`),
    oneOf('media_settings_signing_mode_enum', t.signing_mode, SIGNING_MODES),
    oneOf('media_settings_dedupe_mode_enum', t.dedupe_mode, DEDUPE_MODES),
    oneOf('media_settings_virus_scan_enum', t.virus_scan, VIRUS_SCAN_MODES),
    oneOf('media_settings_svg_policy_enum', t.svg_policy, SVG_POLICIES),
    oneOf('media_settings_ladder_enum', t.video_ladder_profile, VIDEO_LADDER_PROFILES),
    oneOf('media_settings_delete_policy_enum', t.delete_policy, DELETE_POLICIES),
    oneOf('media_settings_visibility_enum', t.default_visibility, ASSET_VISIBILITIES),
    oneOf('media_settings_license_action_enum', t.license_expiry_action, LICENSE_EXPIRY_ACTIONS),
    oneOf('media_settings_ai_alt_enum', t.ai_alt_text, AI_ALT_TEXT_MODES),
    check('media_settings_output_dimension', sql`${t.max_output_dimension} between 256 and 8192`),
    check('media_settings_quality_range', sql`${t.default_quality} between 30 and 100`),
    check('media_settings_megapixels_range', sql`${t.max_image_megapixels} between 1 and 250`),
    check('media_settings_trash_days', sql`${t.trash_retention_days} between 1 and 90`),
    check('media_settings_version_days', sql`${t.version_retention_days} between 0 and 365`),
    check('media_settings_ttl_range', sql`${t.private_url_ttl_s} between 60 and 604800`),
    check('media_settings_license_days', sql`${t.license_warning_days} between 1 and 180`),
  ],
);

export const RENDITION_ROLES = [
  'image_preset',
  'placeholder',
  'hls_master',
  'hls_media_playlist',
  'dash_manifest',
  'video_ladder_rung',
  'mp4_fallback',
  'poster',
  'thumbnail_sprite',
  'sprite_vtt',
  'loop_clip',
  'caption',
  'audio_transcode',
  'waveform',
  'document_preview',
  'document_text',
  'model_glb',
  'model_glb_optimized',
  'model_usdz',
  'model_poster',
  'model_validation_report',
  'spin_frame',
  'external_poster',
  'app_output',
] as const;
export type RenditionRole = (typeof RENDITION_ROLES)[number];
export const RENDITION_SOURCES = ['derived', 'uploaded', 'app'] as const;
export const RENDITION_STATUSES = ['pending', 'processing', 'ready', 'failed'] as const;
export const CAPTION_KINDS = ['subtitles', 'captions', 'descriptions', 'chapters'] as const;
export const PRESET_APPLIES_TO = [
  'image',
  'video',
  'spin_360',
  'model_3d',
  'document',
  'external_video',
] as const;
export type PresetAppliesTo = (typeof PRESET_APPLIES_TO)[number];
/** §5.9: at most this many presets per environment may eagerly generate renditions. */
export const MAX_PREGENERATED_PRESETS = 10;

export type PresetParams = Record<string, string | number | boolean>;

/** §5.9 `image_transform_preset` (prefix `itp`): a named transform used as `p_<slug>` in URLs. */
export const imageTransformPreset = pgTable(
  'image_transform_preset',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    params: jsonb('params').$type<PresetParams>().notNull(),
    allow_overrides: textArray('allow_overrides')
      .notNull()
      .default(sql`'{dpr,f}'::text[]`),
    srcset_widths: integerArray('srcset_widths'),
    pregenerate: boolean('pregenerate').notNull().default(false),
    applies_to: textArray('applies_to')
      .notNull()
      .default(sql`'{image}'::text[]`),
    is_system: boolean('is_system').notNull().default(false),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('image_transform_preset_env_slug_uq').on(t.environment_id, t.slug),
    check('image_transform_preset_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check('image_transform_preset_slug_format', sql`${t.slug} ~ '^[a-z0-9][a-z0-9_]{1,47}$'`),
    check(
      'image_transform_preset_description_length',
      sql`${t.description} is null or char_length(${t.description}) <= 500`,
    ),
    check(
      'image_transform_preset_srcset_count',
      sql`${t.srcset_widths} is null or cardinality(${t.srcset_widths}) between 1 and 12`,
    ),
  ],
);

/** §5.5 `asset_rendition`: persisted derived or attached files. On-the-fly transforms never land here. */
export const assetRendition = pgTable(
  'asset_rendition',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id),
    asset_id: uuid('asset_id')
      .notNull()
      .references((): AnyPgColumn => asset.id, { onDelete: 'cascade' }),
    asset_version_id: uuid('asset_version_id').references((): AnyPgColumn => assetVersion.id, {
      onDelete: 'cascade',
    }),
    role: text('role', { enum: RENDITION_ROLES }).notNull(),
    preset_id: uuid('preset_id').references((): AnyPgColumn => imageTransformPreset.id, {
      onDelete: 'cascade',
    }),
    params_hash: char('params_hash', { length: 16 }),
    format: text('format'),
    mime_type: text('mime_type').notNull(),
    storage_key: text('storage_key'),
    bytes: bigint('bytes', { mode: 'number' }),
    width: integer('width'),
    height: integer('height'),
    duration_ms: integer('duration_ms'),
    bitrate_kbps: integer('bitrate_kbps'),
    codec: text('codec'),
    label: text('label'),
    sequence_index: integer('sequence_index'),
    locale: text('locale'),
    caption_kind: text('caption_kind', { enum: CAPTION_KINDS }),
    is_default: boolean('is_default').notNull().default(false),
    source: text('source', { enum: RENDITION_SOURCES }).notNull().default('derived'),
    // F04 apps own the `app` table; the foreign key arrives with it.
    source_app_id: uuid('source_app_id'),
    status: text('status', { enum: RENDITION_STATUSES }).notNull().default('pending'),
    error_code: text('error_code'),
    attempts: smallint('attempts').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('asset_rendition_role_enum', t.role, RENDITION_ROLES),
    oneOf('asset_rendition_source_enum', t.source, RENDITION_SOURCES),
    oneOf('asset_rendition_status_enum', t.status, RENDITION_STATUSES),
    index('asset_rendition_asset_idx').on(t.environment_id, t.asset_id, t.role),
    index('asset_rendition_version_idx').on(t.asset_version_id),
    uniqueIndex('asset_rendition_preset_uq')
      .on(t.asset_version_id, t.preset_id, t.params_hash, t.format)
      .where(sql`${t.role} = 'image_preset'`),
    index('asset_rendition_pending_idx')
      .on(t.status, t.updated_at)
      .where(sql`${t.status} in ('pending', 'processing')`),
    check('asset_rendition_attempts_range', sql`${t.attempts} between 0 and 5`),
    check('asset_rendition_label_length', sql`${t.label} is null or char_length(${t.label}) <= 64`),
    check(
      'asset_rendition_caption_kind',
      sql`(${t.role} = 'caption') = (${t.caption_kind} is not null)`,
    ),
    check('asset_rendition_sequence', sql`${t.sequence_index} is null or ${t.sequence_index} >= 0`),
  ],
);
