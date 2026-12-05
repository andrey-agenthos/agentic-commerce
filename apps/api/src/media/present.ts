import {
  encodePublicId,
  type Asset,
  type AssetFolder,
  type AssetTranslation,
  type MediaSettings,
} from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import { sourceHash } from './rules.js';

export type AssetRow = typeof schema.asset.$inferSelect;
export type FolderRow = typeof schema.assetFolder.$inferSelect;
export type TranslationRow = typeof schema.assetTranslation.$inferSelect;
export type SettingsRow = typeof schema.mediaSettings.$inferSelect;

const iso = (value: Date | string): string => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null): string | null =>
  value === null ? null : iso(value);

export const assetId = (uuid: string): string => encodePublicId('ast', uuid);
export const folderId = (uuid: string): string => encodePublicId('fld', uuid);

export type FolderRef = { id: string; path_names: string };
export type AssetOverlay = Partial<
  Pick<AssetRow, 'alt' | 'title' | 'caption' | 'description'>
> | null;

/** §9.1 `Asset` (Admin). No storage keys; delivery URLs arrive with F09.4. */
export function presentAsset(
  row: AssetRow,
  tags: readonly string[],
  folder: FolderRef | null,
  overlay: AssetOverlay = null,
): Asset {
  const focal =
    row.focal_point_x === null || row.focal_point_y === null
      ? null
      : { x: Number(row.focal_point_x), y: Number(row.focal_point_y) };
  return {
    id: assetId(row.id),
    kind: row.kind,
    status: row.status,
    visibility: row.visibility,
    name: row.name,
    seo_filename: row.seo_filename,
    original_filename: row.original_filename,
    extension: row.extension,
    mime_type: row.mime_type,
    bytes: row.bytes,
    checksum_sha256: row.checksum_sha256,
    version_number: row.version_number,
    delivery_rev: row.delivery_rev,
    width: row.width,
    height: row.height,
    orientation: row.orientation,
    has_alpha: row.has_alpha,
    is_animated: row.is_animated,
    frame_count: row.frame_count,
    duration_ms: row.duration_ms,
    frame_rate: row.frame_rate,
    has_audio_track: row.has_audio_track,
    page_count: row.page_count,
    dominant_colors: row.dominant_colors,
    placeholder: { blurhash: row.blurhash, lqip_data_uri: row.lqip_data_uri },
    focal_point: focal,
    default_crop: row.default_crop,
    rotation: row.rotation,
    alt: overlay?.alt ?? row.alt,
    title: overlay?.title ?? row.title,
    caption: overlay?.caption ?? row.caption,
    description: overlay?.description ?? row.description,
    alt_source: row.alt_source,
    ai_alt_suggestion: row.ai_alt_suggestion,
    ai_labels: row.ai_labels,
    tags: [...tags],
    folder: folder ? { id: folderId(folder.id), path: folder.path_names } : null,
    source: row.source,
    source_url: row.source_url,
    license: {
      type: row.license_type,
      credit: row.credit,
      copyright_holder: row.copyright_holder,
      url: row.license_url,
      expires_on: row.license_expires_on,
      status: row.license_status,
      notes: row.rights_notes,
    },
    usage_count: row.usage_count,
    last_used_at: isoOrNull(row.last_used_at),
    scan_status: row.scan_status,
    failure_code: row.failure_code,
    failure_message: row.failure_message,
    external:
      row.external_provider === null
        ? null
        : {
            provider: row.external_provider,
            id: row.external_id,
            embed_url: row.external_embed_url,
            status: row.external_status,
            oembed: row.oembed,
          },
    media_details: row.media_details,
    exif: row.exif,
    metadata_stripped: row.metadata_stripped,
    external_reference: row.external_reference,
    uploaded_at: isoOrNull(row.uploaded_at),
    ready_at: isoOrNull(row.ready_at),
    deleted_at: isoOrNull(row.deleted_at),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
    metadata: row.metadata,
    private_metadata: row.private_metadata,
  };
}

export function presentFolder(row: FolderRow): AssetFolder {
  return {
    id: folderId(row.id),
    parent_id: row.parent_id === null ? null : folderId(row.parent_id),
    name: row.name,
    path_ids: row.path_ids.map(folderId),
    path_names: row.path_names,
    depth: row.depth,
    sort: row.sort,
    color: row.color,
    description: row.description,
    default_visibility: row.default_visibility,
    is_system: row.is_system,
    system_key: row.system_key,
    asset_count: row.asset_count,
    total_bytes: row.total_bytes,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
    metadata: row.metadata,
  };
}

export function presentTranslation(row: TranslationRow, current: AssetRow): AssetTranslation {
  return {
    asset_id: assetId(row.asset_id),
    locale: row.locale,
    alt: row.alt,
    title: row.title,
    caption: row.caption,
    description: row.description,
    translated_by: row.translated_by,
    status: row.status,
    outdated: row.source_hash !== sourceHash(current),
    updated_at: iso(row.updated_at),
  };
}

export function presentSettings(row: SettingsRow): MediaSettings {
  return {
    environment_id: encodePublicId('env', row.environment_id),
    signing_mode: row.signing_mode,
    allowed_widths: row.allowed_widths,
    max_output_dimension: row.max_output_dimension,
    default_quality: row.default_quality,
    auto_format: row.auto_format,
    allowed_mime_types: row.allowed_mime_types,
    max_bytes: row.max_bytes,
    max_image_megapixels: row.max_image_megapixels,
    max_video_duration_s: row.max_video_duration_s,
    default_visibility: row.default_visibility,
    dedupe_mode: row.dedupe_mode,
    strip_metadata: row.strip_metadata,
    strip_gps: row.strip_gps,
    retain_exif_fields: row.retain_exif_fields,
    virus_scan: row.virus_scan,
    svg_policy: row.svg_policy,
    video_ladder_profile: row.video_ladder_profile,
    video_formats: row.video_formats,
    loop_clip_default: row.loop_clip_default,
    delete_policy: row.delete_policy,
    trash_retention_days: row.trash_retention_days,
    version_retention_days: row.version_retention_days,
    private_url_ttl_s: row.private_url_ttl_s,
    license_warning_days: row.license_warning_days,
    license_expiry_action: row.license_expiry_action,
    hotlink_allowed_referrers: row.hotlink_allowed_referrers,
    ai_alt_text: row.ai_alt_text,
    storefront_uploads: row.storefront_uploads,
    updated_at: iso(row.updated_at),
    version: row.version,
  };
}

/** Presents rows with their tags and folder paths: two queries for the whole page. */
export async function presentAssets(
  rows: readonly AssetRow[],
  overlays: ReadonlyMap<string, AssetOverlay> = new Map(),
): Promise<Asset[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const tagRows = await db
    .select({ asset_id: schema.assetTag.asset_id, tag: schema.assetTag.tag })
    .from(schema.assetTag)
    .where(inArray(schema.assetTag.asset_id, ids))
    .orderBy(schema.assetTag.tag);
  const tags = new Map<string, string[]>();
  for (const { asset_id, tag } of tagRows) tags.set(asset_id, [...(tags.get(asset_id) ?? []), tag]);
  const folderIds = [...new Set(rows.flatMap((row) => (row.folder_id ? [row.folder_id] : [])))];
  const folders = new Map<string, FolderRef>();
  if (folderIds.length > 0) {
    const found = await db
      .select({ id: schema.assetFolder.id, path_names: schema.assetFolder.path_names })
      .from(schema.assetFolder)
      .where(inArray(schema.assetFolder.id, folderIds));
    for (const folder of found) folders.set(folder.id, folder);
  }
  return rows.map((row) =>
    presentAsset(
      row,
      tags.get(row.id) ?? [],
      row.folder_id ? (folders.get(row.folder_id) ?? null) : null,
      overlays.get(row.id) ?? null,
    ),
  );
}
