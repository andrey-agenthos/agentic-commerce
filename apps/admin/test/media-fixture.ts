import { SAMPLE_ASSET, type Asset, type AssetFolder } from '@commerce/contracts';

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

export const id22 = (prefix: string, n: number) => `${prefix}_${String(n).padStart(22, '0')}`;

export function asset(n: number, extra: Partial<Asset> = {}): Asset {
  return {
    ...SAMPLE_ASSET,
    id: id22('ast', n),
    name: `Photo ${String(n)}`,
    seo_filename: `photo-${String(n)}`,
    original_filename: `IMG_${String(n)}.jpg`,
    status: 'ready',
    mime_type: 'image/jpeg',
    bytes: 1_200_000,
    width: 1200,
    height: 800,
    version_number: 1,
    alt: `Alt ${String(n)}`,
    ...extra,
  };
}

export function folder(n: number, name: string, extra: Partial<AssetFolder> = {}): AssetFolder {
  return {
    id: id22('fld', n),
    parent_id: null,
    name,
    path_ids: [],
    path_names: name,
    depth: 0,
    sort: n,
    color: null,
    description: null,
    default_visibility: null,
    is_system: false,
    system_key: null,
    asset_count: 2,
    total_bytes: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    version: 1,
    metadata: {},
    ...extra,
  };
}

export const page = <T>(items: T[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: items.length,
  total_count_is_estimate: false,
});

export const SETTINGS = {
  environment_id: 'env_prod',
  signing_mode: 'presets_unsigned',
  allowed_widths: [320, 640],
  max_output_dimension: 4096,
  default_quality: 80,
  auto_format: true,
  allowed_mime_types: { image: ['image/jpeg', 'image/png'], video: ['video/mp4'] },
  max_bytes: { image: 10 * 1024 * 1024, video: 100 * 1024 * 1024 },
  max_image_megapixels: 100,
  max_video_duration_s: 600,
  default_visibility: 'public',
  dedupe_mode: 'off',
  strip_metadata: true,
  strip_gps: true,
  retain_exif_fields: [],
  virus_scan: 'all',
  svg_policy: 'sanitize',
  video_ladder_profile: 'standard',
  video_formats: ['hls'],
  loop_clip_default: {},
  delete_policy: 'block',
  trash_retention_days: 30,
  version_retention_days: 30,
  private_url_ttl_s: 3600,
  license_warning_days: 30,
  license_expiry_action: 'warn',
  hotlink_allowed_referrers: null,
  ai_alt_text: 'off',
  storefront_uploads: {},
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 1,
};

export function session(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: id22('upl', n),
    flow: 'direct',
    status: 'created',
    asset_id: id22('ast', 900 + n),
    replace_asset_id: null,
    parent_session_id: null,
    intended_kind: null,
    filename: 'new.jpg',
    declared_mime_type: 'image/jpeg',
    declared_bytes: 5,
    declared_checksum_sha256: null,
    received_bytes: 0,
    progress_percent: 0,
    part_size_bytes: null,
    part_count: null,
    parts: [],
    target_folder_id: null,
    visibility: null,
    dedupe_result: null,
    source_url: null,
    zip_options: null,
    zip_stats: null,
    error_code: null,
    error_message: null,
    expires_at: '2026-01-02T00:00:00.000Z',
    completed_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    version: 1,
    metadata: {},
    ...extra,
  };
}

export const MEDIA_PERMISSIONS = ['assets:read', 'assets:write', 'assets:delete'];
