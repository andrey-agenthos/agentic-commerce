# F09 — Media & Digital Asset Management

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-06**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 1 (Store foundation) · **Dashboard:** Store · **Owner tables:** `asset`, `asset_translation`, `asset_folder`, `asset_rendition`, `asset_tag`, `asset_usage`, `upload_session`, `image_transform_preset` (+ NEW: `asset_version`, `media_settings`)
> Follows `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Section order per 01 §16.

---

## 1. Summary

### 1.1 Purpose

F09 is the single place where every binary file used by a store environment lives: product photos, lifestyle images, videos, 360° spins, 3D/AR models, PDFs (manuals, spec sheets, size charts), downloadable digital products, invoice/label PDFs, import/export files, email images, page images. It provides:

1. **Ingestion** — direct-to-storage signed uploads, resumable multipart uploads up to 5 GB, URL import, bulk ZIP import, API upload, app write-back.
2. **Processing pipeline** — checksum dedupe, MIME sniffing, virus scanning, metadata stripping, dimension/duration extraction, placeholders (blurhash/LQIP), dominant colors, video transcoding (HLS/DASH ladder + MP4 fallback), posters, sprites, captions, silent loop clips, 3D validation/USDZ conversion/poster render, 360° spin assembly, PDF previews and text extraction.
3. **Delivery** — CDN-backed on-the-fly image transformation URL API (resize, crop, focal point, format negotiation AVIF/WebP/JPEG, quality, DPR, background, blur, sharpen), named presets, signed URLs, responsive `srcset` helper, private assets with expiring signed URLs, cache invalidation on replace.
4. **Organization** — folders, tags, full-text search & filters, bulk actions, translatable alt/title/caption with AI suggestions, rights/licensing with expiry warnings.
5. **Integrity** — `asset_usage` reverse index so nothing referenced is deleted silently; safe delete (block or detach); file replacement keeping the same asset ID with versioning and cache busting.
6. **Metering** — storage bytes, transcoding minutes, transformation requests and CDN egress reported to F03.
7. **Extension points** — app-provided AI actions (background removal, upscaling, generation, alt text, captions/transcription).
8. **Asset picker** — the reusable UI component used by products, categories, collections, brands, pages, menus, emails, reviews and settings.

### 1.2 In scope

- All asset kinds: `image`, `video`, `external_video`, `audio`, `document`, `model_3d`, `spin_360`, `other`.
- Public assets (served from the CDN, cacheable) and private assets (never publicly cacheable; signed expiring URLs only).
- Media library UI, media settings UI, transformation preset UI, upload queue, asset picker component.
- Admin API, Storefront API (asset read + URL/srcset generation), MCP tools.

### 1.3 Out of scope (v1)

- Live streaming, DRM (Widevine/FairPlay), video monetisation/ads.
- Video editing (trimming beyond the loop-clip window), image editing beyond crop/focal point/rotate (heavier editing is delegated to apps).
- Built-in AI models: all AI processing is executed by installed apps (F04) through the extension points in §9.6. The platform ships a first-party "Media AI" app (F24 catalog) but F09 is provider-agnostic.
- Approval workflows / brand-portal sharing with external parties (90-gaps).
- Office document previews (DOCX/XLSX render) — only PDF previews in v1.
- Cross-environment shared libraries (each environment has its own library; F02 environment clone copies assets by reference-counted storage keys, see BR-F09-40).

---

## 2. Dependencies

### 2.1 Requires

| Module | What F09 needs |
|---|---|
| F02 | `environment` (tenancy, region), RBAC permission checks, `audit_log_entry`, `environment_domain` (custom media domain, type `media`) |
| F03 | Entitlements: `media.storage_gb`, `media.max_file_size_mb`, `media.max_video_duration_s`, `media.video_transcode_minutes`, `media.transform_requests`, `media.max_video_resolution`; usage reporting to `usage_record` |
| F04 | Event outbox (`domain_event`), webhooks, app framework (`app`, app permissions, sync extension points), API skeleton, MCP exposure, idempotency |
| F05 | `environment_locale` (alt/title translations, caption locales), `store_settings.timezone` (license expiry dates) |
| F25 | Dashboard shell, `saved_view` for library lists, `staff_notification` for expiry/quota alerts |

### 2.2 Consumed by (all reference `asset.id`; each consumer must maintain `asset_usage`, see §8.9)

| Module | Usage |
|---|---|
| F05 | `store_settings` logo, favicon, email header image |
| F06 | `attribute_value` file values (input type `file`) and swatch images |
| F07 | `product_media.asset_id`, `digital_content.asset_id`, `product.og_image_asset_id`, rich-text images in descriptions |
| F08 | `category` background, `collection` image, `brand` logo, SEO OG images |
| F14 | `review_media.asset_id` (customer uploads via Storefront upload) |
| F17 | `shipment_label` label file |
| F18 | `order_invoice` file |
| F19 | Email template images, push images |
| F20 | Reward images |
| F21 | Page rich-text images/videos, `menu_item` icon, `seo_settings` default OG image & organization logo |
| F23 | Import source files and export result files (private assets in system folders) |
| F24 | Connector feeds (image URLs for Google Merchant etc.) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Asset** | A logical media item with a stable ID (`ast_…`). Its file may be replaced over time (versions); its ID, metadata and usages stay. |
| **Kind** | `image`, `video`, `external_video` (YouTube/Vimeo/Wistia link; no file stored except the poster), `audio`, `document` (PDF and other office/text files), `model_3d` (GLB/glTF/USDZ), `spin_360` (ordered image sequence), `other` (anything else, typically digital-product payloads: ZIP, EPUB, MP3 bundles, fonts…). Kind is fixed at creation. |
| **Original** | The uploaded file of the current version, stored untouched except for metadata stripping (images) — `asset_version.storage_key`. |
| **Version** | One uploaded file of an asset (`asset_version`). Replacing a file creates a new version and increments `asset.delivery_rev`. |
| **Rendition** | A derived or attached file belonging to a version: pre-generated image sizes, HLS/DASH playlists, MP4 fallback, posters, sprites, captions, loop clips, USDZ/GLB conversions, PDF preview pages, spin frames (`asset_rendition`). |
| **On-the-fly transform** | An image variant produced at request time by the image service from the original + URL parameters; cached in the CDN and the transform cache; **not** persisted as an `asset_rendition` row. |
| **Preset** | Named transform parameter set (`image_transform_preset`, e.g. `thumb_300`, `pdp_zoom`) usable in URLs as `p_<slug>`. |
| **Delivery rev** | Integer on `asset` incremented whenever output pixels for the same URL params could change (file replaced, focal point/crop/rotation changed). Part of every delivery URL ⇒ cache busting without purges being on the critical path. |
| **Focal point** | Normalized (0..1, 0..1) point of interest used by `fit=cover` crops (`g_focal`/`g_auto`). |
| **Visibility** | `public` (CDN-cacheable, unsigned or signed transforms) or `private` (signed expiring URLs only, `Cache-Control: private, no-store`). |
| **Usage** | One reference from another entity/field to an asset (`asset_usage`). Usage count > 0 blocks hard delete. |
| **Upload session** | Server-side record of an ingestion attempt (`upload_session`): direct, multipart, URL import, ZIP import, app result. |
| **Media token** | Short opaque per-environment path segment (`media_settings.media_path_token`, 10 chars base62) used in delivery URLs instead of raw environment IDs. Rotatable. |
| **Signing secret** | Per-environment HMAC key (`media_settings.signing_secret_ref`, KMS) used to sign transform and private URLs. Supports a previous key during rotation. |
| **Ladder** | Ordered set of video renditions (resolution/bitrate pairs) used for adaptive streaming. |
| **LQIP** | Low-quality image placeholder: tiny (≤ 32 px wide) WebP data URI ≤ 1 200 bytes. |
| **Blurhash** | Compact string encoding of a blurred placeholder (4×3 components default). |
| **Trash** | Soft-deleted assets (`deleted_at` set); restorable for `media_settings.trash_retention_days` (default 30), then purged. |
| **Media action** | An app-declared operation on assets (e.g. "Remove background") surfaced in the dashboard and API (§9.6). |

---

## 4. User stories

### 4.1 Merchant admin
- **US-F09-01** As an admin I see storage used vs. plan quota, transcoding minutes used this month, and get alerted at 80 % and 100 %.
- **US-F09-02** As an admin I configure media settings: allowed file types, max sizes, signing mode, default visibility, dedupe policy, EXIF stripping, delete policy, trash retention, video ladder profile, AI features.
- **US-F09-03** As an admin I connect a custom media domain (`media.mybrand.com`) so image URLs use my brand.

### 4.2 Catalog manager
- **US-F09-10** I drag 200 product photos onto the library (or into a product's media section) and they upload in parallel with progress, resume after a network drop and are usable within seconds.
- **US-F09-11** I import images from a supplier URL list or a ZIP with folders; folder structure is preserved.
- **US-F09-12** I set a focal point so square thumbnails never crop off the model's face.
- **US-F09-13** I upload a 2 GB product video; it is transcoded into adaptive streaming with a poster, sprite scrubbing thumbnails, captions in EN/PL, and a 5 s silent loop for product cards.
- **US-F09-14** I upload a GLB model; the system validates it, generates a USDZ for iOS AR and a poster image.
- **US-F09-15** I upload 36 photos of a shoe as a 360° spin.
- **US-F09-16** I replace a product photo with a retouched version; every product, page and email using it updates and CDN caches are busted, without re-linking.
- **US-F09-17** I see where an image is used before deleting it; deletion is blocked unless I choose to detach it everywhere.
- **US-F09-18** I bulk-generate alt texts with AI, review them, and translate them into all store locales.
- **US-F09-19** I find all images missing alt text, all unused assets, all assets whose license expires within 30 days.
- **US-F09-20** I attach a size-chart PDF and a user-manual PDF to products as documents.

### 4.3 Marketer
- **US-F09-30** I pick images in the email editor and landing-page editor from the same library with the same picker.
- **US-F09-31** I record photographer credit and license expiry for campaign images and get warned before expiry; optionally delivery is blocked on expiry.

### 4.4 Support agent
- **US-F09-40** I open a customer's review photos (uploaded through the storefront) and can hide/quarantine an inappropriate one.

### 4.5 Developer
- **US-F09-50** I upload files from my PIM via API using signed URLs (no file bytes through the Admin API) or multipart for large files.
- **US-F09-51** I request `srcset` data for any image from the Storefront API and get correct width descriptors, AVIF/WebP negotiation, and blur placeholders.
- **US-F09-52** I define named presets (`card_480`, `pdp_zoom`) and use them in URLs without signing.
- **US-F09-53** I receive `asset.ready` webhooks to know when a video has finished transcoding.
- **US-F09-54** My app registers a "Remove background" media action; the dashboard shows it on images and the result is saved as a new version or a new asset.

### 4.6 Shopper (via storefront)
- **US-F09-60** Product images load fast in the best format my browser supports, sharp on retina, with a blurred placeholder.
- **US-F09-61** I can watch product videos with adaptive quality and captions in my language; I can view 3D models in AR on iOS (USDZ) and Android (GLB).
- **US-F09-62** After buying a digital product, my download link works for the configured period only.

### 4.7 AI agent via MCP
- **US-F09-70** An agent uploads images from URLs (`asset_import_from_url`), sets alt texts, assigns them to products (via F07 tools), and finds unused/missing-alt assets for clean-up, all within the calling user's permissions.

---

## 5. Data model

All tables are environment-scoped (**E**) and carry `environment_id uuid NOT NULL REFERENCES environment(id)` as the first column of every index (01 T-1). "＋ standard columns" = `id, environment_id, created_at, updated_at, created_by_type, created_by_id, updated_by_type, updated_by_id, version, metadata, private_metadata` (01 §4).

### 5.1 `asset` (prefix `ast`)

Logical media item. Soft-deleted (trash) — `deleted_at`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `kind` | enum(image\|video\|external_video\|audio\|document\|model_3d\|spin_360\|other) | N | | immutable after create | Asset kind |
| `status` | enum(pending_upload\|processing\|ready\|failed\|quarantined) | N | `pending_upload` | see §7.1 | Lifecycle state |
| `visibility` | enum(public\|private) | N | from `media_settings.default_visibility` | | Delivery mode |
| `name` | text | N | | 1–255 chars | Display name (defaults to original filename without extension) |
| `seo_filename` | text | N | | `[a-z0-9]+(-[a-z0-9]+)*`, ≤ 120 | Filename slug used in delivery URLs (`/…/{seo_filename}.{ext}`); auto from `name` |
| `original_filename` | text | Y | | ≤ 255 | Filename of current version as uploaded |
| `extension` | text | Y | | ≤ 10, lowercase | Of current original |
| `mime_type` | text | Y | | sniffed, not declared | Of current original |
| `bytes` | bigint | Y | | ≥ 0 | Current original size |
| `checksum_sha256` | char(64) | Y | | hex | Current original checksum (dedupe) |
| `current_version_id` | uuid | Y | | FK → `asset_version.id` | Current file version (NULL for `external_video` and before first upload completes) |
| `version_number` | integer | N | 0 | ≥ 0 | Current file version number (0 = no file yet) |
| `delivery_rev` | integer | N | 1 | ≥ 1 | Cache-busting revision in delivery URLs (BR-F09-30) |
| `width` | integer | Y | | 1–65 535 | Pixels (image, video, spin frame, poster for 3D/external) after auto-orientation |
| `height` | integer | Y | | 1–65 535 | Pixels |
| `orientation` | enum(landscape\|portrait\|square) | Y | | generated from width/height (±2 % = square) | Filter helper |
| `has_alpha` | boolean | Y | | | Image has transparency |
| `is_animated` | boolean | Y | | | Animated GIF/WebP/AVIF |
| `frame_count` | integer | Y | | | Animated frames / spin frames |
| `duration_ms` | integer | Y | | ≥ 0 | Video/audio/external_video duration |
| `frame_rate` | numeric(6,3) | Y | | | Video fps |
| `has_audio_track` | boolean | Y | | | Video contains audio |
| `page_count` | integer | Y | | | Document pages (PDF) |
| `dominant_colors` | jsonb | Y | | ≤ 5 items | `[{"hex":"#1f2a44","ratio":0.42},…]` sorted by ratio desc |
| `blurhash` | text | Y | | ≤ 64 chars | Placeholder (images, posters) |
| `lqip_data_uri` | text | Y | | ≤ 1 600 chars | `data:image/webp;base64,…` |
| `focal_point_x` | numeric(5,4) | Y | | 0–1 | Default NULL ⇒ center (0.5) |
| `focal_point_y` | numeric(5,4) | Y | | 0–1 | |
| `default_crop` | jsonb | Y | | see §8.4 | Optional stored crop rectangle `{x,y,w,h}` normalized, applied before transforms when `crop_mode=stored` |
| `rotation` | smallint | N | 0 | in (0,90,180,270) | Manual rotation applied after EXIF auto-orient |
| `alt` [T] | text | Y | | ≤ 512 | Alt text (accessibility, SEO) |
| `title` [T] | text | Y | | ≤ 255 | Title attribute / media caption heading |
| `caption` [T] | text | Y | | ≤ 1 000 | Visible caption (pages, galleries) |
| `description` [T] | text | Y | | ≤ 5 000 | Internal/long description |
| `alt_source` | enum(human\|ai\|import) | Y | | | Provenance of default-locale alt |
| `ai_alt_suggestion` | text | Y | | ≤ 512 | Last AI suggestion not yet accepted |
| `ai_labels` | jsonb | N | `'[]'` | ≤ 50 items | App-provided labels `[{"label":"dress","confidence":0.93}]` (searchable, not tags) |
| `source` | enum(upload\|url_import\|zip_import\|api\|app\|migration\|system\|storefront) | N | | | How it entered the library |
| `source_url` | text | Y | | ≤ 2 048 | URL import origin / external video URL |
| `source_app_id` | uuid | Y | | FK → `app.id` ON DELETE SET NULL | App that created it |
| `folder_id` | uuid | Y | | FK → `asset_folder.id` ON DELETE SET NULL (never happens: folders with assets cannot be deleted, BR-F09-22) | NULL = library root |
| `external_provider` | enum(youtube\|vimeo\|wistia) | Y | | required iff kind=external_video | |
| `external_id` | text | Y | | ≤ 64 | Provider video ID |
| `external_embed_url` | text | Y | | | Normalized privacy-enhanced embed URL |
| `external_status` | enum(available\|unavailable\|unknown) | Y | | | Weekly availability check result |
| `oembed` | jsonb | Y | | | Cached oEmbed response subset (title, author_name, thumbnail_url, width, height, duration) |
| `media_details` | jsonb | N | `'{}'` | schema per kind §5.1.1 | Kind-specific metadata |
| `exif` | jsonb | Y | | | Sanitized retained EXIF subset (camera make/model, lens, ISO, exposure, taken_at) — GPS never retained unless `media_settings.strip_gps=false` |
| `metadata_stripped` | boolean | N | false | | EXIF/XMP/IPTC/GPS removed from served original |
| `scan_status` | enum(pending\|clean\|infected\|error\|skipped) | N | `pending` | | Virus scan result of current version |
| `scan_signature` | text | Y | | | Malware signature name when infected |
| `processing` | jsonb | N | `'{}'` | §8.2 | Pipeline step states `{ "steps": [{"key":"scan","status":"done","at":"…"}], "attempt": 1 }` |
| `failure_code` | text | Y | | UPPER_SNAKE | Last processing failure code (§13) |
| `failure_message` | text | Y | | ≤ 1 000 | Human-readable |
| `credit` | text | Y | | ≤ 255 | Photographer / creator credit line |
| `copyright_holder` | text | Y | | ≤ 255 | |
| `license_type` | enum(owned\|royalty_free\|rights_managed\|creative_commons\|editorial_only\|supplier_provided\|unknown) | N | `unknown` | | |
| `license_url` | text | Y | | URL ≤ 2 048 | |
| `license_expires_on` | date | Y | | | License end date (store timezone) |
| `license_status` | enum(none\|valid\|expiring\|expired) | N | `none` | maintained by daily job | `expiring` = within `media_settings.license_warning_days` |
| `rights_notes` | text | Y | | ≤ 2 000 | Usage restrictions (territories, channels) |
| `usage_count` | integer | N | 0 | ≥ 0, cached count of `asset_usage` rows | |
| `last_used_at` | timestamptz | Y | | | Last time a usage was added |
| `search_text` | tsvector | N | generated | | Weighted: name(A), alt/title(A), tags(B), caption/description/ai_labels(C), extracted document text(D, first 100 KB) |
| `uploaded_at` | timestamptz | Y | | | Current version upload completion |
| `ready_at` | timestamptz | Y | | | Last transition to `ready` |
| `external_reference` | text | Y | | unique per env when not null | DAM/PIM ID |
| `deleted_at` | timestamptz | Y | | | Trash timestamp |
| `deleted_by` | actor_ref | Y | | | |
| `purge_after` | timestamptz | Y | | `deleted_at + trash_retention_days` | |

**Indexes**

| Name | Columns | Notes |
|---|---|---|
| `asset_env_folder_idx` | `(environment_id, folder_id, created_at DESC)` `WHERE deleted_at IS NULL` | Folder browsing |
| `asset_env_kind_idx` | `(environment_id, kind, status)` `WHERE deleted_at IS NULL` | |
| `asset_env_checksum_idx` | `(environment_id, checksum_sha256)` `WHERE deleted_at IS NULL` | Dedupe |
| `asset_env_extref_uq` | UNIQUE `(environment_id, external_reference)` `WHERE external_reference IS NOT NULL AND deleted_at IS NULL` | |
| `asset_env_search_gin` | GIN `(search_text)` | Full-text |
| `asset_env_name_trgm` | GIN `(environment_id, name gin_trgm_ops)` | Prefix/fuzzy name search |
| `asset_env_unused_idx` | `(environment_id, usage_count, created_at)` `WHERE deleted_at IS NULL` | "Unused" filter |
| `asset_env_license_idx` | `(environment_id, license_expires_on)` `WHERE license_expires_on IS NOT NULL` | Expiry job |
| `asset_env_missing_alt_idx` | `(environment_id, kind)` `WHERE alt IS NULL AND kind IN ('image','spin_360') AND deleted_at IS NULL` | Missing alt filter |
| `asset_purge_idx` | `(purge_after)` `WHERE deleted_at IS NOT NULL` | Purge job (platform job, cross-env scan by time only) |
| `asset_env_external_uq` | UNIQUE `(environment_id, external_provider, external_id)` `WHERE kind='external_video' AND deleted_at IS NULL` | One asset per external video (dedupe) |

#### 5.1.1 `asset.media_details` JSON schema per kind

```jsonc
// image
{ "color_space": "srgb", "icc_profile": "Display P3", "bit_depth": 8, "source_format": "heic", "dpi": 300, "is_svg": false, "svg_sanitized": null }
// video
{ "container": "mov", "video_codec": "h264", "audio_codec": "aac", "source_bitrate_kbps": 18000, "rotation": 0,
  "hdr": false, "ladder_profile": "standard", "poster": { "mode": "auto|time|custom", "time_ms": 4200, "custom_asset_id": null },
  "loop_clip": { "enabled": true, "start_ms": 1000, "duration_ms": 5000 }, "sprite": { "interval_s": 2, "tile_w": 160, "tile_h": 90, "columns": 10 } }
// audio
{ "container": "mp3", "codec": "mp3", "bitrate_kbps": 320, "sample_rate_hz": 44100, "channels": 2 }
// document
{ "pdf_version": "1.7", "has_javascript": false, "is_encrypted": false, "text_extracted_bytes": 48211, "title_meta": "User manual" }
// model_3d
{ "source_format": "glb", "triangles": 182340, "vertices": 95021, "materials": 6, "textures": 9, "max_texture_px": 2048,
  "has_animations": false, "bounding_box_m": { "x": 0.42, "y": 0.31, "z": 0.18 }, "validator": { "errors": 0, "warnings": 3, "report_rendition_id": "…" },
  "ar": { "placement": "floor", "allows_scaling": true, "ios_usdz_rendition_id": "…", "android_glb_rendition_id": "…" },
  "camera": { "orbit": "30deg 75deg 105%", "target": "auto" }, "environment_image": "neutral" }
// spin_360
{ "rows": 1, "frames_per_row": 36, "frame_width": 2000, "frame_height": 2000, "autoplay": false, "autoplay_speed_ms": 80,
  "direction": "clockwise", "loop": true, "initial_frame": 0, "zoom_enabled": true }
// external_video
{ "aspect_ratio": "16:9", "start_s": 0, "autoplay_muted": false, "controls": true }
// other
{ "archive_entries": 14, "is_archive": true }
```

### 5.2 `asset_translation`

Per 01 §12. PK `(asset_id, locale)`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `asset_id` | uuid | N | | FK → `asset.id` ON DELETE CASCADE | |
| `locale` | text | N | | must exist in `environment_locale`, ≠ default locale | |
| `alt` | text | Y | | ≤ 512 | |
| `title` | text | Y | | ≤ 255 | |
| `caption` | text | Y | | ≤ 1 000 | |
| `description` | text | Y | | ≤ 5 000 | |
| `translated_by` | enum(human\|machine) | N | `human` | | |
| `status` | enum(draft\|published) | N | `published` | | Draft translations are not served |
| `source_hash` | char(64) | N | | sha256 of default-locale `alt\|title\|caption\|description` | Outdated detection |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |

Indexes: PK `(environment_id, asset_id, locale)`; `(environment_id, locale, status)`.

### 5.3 `asset_folder` (prefix `fld`)

Folder tree, max depth 8.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `parent_id` | uuid | Y | | FK → `asset_folder.id` ON DELETE RESTRICT | NULL = root level |
| `name` | text | N | | 1–100 chars, no `/` `\` | |
| `path_ids` | uuid[] | N | `'{}'` | ancestors root→parent | Materialized path |
| `path_names` | text | N | | e.g. `Products/Suits/SS27` | Display & search (`/` separated) |
| `depth` | smallint | N | 0 | 0–7 | |
| `sort` | integer | N | 0 | | Manual order among siblings (UI sorts by name by default) |
| `color` | text | Y | | `#RRGGBB` | UI label |
| `description` | text | Y | | ≤ 500 | |
| `default_visibility` | enum(public\|private) | Y | | | Overrides env default for uploads into this folder (inherited by subfolders unless set) |
| `is_system` | boolean | N | false | | System folders: `System/Imports`, `System/Exports`, `System/Invoices`, `System/Labels`, `System/Reviews`, `System/App uploads` — cannot be renamed/deleted/moved; private by default |
| `system_key` | text | Y | | unique per env | `imports`, `exports`, `invoices`, `labels`, `reviews`, `app_uploads`, `digital_products` |
| `asset_count` | integer | N | 0 | cached, direct children only | |
| `total_bytes` | bigint | N | 0 | cached, including subfolders (current versions + renditions) | |

Indexes: UNIQUE `(environment_id, coalesce(parent_id,'00000000-…'), lower(name))`; `(environment_id, parent_id, sort)`; GIN `(environment_id, path_ids)`; UNIQUE `(environment_id, system_key) WHERE system_key IS NOT NULL`.

### 5.4 `asset_version` — **NEW — not in registry** (proposed prefix `asv`)

One uploaded file of an asset. Needed for "replace file keeping the same asset id" with revert and for renditions to be tied to the exact source file.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `asset_id` | uuid | N | | FK → `asset.id` ON DELETE CASCADE | |
| `version_number` | integer | N | | ≥ 1, unique per asset | |
| `storage_key` | text | N | | unique | Object key of the (stripped) original: `env/{env_id}/a/{asset_id}/v{n}/original.{ext}` |
| `storage_class` | enum(standard\|infrequent\|archive) | N | `standard` | | Old versions move to `infrequent` after 30 days |
| `original_filename` | text | N | | ≤ 255 | |
| `mime_type` | text | N | | | Sniffed |
| `declared_mime_type` | text | Y | | | From client |
| `bytes` | bigint | N | | | Stored bytes (after stripping) |
| `uploaded_bytes` | bigint | N | | | Bytes as received |
| `checksum_sha256` | char(64) | N | | | Of stored file |
| `uploaded_checksum_sha256` | char(64) | N | | | Of received file (dedupe uses this, so re-uploading the same camera file dedupes) |
| `width` | integer | Y | | | |
| `height` | integer | Y | | | |
| `duration_ms` | integer | Y | | | |
| `page_count` | integer | Y | | | |
| `scan_status` | enum(pending\|clean\|infected\|error\|skipped) | N | `pending` | | |
| `upload_session_id` | uuid | Y | | FK → `upload_session.id` ON DELETE SET NULL | |
| `change_note` | text | Y | | ≤ 500 | "Retouched skin", "Background removed by app X" |
| `is_current` | boolean | N | false | exactly one current per asset (partial unique) | |
| `replaced_at` | timestamptz | Y | | | When superseded |
| `purge_after` | timestamptz | Y | | `replaced_at + version_retention_days` | Old version + its renditions purged after |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

Indexes: UNIQUE `(environment_id, asset_id, version_number)`; UNIQUE `(asset_id) WHERE is_current`; `(environment_id, uploaded_checksum_sha256)`; `(purge_after) WHERE purge_after IS NOT NULL`.

### 5.5 `asset_rendition`

Persisted derived/attached files of a version. On-the-fly image transforms are **not** stored here (they live only in CDN/transform cache).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `asset_id` | uuid | N | | FK → `asset.id` ON DELETE CASCADE | |
| `asset_version_id` | uuid | Y | | FK → `asset_version.id` ON DELETE CASCADE | NULL only for `external_video` posters and version-independent caption tracks (see `role=caption`) |
| `role` | enum(image_preset\|placeholder\|hls_master\|hls_media_playlist\|dash_manifest\|video_ladder_rung\|mp4_fallback\|poster\|thumbnail_sprite\|sprite_vtt\|loop_clip\|caption\|audio_transcode\|waveform\|document_preview\|document_text\|model_glb\|model_glb_optimized\|model_usdz\|model_poster\|model_validation_report\|spin_frame\|external_poster\|app_output) | N | | | What the file is |
| `preset_id` | uuid | Y | | FK → `image_transform_preset.id` ON DELETE CASCADE | For `image_preset` |
| `params_hash` | char(16) | Y | | | Canonical transform hash (pre-generated presets) |
| `format` | text | Y | | e.g. `avif`, `webp`, `jpeg`, `m3u8`, `mpd`, `mp4`, `vtt`, `usdz`, `glb`, `png`, `json`, `txt` | |
| `mime_type` | text | N | | | |
| `storage_key` | text | Y | | | NULL for logical rows (e.g. HLS master generated from rungs is still stored; logical only when `status=pending`) |
| `bytes` | bigint | Y | | | |
| `width` | integer | Y | | | |
| `height` | integer | Y | | | |
| `duration_ms` | integer | Y | | | |
| `bitrate_kbps` | integer | Y | | | Video/audio rungs |
| `codec` | text | Y | | e.g. `avc1.640028`, `mp4a.40.2` | |
| `label` | text | Y | | ≤ 64 | `1080p`, `English (CC)`, `Frame 12` |
| `sequence_index` | integer | Y | | ≥ 0 | Ladder order (low→high), spin frame index (row-major), PDF page number |
| `locale` | text | Y | | BCP-47 | Captions |
| `caption_kind` | enum(subtitles\|captions\|descriptions\|chapters) | Y | | required iff role=caption | |
| `is_default` | boolean | N | false | | Default caption track per asset (one) |
| `source` | enum(derived\|uploaded\|app) | N | `derived` | | `uploaded` for captions/custom posters, `app` for app outputs |
| `source_app_id` | uuid | Y | | FK → `app.id` ON DELETE SET NULL | |
| `status` | enum(pending\|processing\|ready\|failed) | N | `pending` | | |
| `error_code` | text | Y | | | |
| `attempts` | smallint | N | 0 | ≤ 5 | |
| `created_at` | timestamptz | N | now() | | |
| `updated_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

Indexes: `(environment_id, asset_id, role, sequence_index)`; UNIQUE `(asset_version_id, role, preset_id, format) WHERE role='image_preset'`; UNIQUE `(asset_id, role, locale, caption_kind) WHERE role='caption'`; UNIQUE `(asset_id) WHERE role='caption' AND is_default`; `(environment_id, status) WHERE status IN ('pending','processing','failed')`.

### 5.6 `asset_tag`

Media-library tags. **Free-text vocabulary independent from F08 `tag`** (F09 is Layer 1 and must not depend on F08).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `asset_id` | uuid | N | | FK → `asset.id` ON DELETE CASCADE | |
| `tag` | text | N | | 1–64 chars, normalized: trimmed, lowercased, internal whitespace collapsed; `[\p{L}\p{N} _\-.:/]+` | |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(environment_id, asset_id, tag)`. Index `(environment_id, tag)` (tag facet & autocomplete). Max 50 tags per asset.

### 5.7 `asset_usage`

Reverse index of references. Maintained synchronously by consuming modules (§8.9).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | FK → `environment.id` | |
| `asset_id` | uuid | N | | FK → `asset.id` ON DELETE RESTRICT | Hard delete blocked while rows exist |
| `entity_type` | text | N | | in usage-entity registry (§8.9.1) | e.g. `product`, `product_variant`, `category`, `page`, `message_template` |
| `entity_id` | uuid | N | | | Referencing entity (raw UUID) |
| `field` | text | N | | ≤ 128 | Field path: `media`, `seo.og_image`, `description`, `attribute:size-chart`, `background`, `logo`, `content.blocks` |
| `locale` | text | Y | | | When the reference is in a translation |
| `sub_ref` | text | Y | | ≤ 64 | Optional row id inside the entity (e.g. `pmd_…` product_media id, rich-text block id) |
| `is_storefront_visible` | boolean | N | true | | False for admin-only contexts (import files, invoices) — private assets may only be referenced where false or through signed-link mechanisms (BR-F09-12) |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | Y | | | |

PK `(environment_id, asset_id, entity_type, entity_id, field, coalesce(locale,''), coalesce(sub_ref,''))` (implemented as unique index over expressions + surrogate `id uuid`). Indexes: `(environment_id, entity_type, entity_id)` (sync & cleanup by entity); `(environment_id, asset_id)`.

### 5.8 `upload_session` (prefix `upl`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `flow` | enum(direct\|multipart\|url_import\|zip_import\|api_inline\|app_result\|storefront) | N | | | |
| `status` | enum(created\|uploading\|uploaded\|verifying\|completed\|failed\|expired\|canceled\|awaiting_app) | N | `created` | §7.2 | |
| `asset_id` | uuid | Y | | FK → `asset.id` ON DELETE SET NULL | Asset created (or being replaced) |
| `replace_asset_id` | uuid | Y | | FK → `asset.id` | Set when the session replaces an asset's file (new version) |
| `parent_session_id` | uuid | Y | | FK → `upload_session.id` ON DELETE CASCADE | ZIP child entries |
| `intended_kind` | enum(…asset kinds…) | Y | | | Client hint; final kind from sniffing (§8.1) |
| `filename` | text | Y | | ≤ 255 | |
| `declared_mime_type` | text | Y | | | |
| `declared_bytes` | bigint | Y | | > 0, ≤ max per kind | Required for direct/multipart |
| `declared_checksum_sha256` | char(64) | Y | | | Optional; enables pre-upload dedupe and integrity check |
| `received_bytes` | bigint | N | 0 | | |
| `part_size_bytes` | integer | Y | | 5 MiB–100 MiB | Multipart |
| `part_count` | integer | Y | | 1–10 000 | |
| `parts` | jsonb | N | `'[]'` | | `[{"n":1,"etag":"…","bytes":16777216,"uploaded_at":"…"}]` |
| `storage_upload_id` | text | Y | | | Object-store multipart upload id |
| `staging_key` | text | Y | | | `env/{env}/staging/{upl_id}/{filename}` |
| `source_url` | text | Y | | http(s), ≤ 2 048 | URL import |
| `source_headers` | jsonb | Y | | allow-list: `Authorization` (stored as secret_ref), `Accept` | URL import auth for supplier feeds |
| `target_folder_id` | uuid | Y | | FK → `asset_folder.id` | |
| `visibility` | enum(public\|private) | Y | | | Override |
| `asset_defaults` | jsonb | N | `'{}'` | | `{ "name":…, "alt":…, "title":…, "tags":[…], "external_reference":…, "metadata":{…}, "focal_point":{…}, "license":{…} }` |
| `zip_options` | jsonb | Y | | | `{ "preserve_folders": true, "spin_360": false, "skip_hidden": true, "name_from": "filename" }` |
| `zip_stats` | jsonb | Y | | | `{ "entries_total": 812, "entries_done": 640, "entries_failed": 3, "entries_skipped": 12 }` |
| `app_action` | jsonb | Y | | | For `app_result`: `{ "app_id":…, "action_key":"remove_background", "source_asset_id":…, "output":"new_version\|new_asset\|rendition" }` |
| `dedupe_result` | jsonb | Y | | | `{ "duplicate_of":"ast_…", "action":"reused\|warned" }` |
| `client` | jsonb | Y | | | `{ "ip":"…", "user_agent":"…", "origin":"dashboard\|api\|mcp\|storefront" }` |
| `error_code` | text | Y | | | |
| `error_message` | text | Y | | | |
| `expires_at` | timestamptz | N | now() + 24 h | | Sessions expire (multipart 7 days) |
| `completed_at` | timestamptz | Y | | | |

Indexes: `(environment_id, status, expires_at)`; `(environment_id, parent_session_id)`; `(environment_id, created_by_id, created_at DESC)` (upload queue UI); `(environment_id, declared_checksum_sha256)`.

### 5.9 `image_transform_preset` (prefix `itp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–100 | "Product card 480" |
| `slug` | text | N | | `[a-z0-9][a-z0-9_]{1,47}`, unique per env | Used in URLs as `p_<slug>` |
| `description` | text | Y | | ≤ 500 | |
| `params` | jsonb | N | | transform schema §8.3 (no `p` key) | `{"w":480,"h":480,"fit":"cover","g":"focal","f":"auto","q":"auto"}` |
| `allow_overrides` | text[] | N | `'{dpr,f}'` | subset of param keys | URL params allowed on top of preset without signature |
| `srcset_widths` | integer[] | Y | | each 16–8 192, ascending, ≤ 12 values | Widths emitted by `srcset` helper when this preset is used |
| `pregenerate` | boolean | N | false | max 10 pregenerated presets per env | Eagerly create `asset_rendition(role=image_preset)` at upload (AVIF+WebP+JPEG) for kinds in `applies_to` |
| `applies_to` | text[] | N | `'{image}'` | subset of image, video (poster), spin_360 (frames), model_3d (poster), document (preview), external_video (poster) | |
| `is_system` | boolean | N | false | | Seeded presets (§8.3.4) — params editable, slug not, cannot delete |
| `sort` | integer | N | 0 | | |

Indexes: UNIQUE `(environment_id, slug)`.

### 5.10 `media_settings` — **NEW — not in registry** (1:1 environment, no prefix)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK, FK → `environment.id` | |
| `media_path_token` | char(10) | N | random base62 | unique globally | Path segment in delivery URLs |
| `custom_domain_id` | uuid | Y | | FK → `environment_domain.id` (type `media`) | Custom delivery host |
| `signing_mode` | enum(off\|presets_unsigned\|required) | N | `presets_unsigned` | | §8.5 |
| `signing_secret_ref` | secret_ref | N | | | Current HMAC key |
| `previous_signing_secret_ref` | secret_ref | Y | | | Accepted until `previous_secret_expires_at` |
| `previous_secret_expires_at` | timestamptz | Y | | | |
| `allowed_widths` | integer[] | N | `{16,32,48,64,96,128,160,240,320,400,480,560,640,768,960,1024,1280,1440,1600,1920,2048,2560,3200,3840}` | | Unsigned width snapping list (§8.5) |
| `max_output_dimension` | integer | N | 4096 | 256–8192 | |
| `default_quality` | smallint | N | 80 | 30–100 | `q_auto` base |
| `auto_format` | boolean | N | true | | Default `f_auto` when `f` not given |
| `allowed_mime_types` | jsonb | N | default matrix §8.1.2 | | Per kind allow-list |
| `max_bytes` | jsonb | N | `{"image":52428800,"video":5368709120,"audio":524288000,"document":209715200,"model_3d":209715200,"other":2147483648}` | each ≤ plan max | |
| `max_image_megapixels` | integer | N | 100 | 1–250 | |
| `max_video_duration_s` | integer | N | 1800 | ≤ plan | |
| `default_visibility` | enum(public\|private) | N | `public` | | |
| `dedupe_mode` | enum(off\|warn\|reuse) | N | `warn` | | §8.1.4 |
| `strip_metadata` | boolean | N | true | | Strip EXIF/XMP/IPTC from served originals |
| `strip_gps` | boolean | N | true | cannot be false when `strip_metadata` false? (independent) | Always removes GPS even if other metadata kept |
| `retain_exif_fields` | text[] | N | `{Make,Model,LensModel,ISO,ExposureTime,FNumber,DateTimeOriginal}` | | Copied to `asset.exif` before stripping |
| `virus_scan` | enum(all\|non_images\|off) | N | `all` | `off` only for non-production environments | |
| `svg_policy` | enum(sanitize\|rasterize_only\|reject) | N | `sanitize` | | §8.2.1 |
| `video_ladder_profile` | enum(economy\|standard\|premium) | N | `standard` | premium requires plan | §8.6.2 |
| `video_formats` | text[] | N | `{hls,dash,mp4}` | subset | |
| `loop_clip_default` | jsonb | N | `{"enabled":true,"start_ms":0,"duration_ms":5000,"height":720}` | duration 1 000–10 000 | |
| `delete_policy` | enum(block\|detach) | N | `block` | | Default `on_usage` for delete |
| `trash_retention_days` | smallint | N | 30 | 1–90 | |
| `version_retention_days` | smallint | N | 30 | 0–365 (0 = purge old versions immediately) | |
| `private_url_ttl_s` | integer | N | 900 | 60–604 800 | Default signed URL TTL |
| `license_warning_days` | smallint | N | 30 | 1–180 | |
| `license_expiry_action` | enum(warn\|block_delivery) | N | `warn` | | |
| `hotlink_allowed_referrers` | text[] | Y | | host patterns, ≤ 50 | NULL = allow all |
| `ai_alt_text` | enum(off\|suggest\|auto_fill) | N | `suggest` | requires an app providing `asset.suggest_alt_text` | |
| `ai_alt_app_id` | uuid | Y | | FK → `app.id` | Which app answers alt suggestions |
| `storefront_uploads` | jsonb | N | `{"enabled":false,"max_bytes":10485760,"kinds":["image"],"per_customer_per_day":20}` | | Review photos etc. |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |
| `version` | integer | N | 1 | | |

### 5.11 ER diagram

```mermaid
erDiagram
  environment ||--|| media_settings : configures
  asset_folder ||--o{ asset_folder : "parent of"
  asset_folder ||--o{ asset : contains
  asset ||--o{ asset_version : "has versions"
  asset ||--o| asset_version : "current_version_id"
  asset_version ||--o{ asset_rendition : "derives"
  asset ||--o{ asset_rendition : "owns"
  image_transform_preset ||--o{ asset_rendition : "pregenerated as"
  asset ||--o{ asset_translation : "translated"
  asset ||--o{ asset_tag : "tagged"
  asset ||--o{ asset_usage : "referenced by"
  upload_session ||--o| asset : "creates / replaces"
  upload_session ||--o{ upload_session : "zip children"
  upload_session ||--o| asset_version : "produces"
  app ||--o{ asset : "source_app_id"
  asset_usage }o--|| product_media : "entity_type=product (F07)"
  asset_usage }o--|| page : "entity_type=page (F21)"
```


---

## 6. Business rules & invariants

### 6.1 Assets & kinds
- **BR-F09-01** `asset.kind` is immutable. Replacing a file must produce the same kind (image→image, video→video…). A `document` may be replaced by any allowed document MIME; an `other` by any allowed `other` MIME.
- **BR-F09-02** An asset is **deliverable** iff `status = ready`, `deleted_at IS NULL`, `scan_status ∈ (clean, skipped)`, and not (`license_status = expired` AND `media_settings.license_expiry_action = block_delivery`). Non-deliverable assets return `404` (deleted/never ready), `451` (license blocked) or `410` (purged) from the delivery edge.
- **BR-F09-03** An asset in `processing` with a previous `ready` version (file replacement in progress) keeps serving the previous version until the new version is `ready`; then `current_version_id` and `delivery_rev` switch atomically.
- **BR-F09-04** `name` is free text; `seo_filename` is auto-derived from `name` (slugify, transliterate, ≤ 120) unless explicitly set; changing it does NOT bump `delivery_rev` (filename is cosmetic; the edge ignores it for cache keys and serves any filename with 200, emitting `Link: <canonical>; rel="canonical"`).
- **BR-F09-05** `external_video` assets have no `asset_version`; their poster is fetched from the provider into an `asset_rendition(role=external_poster)` and is transformable like an image.
- **BR-F09-06** A `spin_360` asset requires 8–360 frames per row and 1–6 rows; all frames are normalized to identical dimensions (smallest common size, preserving aspect of the first frame; frames whose aspect deviates > 2 % fail with `SPIN_FRAME_ASPECT_MISMATCH`).
- **BR-F09-07** Maximum 50 tags per asset; maximum 500 000 assets per environment (plan-overridable, F03 `media.max_assets`).

### 6.2 Visibility
- **BR-F09-10** Public assets are served via public delivery URLs (§8.5). Private assets are only ever served via signed URLs with `exp` ≤ 7 days; their responses carry `Cache-Control: private, no-store` and are never cached at shared CDN tiers.
- **BR-F09-11** Changing visibility public→private purges the CDN (surrogate key `ast_<id>`) and bumps `delivery_rev`; previously issued public URLs return `404`. private→public requires `assets:write` and is rejected with `ASSET_IN_PRIVATE_CONTEXT` if any usage has `entity_type` in the private-only list (`digital_content`, `order_invoice`, `shipment_label`, `import_job`, `export_job`).
- **BR-F09-12** A private asset may be referenced from a storefront-visible usage (`is_storefront_visible = true`) only by entity types that issue signed links themselves (`digital_content` via `digital_download_link`). Other storefront usages (e.g. `product_media`) of a private asset are rejected by `asset_usage.sync` with `ASSET_PRIVATE` — the consuming module surfaces this as a validation error.
- **BR-F09-13** System folders (`imports`, `exports`, `invoices`, `labels`, `digital_products`) default to private; uploads into them inherit private unless explicitly overridden by a user with `assets:write` (exports/imports/invoices/labels cannot be made public at all).

### 6.3 Folders & tags
- **BR-F09-20** Folder depth ≤ 8 (0..7); a folder cannot be moved into its own subtree (`FOLDER_CYCLE`).
- **BR-F09-21** Folder names unique among siblings (case-insensitive).
- **BR-F09-22** Deleting a non-empty folder requires `mode`: `move_contents_to_parent` (default) or `trash_contents` (assets trashed under the normal delete policy; blocked if any asset has usages and policy = block). System folders cannot be deleted, renamed or moved.
- **BR-F09-23** Tags are normalized (trim, lowercase, collapse whitespace). Renaming a tag environment-wide is a bulk operation (`asset_tag.rename`) that merges into an existing tag if present.

### 6.4 Upload & ingestion
- **BR-F09-30** `delivery_rev` increments on: file replacement becoming current, revert to previous version, focal point change, `default_crop` change, `rotation` change, visibility change, license-block lift/apply. Every increment enqueues a CDN purge of surrogate key `ast_<id>` (best-effort; correctness relies on the rev in URLs).
- **BR-F09-31** Declared size is checked at session creation against: per-kind `media_settings.max_bytes`, plan `media.max_file_size_mb`, remaining storage quota (`PLAN_LIMIT_EXCEEDED` if `used + declared > quota` and plan has hard cap; soft-cap plans allow 10 % overage with warning). Actual received size is rechecked at completion; mismatch > 0 bytes vs declared ⇒ `UPLOAD_SIZE_MISMATCH`.
- **BR-F09-32** The MIME type stored is the **sniffed** type (magic bytes), never the declared one. If the sniffed type is not allowed for the resolved kind ⇒ `UNSUPPORTED_MEDIA_TYPE`. If the declared extension contradicts the sniffed type (e.g. `.jpg` that is a PNG) the extension is corrected silently; if sniffed type is executable/script (`application/x-msdownload`, `application/x-sh`, ELF, Mach-O, `.js`, `.html`) the upload is rejected with `FORBIDDEN_FILE_TYPE` regardless of kind (`other` included) unless inside a ZIP delivered as `other` (ZIP content is not inspected beyond scanning).
- **BR-F09-33** Direct and multipart upload URLs are pre-signed with TTL 1 h (direct) / 24 h per part URL batch; they allow `PUT` of exactly the declared size (content-length condition) to the staging key only.
- **BR-F09-34** Upload sessions not completed by `expires_at` become `expired`; staging objects and incomplete multipart uploads are aborted by the cleanup job within 1 h.
- **BR-F09-35** URL import: only `http`/`https`, ports 80/443/8080/8443, DNS resolved and connection made only to public IP ranges (SSRF protection: block RFC1918, loopback, link-local, metadata IPs, IPv6 ULA); max 5 redirects; timeout 30 s connect / 10 min total; max size per kind; `Content-Type` ignored (sniffed). Respect `Retry-After` on 429 (max 3 retries).
- **BR-F09-36** ZIP import: max 10 GB archive, max 10 000 entries, max nesting depth 1 (ZIPs inside ZIPs are imported as `other` assets, not expanded), zip-bomb guard (total uncompressed ≤ 20× compressed and ≤ 50 GB; per-entry ratio ≤ 200×); path traversal entries (`..`, absolute paths) are skipped with `ZIP_ENTRY_UNSAFE`; hidden/system files (`__MACOSX/`, `.DS_Store`, `Thumbs.db`, dotfiles) skipped when `skip_hidden`.
- **BR-F09-37** Storefront uploads (review photos) are allowed only if `media_settings.storefront_uploads.enabled`, are always images ≤ `max_bytes`, go to `System/Reviews`, have `source=storefront`, rate-limited per customer/IP, and are deliverable publicly only after the consuming entity (review) is published (F14 sets usage; until then the asset's `visibility` is private).

### 6.5 Processing
- **BR-F09-40** Storage objects are content-addressed per version within an environment; F02 environment clone copies `asset`/`asset_version`/`asset_rendition` rows and **reference-counts** storage objects (copy-on-write) rather than duplicating bytes; storage quota counts each environment's referenced bytes separately (no cross-env discount in v1).
- **BR-F09-41** Each pipeline step is idempotent and retried up to 5 times with exponential backoff (10 s → 2 h). Terminal failure sets `status=failed` (first version) or keeps previous version current and records failure on the new version (replacement).
- **BR-F09-42** Infected files are never stored in the delivery bucket: the staging object is moved to a quarantine bucket (retained 30 days for forensics, inaccessible via API), asset `status=quarantined`, event `asset.quarantined`, staff notification to users with `assets:write` who uploaded + store admins.
- **BR-F09-43** Video assets are deliverable (`ready`) as soon as the poster, the lowest HLS rung and MP4 fallback are ready ("fast start"); higher rungs are added to the master playlist as they complete (`asset.rendition.ready` per rung). `asset.ready` fires once at fast-start.
- **BR-F09-44** Transcoding minutes are metered per output-minute of video across all rungs weighted by resolution factor (≤ 480p ×0.5, 720p ×1, 1080p ×2, 1440p ×3, 2160p ×4). If the monthly entitlement is exhausted, new video uploads are accepted but transcoding is deferred (`processing.steps.transcode.status = deferred_quota`) and the user is notified; MP4 passthrough is not served.

### 6.6 Delivery & transforms
- **BR-F09-50** Transform outputs never exceed source dimensions unless `upscale=true` is given **and** the URL is signed (prevents upscaling abuse); without it, requested sizes are clamped to source size preserving aspect.
- **BR-F09-51** Output dimensions ≤ `media_settings.max_output_dimension` per side and ≤ 50 MP total.
- **BR-F09-52** Unsigned requests are accepted only according to `signing_mode` (§8.5); otherwise `403 SIGNATURE_REQUIRED`.
- **BR-F09-53** `f_auto` picks AVIF → WebP → JPEG/PNG by `Accept` (§8.4.3); the response includes `Vary: Accept` but the CDN cache key uses the normalized format bucket, not the raw header.
- **BR-F09-54** Animated sources: output preserves animation for `gif`, `webp` and `avif` targets unless `anim=false`; `jpeg`/`png` targets use the first frame. Animated output ≤ 300 frames and ≤ 20 MP total pixels per frame × frames budget (`ANIMATION_TOO_LARGE` → falls back to first frame).
- **BR-F09-55** SVG sources are served as-is only when sanitized and `f=original`; any transform rasterizes. SVG responses include `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`.
- **BR-F09-56** Hotlink protection (if configured) applies only to public delivery without signature; signed URLs bypass the referrer check.

### 6.7 Usage & deletion
- **BR-F09-60** `asset_usage` rows are written by consuming modules **in the same DB transaction** as the referencing change, through the `asset_usage.sync` internal contract (§8.9). `asset.usage_count` is updated in that transaction.
- **BR-F09-61** Deleting (trashing) an asset with `usage_count > 0`: `on_usage=block` ⇒ `DEPENDENCY` error listing up to 50 usages; `on_usage=detach` ⇒ F09 invokes each consuming module's detach handler (§8.9.3) in a background job, then trashes; partial failure leaves the asset untrashed with `failure_code=DETACH_INCOMPLETE` and remaining usages listed.
- **BR-F09-62** Trashed assets are not deliverable (`404`), cannot be newly referenced (`ASSET_DELETED`), and are restorable until `purge_after`. Purge deletes all versions, renditions, translations, tags, storage objects, and purges the CDN. Purge is skipped (and an alert raised) if usages reappeared (should be impossible; integrity guard).
- **BR-F09-63** Assets in system folders referenced by `export_job`/`import_job` are purged together with the owning job's retention (F23), not by trash rules.

### 6.8 Rights & licensing
- **BR-F09-70** Daily at 02:00 store time the license job recomputes `license_status`: `none` (no expiry date), `valid`, `expiring` (≤ `license_warning_days`), `expired` (date < today). Transitions emit `asset.license_expiring` (once per asset per expiry date) and `asset.license_expired`.
- **BR-F09-71** When `license_expiry_action = block_delivery`, expiry bumps `delivery_rev` and the edge returns `451` for the asset; consuming storefront APIs omit the asset from media lists (F07 `product.media` resolver filters non-deliverable assets).
- **BR-F09-72** Editing `license_expires_on` to a future date immediately recomputes status and lifts the block.

### 6.9 Translations & alt text
- **BR-F09-80** `alt` falls back: requested locale translation (published) → default locale `alt` → `product_media.alt_override` precedence is owned by F07 (override beats asset alt in the product context) → empty string (never `name`).
- **BR-F09-81** AI suggestions never overwrite human-written alt (`alt_source=human`) unless the user explicitly accepts the suggestion. In `auto_fill` mode, only empty alts are filled (with `alt_source=ai`).
- **BR-F09-82** Decorative images: setting `alt = ""` explicitly (empty string, not NULL) marks the image as decorative; it is excluded from "missing alt" reports.

---

## 7. State machines

### 7.1 `asset.status`

```mermaid
stateDiagram-v2
  [*] --> pending_upload : asset.create / upload_session.create
  pending_upload --> processing : upload completed (bytes verified)
  pending_upload --> failed : session expired / canceled (asset auto-trashed if no version)
  processing --> ready : required steps done (BR-F09-43 fast-start for video)
  processing --> failed : terminal step failure
  processing --> quarantined : scan = infected
  ready --> processing : file replaced (previous version keeps serving, BR-F09-03)\nor reprocess requested
  failed --> processing : asset.reprocess / new file uploaded
  quarantined --> processing : new clean file uploaded (replace)
  ready --> ready : metadata edits
  note right of ready
    deleted_at (trash) is orthogonal to status:
    any status may be trashed; restore returns to prior status
  end note
```

Rules: `external_video` goes `pending_upload → processing (oEmbed + poster fetch) → ready`. A replacement upload that fails leaves the asset `ready` (old version) and sets `failure_code`.

### 7.2 `upload_session.status`

```mermaid
stateDiagram-v2
  [*] --> created : upload_session.create
  created --> uploading : first byte/part received (direct: client PUT; multipart: part URL used; url/zip: fetch started)
  created --> awaiting_app : flow = app_result (waiting for app write-back)
  awaiting_app --> uploading : app starts upload
  uploading --> uploaded : client calls complete / fetch finished
  uploaded --> verifying : size + checksum + sniff + scan
  verifying --> completed : asset version created & pipeline enqueued
  verifying --> failed : mismatch / unsupported / infected / quota
  created --> expired : expires_at passed
  uploading --> expired : expires_at passed
  awaiting_app --> expired : app timeout (15 min)
  created --> canceled : upload_session.cancel
  uploading --> canceled : upload_session.cancel
  failed --> [*]
  completed --> [*]
  expired --> [*]
  canceled --> [*]
```

ZIP parent sessions: `completed` when all children reached a terminal state; `zip_stats` records counts; parent `failed` only if the archive itself is unreadable.

### 7.3 `asset_rendition.status`

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> processing
  processing --> ready
  processing --> failed : attempts ≥ 5
  failed --> pending : asset.reprocess
  ready --> pending : regenerate (preset params changed / focal point change for preset renditions)
```

### 7.4 `asset.license_status`

```mermaid
stateDiagram-v2
  [*] --> none
  none --> valid : expiry date set (> warning window)
  none --> expiring : expiry date set (within window)
  valid --> expiring : daily job (≤ warning days)
  expiring --> expired : daily job (date passed)
  expired --> valid : date extended
  expiring --> valid : date extended
  valid --> none : date cleared
  expiring --> none : date cleared
  expired --> none : date cleared
```

---

## 8. Algorithms & computations

### 8.1 Ingestion

#### 8.1.1 Kind resolution

```
resolve_kind(sniffed_mime, extension, intended_kind, session):
  if session.flow == url_import and is_external_video_url(source_url): return external_video
  if session.zip_options.spin_360: return spin_360          # whole ZIP → one spin asset
  m = sniffed_mime
  if m in IMAGE_MIMES:      k = image
  elif m in VIDEO_MIMES:    k = video
  elif m in AUDIO_MIMES:    k = audio
  elif m in MODEL_MIMES or extension in (glb, gltf, usdz): k = model_3d
  elif m in DOCUMENT_MIMES: k = document
  else:                     k = other
  if intended_kind and intended_kind != k:
     # allowed downgrades: anything → other (e.g. digital product image pack as raw file)
     if intended_kind == other: return other
     raise UNSUPPORTED_MEDIA_TYPE(field="intended_kind")
  return k
```

#### 8.1.2 Default allowed MIME matrix (`media_settings.allowed_mime_types`)

| Kind | MIME types (sniffed) | Extensions |
|---|---|---|
| image | image/jpeg, image/png, image/webp, image/avif, image/gif, image/heic, image/heif, image/tiff, image/svg+xml, image/bmp | jpg jpeg png webp avif gif heic heif tif tiff svg bmp |
| video | video/mp4, video/quicktime, video/webm, video/x-matroska, video/x-msvideo, video/mpeg | mp4 m4v mov webm mkv avi mpg mpeg |
| audio | audio/mpeg, audio/mp4, audio/aac, audio/wav, audio/x-wav, audio/flac, audio/ogg | mp3 m4a aac wav flac ogg |
| document | application/pdf, text/plain, text/csv, application/vnd.openxmlformats-officedocument.* (docx, xlsx, pptx), application/msword, application/vnd.ms-excel, application/epub+zip, application/rtf, application/json, application/xml (XLIFF) | pdf txt csv docx xlsx pptx doc xls epub rtf json xml xlf xliff |
| model_3d | model/gltf-binary, model/gltf+json (only inside ZIP with .bin/textures), model/vnd.usdz+zip | glb gltf usdz |
| spin_360 | frames: image/jpeg, image/png, image/webp | ZIP or multi-file |
| other | application/zip, application/x-7z-compressed, application/gzip, font/*, application/octet-stream (only if not executable) | any except forbidden |

Captions (rendition upload): text/vtt, application/x-subrip (`.srt`, converted to VTT).

#### 8.1.3 Direct upload (single PUT, ≤ 100 MiB)

```
client → upload_session.create {flow: direct, filename, declared_bytes, declared_mime_type, declared_checksum_sha256?, intended_kind?, target_folder_id?, visibility?, asset_defaults?}
server:
  check permission assets:write, quotas (BR-F09-31), mime allow-list on declared type (early reject)
  if declared_checksum and dedupe_mode != off: d = find_duplicate(checksum)       # §8.1.4
     if d and dedupe_mode == reuse: return {session(status=completed, dedupe_result={duplicate_of:d, action:reused}), asset: d}
  asset = insert asset(kind=intended_kind or provisional 'other', status=pending_upload, name=…, source=upload|api)
  session.staging_key = env/{env}/staging/{upl}/{sanitized_filename}
  return { session, asset_id, upload: { method: PUT, url: presigned(staging_key, ttl=1h, content_length=declared_bytes, content_type=declared_mime_type), headers: {...} } }
client PUT bytes → object storage
client → upload_session.complete {id}
server: verify object exists, size == declared, (checksum if declared — storage-provided sha256 or computed by verifier)
        → status uploaded → enqueue verify+pipeline (§8.2)
```

#### 8.1.4 Dedupe

```
find_duplicate(sha256):
  return asset where environment_id = env and deleted_at is null
         and (checksum_sha256 = sha256 or exists asset_version v where v.asset_id = asset.id and v.is_current and v.uploaded_checksum_sha256 = sha256)
         and status in (ready, processing)
         order by created_at asc limit 1
on completion (checksum known post-upload):
  d = find_duplicate(uploaded_sha256) excluding the session's own asset
  mode off:   proceed
  mode warn:  proceed; session.dedupe_result = {duplicate_of: d, action: warned}; response flag `duplicate_of`
  mode reuse: if session.replace_asset_id: proceed (replacement always creates a version)
              else delete staging object, trash provisional asset (hard-delete; no usages possible),
                   session.asset_id = d, dedupe_result = {duplicate_of: d, action: reused}, apply asset_defaults.tags (merge) only
```

#### 8.1.5 Multipart (resumable) upload — up to 5 GiB

```
upload_session.create {flow: multipart, declared_bytes ≤ 5 GiB, part_size_bytes? }
  part_size = clamp(ceil(declared_bytes / 10000), 8 MiB, 100 MiB) rounded up to MiB unless provided (min 5 MiB)
  part_count = ceil(declared_bytes / part_size)
  storage_upload_id = object_store.create_multipart(staging_key)
  return { session, part_size, part_count, expires_at (+7 days) }

upload_session.get_part_urls {id, part_numbers: [1..n] (≤ 100 per call)}
  → [{n, url(presigned PUT, ttl 24h)}]

client uploads parts in parallel (recommended 4–6 concurrency), records ETag per part,
calls upload_session.report_parts {id, parts:[{n, etag, bytes}]} periodically (every ≥ 5 parts or 30 s) → persisted in session.parts
  (resume: client calls upload_session.get → sees reported parts; can also call upload_session.list_uploaded_parts which queries object store)

upload_session.complete {id, parts?:[{n,etag}]}
  parts = merge(session.parts, input.parts); require all 1..part_count present
  object_store.complete_multipart(storage_upload_id, parts)
  verify size == declared → status uploaded → pipeline
upload_session.cancel → abort multipart, status canceled
```

The dashboard uploader uses multipart automatically for files > 100 MiB and persists `{session_id, file fingerprint (name+size+lastModified)}` in browser storage so a page reload can resume (user re-selects the file; fingerprint matched).

#### 8.1.6 URL import

```
upload_session.create {flow: url_import, source_url, …}  (or asset.import_from_url convenience; batch up to 100 URLs)
  validate URL syntax, scheme; if is_external_video_url → create external_video asset directly (§8.6.6)
  enqueue fetch job:
    resolve DNS → reject private ranges (BR-F09-35); HEAD optional; GET streaming to staging_key
    abort if bytes > max for any kind (pre-kind) or > declared max
    then same as complete → pipeline
  name defaults to last URL path segment (decoded, extension stripped) or Content-Disposition filename
  source_url stored on asset
```

`is_external_video_url` patterns:

| Provider | Patterns → `external_id` |
|---|---|
| youtube | `youtube.com/watch?v={id}`, `youtu.be/{id}`, `youtube.com/shorts/{id}`, `youtube.com/embed/{id}`, `youtube-nocookie.com/embed/{id}` (id `[A-Za-z0-9_-]{11}`) |
| vimeo | `vimeo.com/{id}`, `vimeo.com/{id}/{hash}` (unlisted), `player.vimeo.com/video/{id}?h={hash}` (id numeric) |
| wistia | `*.wistia.com/medias/{id}`, `fast.wistia.net/embed/iframe/{id}` |

#### 8.1.7 ZIP import

```
upload ZIP via direct/multipart session with flow = zip_import (or url_import with zip_options)
on uploaded:
  open archive (streaming central directory), apply BR-F09-36 guards
  if zip_options.spin_360:
     frames = image entries sorted by natural sort of path; rows from subfolders "row1/", "row2/" (or single row)
     create ONE spin_360 asset; each frame → asset_rendition(role=spin_frame, sequence_index=row*frames_per_row+i)
  else:
     for each entry:
        folder = preserve_folders ? ensure_folder(target_folder_id, dirname(entry)) : target_folder_id
        child = upload_session(flow=zip_import, parent_session_id, filename, staging_key = extracted object)
        → normal verification + pipeline (each child creates its own asset)
  parent.zip_stats updated per child terminal state; parent completed when all children terminal
  emit upload_session.completed for parent with stats
```

Optional manifest: if the ZIP root contains `manifest.csv` with columns `filename,name,alt,title,tags,external_reference,folder,alt@<locale>…`, values are applied to the matching entries (tags `|`-separated). Unmatched manifest rows are reported as warnings in `zip_stats.warnings` (≤ 1 000).

#### 8.1.8 API inline upload (small files)

`asset.upload_inline` accepts base64 content ≤ 10 MiB (or multipart/form-data where the wire protocol supports it) — creates session `flow=api_inline`, stores, verifies, completes in one call. Intended for MCP agents and small scripts.

### 8.2 Processing pipeline

Pipeline = ordered steps per kind; each step reads the version's staging/original object and writes results; state tracked in `asset.processing.steps[]`.

```
common steps (all kinds with a file):
  1. checksum      compute sha256 (if not provided by store) → asset_version.uploaded_checksum_sha256; dedupe (§8.1.4)
  2. sniff         magic-byte MIME detection; resolve kind (§8.1.1); allow-list check; forbidden types (BR-F09-32)
  3. scan          antivirus (per media_settings.virus_scan); infected → quarantine (BR-F09-42); error → retry, after 1 h `SCAN_UNAVAILABLE` failure
  4. kind pipeline (below)
  5. finalize      move to delivery bucket key env/{env}/a/{asset}/v{n}/original.{ext}; write asset_version; set current (or switch on ready);
                   update asset denormalized fields; recompute folder totals; report storage usage delta; status=ready; delivery_rev++ if replacement;
                   emit asset.ready (first time) / asset.file_replaced (replacement)
```

#### 8.2.1 Image pipeline

```
decode header (no full decode yet): format, w, h, frames, color space, ICC
  if w*h > max_image_megapixels*1e6 → fail IMAGE_TOO_LARGE
  HEIC/HEIF/TIFF/BMP: keep original stored; transforms treat as source; `f=original` serves a JPEG conversion for HEIC/TIFF/BMP (browser compat)
  SVG: parse XML; policy sanitize → remove <script>, on* attributes, <foreignObject>, external hrefs (only #fragment and data:image/* allowed),
       <!ENTITY>/DOCTYPE; size ≤ 5 MB; if invalid XML → fail SVG_INVALID; rasterize_only → never serve original; reject → fail
auto-orient using EXIF Orientation (pixels rotated, tag removed); width/height recorded post-orientation
copy retain_exif_fields → asset.exif (DateTimeOriginal normalized to ISO)
if strip_metadata: remove EXIF/XMP/IPTC/comments, keep ICC profile; if strip_gps (always): remove GPS IFD even when keeping EXIF
convert stored original? → NO (original pixels untouched except orientation/metadata); color conversion to sRGB happens in transforms
compute:
  has_alpha, is_animated, frame_count
  dominant_colors: downscale to 64×64 sRGB, ignore fully transparent pixels, k-means (k=5, Lab space, 10 iterations, seeded), ratio per cluster, drop clusters < 3 %
  blurhash: 32×32 downscale, components x=4,y=3 (portrait: 3×4)
  lqip: 24 px wide (preserve aspect), WebP q=30, base64 data URI; if > 1 600 chars → 16 px
pregenerate presets with pregenerate=true (AVIF, WebP, JPEG|PNG(alpha)) → asset_rendition(role=image_preset)
AI hooks (async, non-blocking for ready): if ai_alt_text != off and alt is null → request suggestion (§9.6)
```

#### 8.2.2 Video pipeline (summary; ladder in §8.6.2)

```
probe (ffprobe-equivalent): container, streams, codecs, duration, fps, rotation, HDR, bitrate
  reject: no video stream (VIDEO_NO_STREAM), duration > max (VIDEO_TOO_LONG), resolution < 144p, > 8K (VIDEO_RESOLUTION_UNSUPPORTED), corrupt (VIDEO_DECODE_ERROR)
poster: per media_details.poster.mode (auto → §8.6.3)
fast-start set: poster, HLS lowest rung (and init/master), mp4_fallback → asset ready
remaining rungs in parallel → master playlist + DASH manifest regenerated after each
thumbnail sprite + sprite VTT
loop clip (if enabled)
audio analysis: has_audio_track; loudness normalization (EBU R128 −16 LUFS) applied to transcodes only
```

#### 8.2.3 Audio pipeline
Probe; reject > 4 h; transcode `audio_transcode` AAC-LC 128 kbps `.m4a` + MP3 192 kbps (for broad compat); waveform JSON (`role=waveform`, 1 000 peaks normalized 0..1).

#### 8.2.4 Document pipeline
PDF: validate structure; flag `has_javascript`, `is_encrypted` (encrypted PDFs: no preview/text; still ready); `page_count`; render page 1 (and pages 2–3 if exist) at 1 600 px wide PNG as `document_preview` (sequence_index = page number) — transformable as image source; text extraction (first 1 MiB UTF-8) → `document_text` rendition and `search_text` (D weight, first 100 KB). Other documents: no preview; generic icon in UI.

#### 8.2.5 3D model pipeline (§8.6.5)

#### 8.2.6 Spin pipeline
Validate frames (BR-F09-06), normalize dimensions, strip metadata per frame, compute blurhash/LQIP/dominant colors from frame `initial_frame`, poster = initial frame (asset width/height = frame size, frame_count = total).

### 8.3 Transform parameters

#### 8.3.1 Parameter grammar

Transform segment = comma-separated `key_value` tokens, keys lowercase, order-insensitive (canonicalized), e.g. `w_800,h_600,fit_cover,g_focal,f_auto,q_auto,dpr_2`.

| Key | Values | Default | Notes |
|---|---|---|---|
| `p` | preset slug | — | Applies preset params first; other keys override only if listed in `allow_overrides` (or URL signed) |
| `w` | 1–8192 | — | Target width CSS px (multiplied by `dpr`) |
| `h` | 1–8192 | — | Target height |
| `ar` | `W:H` (e.g. `16:9`, `1:1`, `4:5`), each 1–100 | — | With only `w` or `h` given, derives the other |
| `fit` | `cover` \| `contain` \| `fill` \| `inside` \| `outside` \| `pad` | `inside` if only one dimension, else `cover` | `cover` crops; `contain`/`pad` letterbox with `bg`; `fill` stretches; `inside` scale-down-to-fit no padding; `outside` scale to cover without crop |
| `g` | `focal` \| `auto` \| `center` \| `north` \| `south` \| `east` \| `west` \| `northeast` \| `northwest` \| `southeast` \| `southwest` \| `face` \| `x{0-1}y{0-1}` | `focal` (falls back to `center` when no focal point) | Crop gravity for `cover`; `auto` = saliency/entropy; `face` = face detection (falls back to focal) |
| `c` | `x,y,w,h` normalized 0–1 (4 decimals) e.g. `c_0.1,0.05,0.8,0.9` — encoded as `c_0.1:0.05:0.8:0.9` | — | Explicit pre-crop before resize; `c_stored` uses `asset.default_crop` |
| `f` | `auto` \| `avif` \| `webp` \| `jpeg` \| `png` \| `gif` \| `original` | `auto` if `media_settings.auto_format` else `original` | |
| `q` | 1–100 \| `auto` \| `auto_low` \| `auto_high` | `auto` | `auto` = default_quality adjusted per format (AVIF −20, WebP −5) and DPR (≥2 ⇒ −10, min 40); `auto_high` is `auto` +10 and `auto_low` is `auto` −15, both clamped to 1–100 |
| `dpr` | 1 \| 1.5 \| 2 \| 3 \| 4 | 1 | Multiplies w/h; result clamped by BR-F09-50/51 |
| `bg` | `RRGGBB` \| `RRGGBBAA` \| `transparent` | `FFFFFF` for jpeg, transparent otherwise | Padding / alpha flatten color |
| `blur` | 1–250 | — | Gaussian sigma = value/10 (0.1–25) |
| `sharpen` | 1–100 | — | Unsharp amount; light default sharpening (amount 0.5) is applied automatically when downscaling > 2×, disable with `sharpen_0` |
| `rot` | 0 \| 90 \| 180 \| 270 | asset.rotation | Additional rotation |
| `flip` | `h` \| `v` \| `hv` | — | |
| `trim` | 1–50 | — | Trim uniform borders (color tolerance) |
| `anim` | `true` \| `false` | true | BR-F09-54 |
| `page` | 1–3 | 1 | Document preview page |
| `frame` | 0–(frame_count−1) | spin `initial_frame` | Spin frame |
| `t` | seconds (e.g. `t_12.5`) | — | Video frame at time (signed only; generates & caches on demand from MP4 fallback) |
| `upscale` | `true` | false | Signed only (BR-F09-50) |
| `meta` | `keep` | strip | Keep ICC/EXIF in output (signed only) |
| `dl` | `1` | — | `Content-Disposition: attachment` |

Canonicalization: parse → validate → fill defaults → sort keys alphabetically → serialize; `params_hash = base62(sha256(canonical + asset_id + version_id + delivery_rev))[0:16]`. Invalid params ⇒ `400` with `X-Error-Code: TRANSFORM_PARAM_INVALID`.

#### 8.3.2 Geometry computation (pseudo-code)

```
transform_geometry(src_w, src_h, p):
  # 1. orientation & stored rotation already applied to src dims
  # 2. explicit crop
  if p.c: cx,cy,cw,ch = p.c * (src_w, src_h); region = (cx,cy,cw,ch) else region = (0,0,src_w,src_h)
  rw, rh = region.w, region.h
  # 3. target size
  dpr = p.dpr or 1
  tw = p.w and round(p.w*dpr); th = p.h and round(p.h*dpr)
  if p.ar and (tw xor th): if tw: th = round(tw * ar.h/ar.w) else: tw = round(th * ar.w/ar.h)
  if not tw and not th: tw, th = rw, rh
  fit = p.fit or (tw and th ? cover : inside)
  switch fit:
    inside:  s = min(tw?/rw : ∞, th?/rh : ∞); out = (rw*s, rh*s)
    outside: s = max(tw/rw, th/rh); out = (rw*s, rh*s)
    fill:    out = (tw or rw*th/rh, th or rh*tw/rw)
    contain|pad: s = min(tw/rw, th/rh); inner = (rw*s, rh*s); canvas = (tw, th); offset per gravity (center default)
    cover:   s = max(tw/rw, th/rh); scaled = (rw*s, rh*s)
             crop window (tw,th) positioned so focal point (fx,fy) is as close to center as possible:
               ox = clamp(fx*scaled.w - tw/2, 0, scaled.w - tw); oy likewise
  # 4. clamp (BR-F09-50/51)
  if not p.upscale and s > 1: scale everything so s = 1 (output smaller than requested; aspect preserved; for cover the crop
     window shrinks proportionally keeping requested aspect)
  if max(out) > max_output_dimension or out.w*out.h > 50e6: scale down proportionally
  return integer-rounded geometry (round half up), never 0 (min 1 px)
```

#### 8.3.3 Format negotiation (`f_auto`)

```
bucket(accept_header, source):
  if source.is_animated and anim != false:
      if 'image/avif' in accept and avif_animation_supported_flag: return avif
      if 'image/webp' in accept: return webp
      return gif
  if 'image/avif' in accept: return avif
  if 'image/webp' in accept: return webp
  return source.has_alpha ? png : jpeg
CDN cache key = path + "|" + bucket (edge computes bucket from Accept; raw Accept not in key)
```
Large outputs: if AVIF encode time estimate (> 24 MP) exceeds 2 s budget, serve WebP for that request (`X-Format-Fallback: avif-too-large`).

#### 8.3.4 Seeded system presets (per environment on creation)

| slug | params | srcset_widths | pregenerate |
|---|---|---|---|
| `thumb_64` | `{"w":64,"h":64,"fit":"cover","g":"focal"}` | — | false |
| `thumb_160` | `{"w":160,"h":160,"fit":"cover","g":"focal"}` | — | true |
| `card_480` | `{"w":480,"ar":"1:1","fit":"cover","g":"focal"}` | `[240,320,480,640,960]` | false |
| `card_portrait` | `{"w":480,"ar":"4:5","fit":"cover","g":"focal"}` | `[240,320,480,640,960]` | false |
| `pdp_main` | `{"w":1200,"fit":"inside"}` | `[480,640,768,960,1200,1600,2048]` | false |
| `pdp_zoom` | `{"w":2560,"fit":"inside","q":"auto_high"}` | `[1600,2048,2560,3200]` | false |
| `hero_wide` | `{"w":1920,"ar":"16:7","fit":"cover","g":"focal"}` | `[640,960,1280,1600,1920,2560,3200]` | false |
| `og_image` | `{"w":1200,"h":630,"fit":"cover","g":"focal","f":"jpeg","q":85}` | — | false |
| `email_600` | `{"w":600,"fit":"inside","f":"jpeg"}` (email clients lack AVIF; `f` not overridable) | `[600,1200]` | false |
| `swatch_48` | `{"w":48,"h":48,"fit":"cover","g":"center"}` | — | false |
| `admin_grid` | `{"w":320,"h":320,"fit":"contain","bg":"F4F4F5"}` | — | true (dashboard grid speed) |

### 8.4 Focal point & crops
- Focal point set in UI by click/drag on preview; stored with 4 decimals; `null` ⇒ center.
- `default_crop` is used only when URL has `c_stored` or preset includes `"c":"stored"`.
- `g=face` uses face detection computed lazily on first request and cached in `asset.media_details.faces` (bounding boxes, max 10); if none, falls back to focal.
- Changing focal point / default crop / rotation: `delivery_rev++`, preset renditions with `fit=cover` re-generated (status → pending).

### 8.5 Delivery URLs & signing

#### 8.5.1 URL formats

```
Public image transform:  https://{host}/{media_path_token}/i/{asset_public_id}/r{delivery_rev}/{transform}/{seo_filename}.{ext}[?s={sig}]
Public original:         https://{host}/{media_path_token}/o/{asset_public_id}/r{delivery_rev}/{seo_filename}.{ext}[?s={sig}]
Public rendition:        https://{host}/{media_path_token}/v/{asset_public_id}/r{delivery_rev}/{rendition_path}
                           rendition_path: hls/master.m3u8 | hls/{rung}/index.m3u8 | hls/{rung}/{seg}.m4s | dash/manifest.mpd |
                                           mp4/{label}.mp4 | loop/{label}.mp4 | poster.jpg | sprite/{n}.jpg | sprite.vtt |
                                           captions/{locale}-{kind}.vtt | model/{name}.glb | model/{name}.usdz | audio/{name}.m4a
Private (any of above):  https://{host}/{media_path_token}/x/{asset_public_id}/r{delivery_rev}/…?exp={unix}&kid={key_id}&s={sig}[&dl=1]
```
- `{host}` = custom media domain if verified, else `media.{region}.{platform-domain}`. Local development without TLS may configure a full origin instead (`MEDIA_HOST=http://localhost:4000`, the API answers media paths); the URL then keeps that scheme.
- `{asset_public_id}` = prefixed ID (`ast_…`).
- `{transform}` = canonical transform string, or `-` (no-op = original pixels re-encoded per `f_auto`), or `p_{slug}[,overrides]`.
- `{ext}`: cosmetic; the edge picks format from params; mismatch tolerated.
- Requests for `r{n}` with `n < delivery_rev` ⇒ `301` to the current `r` (keeps old emails working); `n > delivery_rev` ⇒ `404`.

#### 8.5.2 Signature

```
sig_input = "/{media_path_token}/{type}/{asset_public_id}/r{rev}/{transform_or_path}" + (private ? "?exp={exp}&kid={kid}" + (dl ? "&dl=1" : "") : "")
sig = base64url( HMAC_SHA256(signing_secret[kid], sig_input) )[0:22]      # 132 bits
verify: constant-time compare against current key and, if not expired, previous key
```

#### 8.5.3 Unsigned request policy

| `signing_mode` | Unsigned allowed |
|---|---|
| `off` | Everything except signed-only params (`upscale`, `meta`, `t`) |
| `presets_unsigned` (default) | `-`, `p_{slug}` (+ keys in `allow_overrides`), and ad-hoc transforms where `w`/`h` ∈ `allowed_widths` (h may be any value derived from `ar`), `fit`, `g` (named), `f`, `q_auto*`, `dpr ∈ {1,1.5,2,3}`, `ar` ∈ {1:1, 4:5, 3:4, 2:3, 16:9, 9:16, 16:7, 21:9, 3:2} |
| `required` | Nothing; all transform URLs must be signed (Storefront API returns signed URLs) |

The preset's `srcset_widths` and the asset's intrinsic width are also allowed unsigned, so the §8.7 helper (and AC-F09-28's `[480,640,768,960,1200,1500]`) never needs a signature outside `required` mode.

Ad-hoc unsigned requests with non-allowed widths are rejected `403 SIGNATURE_REQUIRED` (not snapped silently, to keep behavior explicit). The Storefront API and SDK always snap to `allowed_widths` (ceil) when generating unsigned URLs.

#### 8.5.4 Caching

| Response | Cache-Control | Surrogate keys |
|---|---|---|
| Public transform/original/rendition (current rev) | `public, max-age=31536000, immutable` | `env_{env}`, `ast_{id}`, `itp_{preset}` (if preset) |
| Old rev redirect (301) | `public, max-age=300` | `ast_{id}` |
| HLS master playlist while ladder incomplete | `public, max-age=10` | `ast_{id}` |
| Private | `private, no-store` | — |
| Errors 4xx | `public, max-age=60` (404/410/451), `no-store` (403) | `ast_{id}` |

- **Transform cache**: generated outputs stored in a regional object-store cache keyed by `(asset_version_id, params_hash, bucket)` with LRU eviction after 30 days without access; not counted to the merchant's storage quota.
- **Invalidation**: on `delivery_rev` change → purge `ast_{id}`; on preset params change → purge `itp_{preset}` and bump nothing else (preset URLs are not rev'd by preset version, so purge is required; propagation ≤ 60 s); on media token rotation/ custom domain change → purge `env_{env}`.
- Response headers: `ETag` = `"{params_hash}-{bucket}"`, `Timing-Allow-Origin: *`, `Access-Control-Allow-Origin: *` (public), `X-Asset-Id`, `Link: <…>; rel=canonical` for originals.

### 8.6 Video, external video & 3D details

#### 8.6.1 Encoding rules
- Codec H.264 High profile (level per rung), AAC-LC 128 kbps stereo 48 kHz (64 kbps for ≤ 360p); CMAF fMP4 segments 4 s; keyframe interval 2 s fixed (closed GOP); same segments referenced by HLS (`#EXT-X-VERSION:7`) and DASH (`urn:mpeg:dash:profile:isoff-live:2011`).
- Rotation metadata applied (portrait videos become portrait renditions; ladder heights apply to the shorter side).
- HDR sources tone-mapped to SDR BT.709.
- Aspect ratio preserved; dimensions even numbers.

#### 8.6.2 Ladder profiles (rung included only if ≤ source short side; at least the lowest rung always produced)

| Rung (short side) | economy kbps | standard kbps | premium kbps |
|---|---|---|---|
| 240p | 300 | 400 | 400 |
| 360p | 600 | 800 | 900 |
| 480p | 1 000 | 1 400 | 1 600 |
| 720p | 2 000 | 2 800 | 3 200 |
| 1080p | — | 5 000 | 6 000 |
| 1440p | — | — | 9 000 |
| 2160p | — | — | 16 000 |

`mp4_fallback`: single progressive MP4 (faststart) at min(720p, source) for `standard`/`economy`, 1080p for `premium`. Plan entitlement `media.max_video_resolution` caps the ladder.

#### 8.6.3 Poster selection (`mode=auto`)

```
candidates = frames at 10%, 20%, 30%, 50% of duration (skip first 1 s)
score(frame) = mean_luma_ok (0.15 < luma < 0.85) * (sharpness (laplacian variance normalized) * 0.6 + colorfulness * 0.4)
pick max score; tie → earliest
poster stored at source short side ≤ 1080 as JPEG q 85 → asset_rendition(role=poster); asset blurhash/lqip/dominant colors from poster
mode=time → frame at time_ms; mode=custom → custom image asset (must be image kind, ready) copied as poster rendition (source=uploaded)
```

#### 8.6.4 Sprites, captions, loop clips
- **Thumbnail sprite**: interval `max(2 s, duration/100)`, tiles 160×90 (or 90×160 portrait), 10×10 grid per JPEG (q 70); `sprite_vtt` maps cues `00:00:02.000 --> 00:00:04.000\nsprite/0.jpg#xywh=160,0,160,90`.
- **Captions**: upload via `asset.caption.upload` (VTT or SRT ≤ 2 MiB; SRT converted; validated cue timing ≤ duration + 5 s; HTML tags other than `<b><i><u><v>` stripped). One track per `(locale, caption_kind)`; `is_default` one per asset. Tracks referenced in HLS master (`#EXT-X-MEDIA:TYPE=SUBTITLES`) and DASH (`AdaptationSet contentType="text"`). Captions are version-independent (survive file replacement) but flagged `outdated` in UI when the replacement's duration differs by > 1 s. Auto-generation: app action `transcribe` (§9.6).
- **Loop clip**: muted (audio stripped), `start_ms`..`start_ms+duration_ms` (1–10 s), cross-fade-free hard loop, H.264 MP4 at `loop_clip_default.height` (≤ source) ≈ 1 200 kbps + WebM VP9 variant (`format=webm`) for size; label `720p`; also a `poster` of its first frame is not separate (use main poster). Re-generated when loop settings change.

#### 8.6.5 3D models

```
input: .glb, .usdz, or ZIP containing .gltf + .bin + textures (packed to GLB)
validate GLB with glTF validator: errors > 0 → fail MODEL_INVALID (report stored as model_validation_report rendition, JSON)
limits: file ≤ max_bytes.model_3d; triangles ≤ 2 000 000 (hard; warning > 500 000); textures ≤ 8192 px (warning > 4096)
derive:
  model_glb            = original (or packed) GLB
  model_glb_optimized  = meshopt/Draco geometry compression + KTX2/WebP textures (≤ 2048 px) — for web viewers
  model_usdz           = GLB → USDZ conversion (ARKit-compatible: PBR metallic-roughness → UsdPreviewSurface, single texture set,
                         meters scale, Y-up) — failure is a WARNING (asset still ready; ar.ios_usdz_rendition_id null; UI shows "iOS AR unavailable")
  if input is USDZ: model_usdz = original; attempt USDZ → GLB (best-effort; failure ⇒ web viewer & Android AR unavailable, warning)
  model_poster         = headless PBR render 1024×1024 PNG, neutral environment, camera from media_details.camera (default orbit "30deg 75deg 105%")
                         → used as width/height/blurhash/lqip source; transformable as image (role poster → `i/` transforms use poster)
bounding_box_m from accessor min/max with node transforms; flag if largest side < 0.01 m or > 100 m (likely wrong units: warning SCALE_SUSPICIOUS)
```

#### 8.6.6 External video
```
parse URL → provider, external_id (§8.1.6); reject unknown provider EXTERNAL_VIDEO_UNSUPPORTED
dedupe on (provider, external_id) → if exists return existing asset (always, independent of dedupe_mode)
fetch oEmbed (youtube: https://www.youtube.com/oembed?url=…&format=json; vimeo: https://vimeo.com/api/oembed.json?url=…; wistia: https://fast.wistia.com/oembed?url=…)
  failure 401/403/404 → external_status=unavailable, asset still created (ready) with warning EXTERNAL_VIDEO_UNAVAILABLE
embed URL: youtube → https://www.youtube-nocookie.com/embed/{id}; vimeo → https://player.vimeo.com/video/{id}?dnt=1[&h={hash}]; wistia → https://fast.wistia.net/embed/iframe/{id}
poster: download highest-res thumbnail (youtube maxresdefault → hqdefault fallback) into external_poster rendition
weekly re-check job: oEmbed HEAD/GET; status transitions emit asset.updated (changes.external_status)
```

### 8.7 Responsive `srcset` helper (Storefront & Admin API)

```
srcset(asset, base: {preset? | params}, widths?: int[], sizes?: string, max_width?: int):
  src_w = asset.width (for video/3D/external/document: poster/preview width)
  ws = widths ?? preset.srcset_widths ?? DEFAULT_WIDTHS [320,480,640,768,960,1280,1600,1920,2560]
  ws = sort(unique(ceil_to_allowed_widths(w) for w in ws if signing_mode != required))   # unsigned-safe
  ws = [w for w in ws if w <= min(src_w, max_width ?? ∞, max_output_dimension)]
  if empty(ws) or last(ws) < min(src_w, max_width ?? ∞): ws.append(min(src_w, max_width ?? ∞, max_output_dimension))   # include intrinsic size
  ar = base.ar ?? (base.w and base.h ? base.w:base.h : src_w:src_h)
  entries = [{ url: url_for(asset, merge(base, {w: w, h: null, ar: ar}), sign = needs_signature(params)), width: w, height: round(w * ar.h/ar.w), descriptor: "{w}w" } for w in ws]
  return {
    src: entries[ index of width closest to 960 or middle ].url,
    srcset: join(", ", "{url} {w}w"),
    sizes: sizes ?? "100vw",
    width: entries.last.width, height: entries.last.height,
    placeholder: { blurhash, lqip_data_uri, dominant_color: dominant_colors[0].hex },
    alt: resolved_alt(locale),
    sources: [ {type:"image/avif", srcset: … f_avif}, {type:"image/webp", srcset: … f_webp} ]   # optional when explicit <picture> needed (emails/CDNs without Vary)
  }
```

DPR variant (`density_srcset`) for fixed-size images: `[1x, 1.5x, 2x, 3x]` using `dpr_*`.

### 8.8 Storage metering

```
every hour per environment:
  bytes = Σ asset_version.bytes (all versions not purged, incl. trash)
        + Σ asset_rendition.bytes (persisted; excludes transform cache)
        + Σ quarantine bytes (counted 0)
  report gauge sample (meter=storage_gb, value=bytes/1024³, hourly)   # F03 aggregates (avg of daily max) per its meter definition
on transcode completion: usage_record(meter=video_transcode_minutes, value=weighted minutes BR-F09-44)
daily from CDN logs: usage_record(meter=media_transform_requests, value=count of transform cache MISSes), (meter=media_egress_gb, value=bytes/1e9)
quota checks (BR-F09-31) use the latest hourly value + in-flight declared bytes of open sessions
alerts: 80 % / 100 % of storage_gb entitlement → staff_notification + event media.quota_threshold_reached {meter, percent}
```

### 8.9 Usage index contract

#### 8.9.1 Usage entity registry (initial)

| `entity_type` | Owner | Typical `field` values | Detach behavior |
|---|---|---|---|
| `product` | F07 | `media` (sub_ref = product_media id), `seo.og_image`, `description` | delete product_media row; null OG; remove rich-text image blocks |
| `product_variant` | F07 | `media` (via variant_media), `description` | delete variant_media rows |
| `digital_content` | F07 | `file` | **not detachable** (blocks delete; must replace file instead) |
| `attribute_value` | F06 | `file_asset_id`, `swatch_asset_id` | null the file (value becomes empty) / swatch falls back to hex |
| `category` / `collection` / `brand` | F08 | `background`, `image`, `logo`, `seo.og_image`, `description` | null column; remove blocks |
| `page` | F21 | `content`, `seo.og_image`, `attribute:<slug>` | remove blocks / null attribute value |
| `menu_item` | F21 | `icon` | null |
| `seo_settings` | F21 | `default_og_image`, `organization_logo` | null |
| `store_settings` | F05 | `logo`, `favicon`, `email_logo` | null |
| `message_template` | F19 | `content` (per locale) | **not detachable automatically** (published template versions are immutable) → blocks |
| `product_review` | F14 | `media` | delete review_media |
| `loyalty_reward` | F20 | `image` | null |
| `order_invoice` / `shipment_label` | F18/F17 | `file` | not detachable |
| `tax_exemption` | F12 | `certificate` | not detachable (evidence of the exemption) |
| `import_job` / `export_job` | F23 | `source_file` / `result_file` | not detachable (purged with job) |

New modules register entries via code (F04 service registry); unknown `entity_type` ⇒ `INVALID`.

#### 8.9.2 `asset_usage.sync` (internal, transactional)

```
sync(env, entity_type, entity_id, field, refs: [{asset_id, locale?, sub_ref?}], is_storefront_visible):
  assert entity_type registered
  current = select from asset_usage where (env, entity_type, entity_id, field)
  desired = set(refs)
  for r in desired - current:
     a = lock asset r.asset_id (FOR SHARE)
     if a is null or a.deleted_at: raise ASSET_NOT_FOUND / ASSET_DELETED (field)
     if a.visibility == private and is_storefront_visible and entity_type not in SIGNED_LINK_TYPES: raise ASSET_PRIVATE
     if a.status in (failed, quarantined): raise ASSET_NOT_READY  (pending/processing allowed)
     insert row; a.usage_count += 1; a.last_used_at = now()
  for r in current - desired: delete row; a.usage_count -= 1
remove_entity(env, entity_type, entity_id): delete all rows for the entity, decrement counts (called on entity hard delete / purge)
```
Rich-text fields: owning module extracts asset IDs from blocks (`image.asset_id`, `video.asset_id`, `gallery.asset_ids[]`, `file.asset_id`) per F21 block catalog and calls `sync` with `field = <field name>`.

Reconciliation: nightly job per environment calls each registered module's `list_asset_refs(since)` iterator to rebuild/verify rows; drift is corrected and logged (`media.usage_drift` metric).

#### 8.9.3 Detach

```
asset.delete(id, on_usage=detach):
  job: for each usage u grouped by entity_type:
     handler = registry[u.entity_type].detach  (implemented by owner module; runs as system actor, honours its own events)
     if handler is null → collect as blocking
     else handler(env, entity_id, field, asset_id, sub_ref, locale) → owner removes reference and calls sync (row disappears)
  if blocking non-empty or rows remain → fail DETACH_INCOMPLETE (asset not trashed), report list
  else trash asset
```

### 8.10 License job & purge job

```
license_job (daily per env at 02:00 store tz):
  for a in assets where license_expires_on is not null and deleted_at is null:
     new = expired if date < today; expiring if date - today <= warning_days; else valid
     if new != a.license_status: update; emit asset.license_expiring | asset.license_expired; if block_delivery & expired: delivery_rev++, purge
  digest notification: "N assets expire within 30 days" to users with assets:write (once per week per env)

purge_job (hourly, platform-level by purge_after):
  trashed assets with purge_after < now and usage_count = 0 → delete storage objects (all versions, renditions), rows; CDN purge; emit asset.purged
  versions with purge_after < now and not current → delete objects + renditions; emit nothing (asset.updated not needed)
  expired upload sessions → abort multipart, delete staging (BR-F09-34)
```

---

## 9. API

Conventions per 01 §11: prefixed IDs, cursor pagination (`first ≤ 100`, `after`), `expected_version`, `Idempotency-Key`, standard errors. MCP tool name = operation name with `_`.

### 9.1 Resource shape: `Asset` (Admin)

```json
{
  "id": "ast_3x9KqR…",
  "kind": "image",
  "status": "ready",
  "visibility": "public",
  "name": "Navy wool suit – front",
  "seo_filename": "navy-wool-suit-front",
  "original_filename": "IMG_4421.HEIC",
  "mime_type": "image/heic",
  "bytes": 3481120,
  "checksum_sha256": "9f2c…",
  "version_number": 2,
  "delivery_rev": 3,
  "width": 4032, "height": 3024, "orientation": "landscape",
  "has_alpha": false, "is_animated": false,
  "dominant_colors": [{ "hex": "#1f2a44", "ratio": 0.42 }, { "hex": "#e7e2d8", "ratio": 0.31 }],
  "placeholder": { "blurhash": "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.", "lqip_data_uri": "data:image/webp;base64,UklGR…" },
  "focal_point": { "x": 0.4812, "y": 0.3120 },
  "alt": "Model wearing a navy wool two-piece suit, front view",
  "title": "Navy suit front", "caption": null, "description": null,
  "alt_source": "human", "ai_alt_suggestion": null,
  "tags": ["ss27", "suits", "studio"],
  "folder": { "id": "fld_…", "path": "Products/Suits/SS27" },
  "source": "upload",
  "license": { "type": "owned", "credit": "Photo: J. Nowak", "copyright_holder": null, "url": null, "expires_on": null, "status": "none", "notes": null },
  "usage_count": 4,
  "urls": {
    "original": "https://media.eu-central.example.app/k3J9aQ2xZ1/o/ast_3x9KqR/r3/navy-wool-suit-front.jpg",
    "preview": "https://media.eu-central.example.app/k3J9aQ2xZ1/i/ast_3x9KqR/r3/p_admin_grid/navy-wool-suit-front.jpg"
  },
  "media_details": { "color_space": "srgb", "source_format": "heic" },
  "renditions": [],
  "external_reference": "PIM-88213",
  "metadata": {}, "private_metadata": {},
  "created_at": "2026-12-01T09:12:00Z", "updated_at": "2026-12-02T10:01:00Z", "version": 7
}
```

Video adds `duration_ms`, `frame_rate`, `has_audio_track`, `streaming: { hls_url, dash_url, mp4_fallback_url, poster_url, sprite_vtt_url, loop_clip_urls: {mp4, webm}, ladder: [{label, width, height, bitrate_kbps, status}], captions: [{locale, kind, label, url, is_default}] }`. Model adds `model: { glb_url, glb_optimized_url, usdz_url, poster_url, ar: {...}, validation: {errors, warnings} }`. Spin adds `spin: { rows, frames_per_row, frame_urls(transform) }`. External video adds `external: { provider, id, embed_url, status, oembed }`. Document adds `document: { page_count, preview_urls[] }`.

> **Implementation note (F09.13).** The `Asset` resource as built (F09.1) carries no `urls` block. The dashboard asks for its thumbnails in one batch with `asset.preview_urls` (§9.2), which returns a URL only for public, ready, untrashed images (private ones stay `null`, so a grid page does not mint and audit 60 signed URLs). `urls` stays in this shape as the target for a later slice.

### 9.2 Admin operations — assets

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `asset.get` | `id` \| `external_reference` (`ext:`), `locale?` | `Asset` | `assets:read` | — | `NOT_FOUND` |
| `asset.list` | `filter` (§9.2.1), `search`, `sort` (`created_at`, `updated_at`, `name`, `bytes`, `usage_count`, `width`, `license_expires_on`, `relevance`), `first/after`, `include_trashed`, `ids[≤100]` (F09.14: picker Recent tab and initial selection) | `Asset` connection + `total_count` (approximate > 10 000) | `assets:read` | — | `INVALID` |
| `asset.facets` | `filter`, `search` | Counts by kind, status, visibility, orientation, tag (top 50), folder (children of filter folder), license_status, missing_alt, unused | `assets:read` | — | |
| `asset.create` | `kind=external_video` + `url` **or** metadata-only placeholder for upload (`name`, `folder_id`, …) | `Asset` | `assets:write` | `asset.created` | `EXTERNAL_VIDEO_UNSUPPORTED`, `INVALID` |
| `asset.update` | `id`, `expected_version?`, any of: `name`, `seo_filename`, `alt`, `title`, `caption`, `description`, `folder_id`, `tags` (replace), `focal_point {x,y}\|null`, `default_crop`, `rotation`, `visibility`, `license {…}`, `external_reference`, `media_details` (kind-editable keys only: poster, loop_clip, spin settings, model camera/ar, external player options), `metadata`, `private_metadata` | `Asset` | `assets:write` | `asset.updated` (+ `changes`) | `CONFLICT`, `ASSET_IN_PRIVATE_CONTEXT`, `INVALID`, `UNIQUE` (external_reference) |
| `asset.bulk_update` | `ids[≤100]`, `set: {folder_id?, add_tags?, remove_tags?, visibility?, license?, alt? (only if empty), title?}` | per-item results | `assets:write` | `asset.updated` × n | per item |
| `asset.delete` | `id`, `on_usage: block\|detach` (default `media_settings.delete_policy`) | `{ status: trashed\|detaching, job_id? }` | `assets:delete` | `asset.deleted` | `DEPENDENCY` (details.usages[]), `NOT_FOUND` |
| `asset.bulk_delete` | `ids[≤100]`, `on_usage` | per-item results | `assets:delete` | | per item |
| `asset.restore` | `id` | `Asset` | `assets:delete` | `asset.restored` | `STATE_TRANSITION` (not trashed / purged) |
| `asset.purge` | `id` (must be trashed) — immediate permanent deletion | `{ purged: true }` | `assets:delete` | `asset.purged` | `DEPENDENCY` |
| `asset.empty_trash` | — | `{ job_id }` | `assets:delete` + store admin role | `asset.purged` × n | |
| `asset.usages` | `id`, `first/after` | `[{entity_type, entity_id (prefixed), entity_label, field, locale, sub_ref, is_storefront_visible, url_in_dashboard}]` | `assets:read` | — | |
| `asset.reprocess` | `id`, `steps?: [placeholders, presets, transcode, poster, sprite, loop_clip, usdz, poster_3d, document_preview]` | `Asset` (status processing) | `assets:write` | `asset.updated` | `STATE_TRANSITION` (trashed/quarantined) |
| `asset.replace_file` | `id`, `upload: {flow: direct\|multipart\|url_import, filename, declared_bytes, …}`, `change_note?` | `{ session, upload instructions }` | `assets:write` | on completion `asset.file_replaced` | `KIND_MISMATCH` (after sniff), quota errors |
| `asset.versions` | `id` | `[{version_number, bytes, mime_type, width, height, created_at, created_by, change_note, is_current, purge_after, preview_url}]` | `assets:read` | — | |
| `asset.revert_version` | `id`, `version_number` | `Asset` | `assets:write` | `asset.file_replaced` (`data.reverted_from`) | `NOT_FOUND` (purged version) |
| `asset.find_by_checksum` | `checksum_sha256` | `Asset?` | `assets:read` | — | |
| `asset.import_from_url` | `items[≤100]: {url, name?, folder_id?, alt?, tags?, external_reference?, visibility?}`, `on_duplicate: reuse\|create` | `{items: [{url, session_id, asset_id, error: {code, reason}?}]}` (per item; F09.8 note in §9.3) | `assets:write` | `asset.created` | `INVALID` (more than 100 items); per item `URL_NOT_ALLOWED`, `INVALID_REFERENCE` |
| `asset.upload_inline` | `filename`, `content_base64 (≤ 10 MiB)`, defaults | `Asset` (processing) | `assets:write` | `asset.created` | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` |
| `asset.signed_url` | `id`, `type: original\|transform\|rendition`, `transform?`, `rendition_path?`, `ttl_s?` (≤ 604 800), `download?: bool`, `filename?` | `{ url, expires_at }` | public asset: `assets:read`; private: `assets:read_private` | — (audit logged) | `ASSET_NOT_DELIVERABLE` |
| `asset.transform_url` | `id`, `transform` (object or string) or `preset`, `sign?: bool` | `{ url, width, height, format_hint }` | `assets:read` | — | `TRANSFORM_PARAM_INVALID` |
| `asset.preview_urls` | `ids[≤100]`, `preset?` (default `admin_grid`) | `{ items: [{ id, url\|null, width\|null, height\|null }] }` in the order asked | `assets:read` | — | — (F09.13: dashboard grid and picker thumbnails; `url` only for public ready images) |
| `asset.srcset` | `id`, `preset?`, `params?`, `widths?`, `sizes?`, `max_width?`, `locale?` | srcset object (§8.7) | `assets:read` | — | |
| `asset.caption.upload` | `id` (video), `locale`, `kind`, `label?`, `is_default?`, `upload` (inline ≤ 2 MiB or session) | `Rendition` | `assets:write` | `asset.rendition.ready` | `CAPTION_INVALID` |
| `asset.caption.delete` | `id`, `locale`, `kind` | `{ ok }` | `assets:write` | `asset.updated` | |
| `asset.set_poster` | `id` (video/model/external), `mode: auto\|time\|custom`, `time_ms?`, `image_asset_id?` | `Asset` | `assets:write` | `asset.updated` | `INVALID` |
| `asset.translate` | `id`, `locale`, `alt?`, `title?`, `caption?`, `description?`, `status?` | `AssetTranslation` | `assets:write` (+ `translations:write` per F05 policy) | `asset.translation.updated` | `INVALID` (locale not enabled) |
| `asset.translations` | `id` | `[AssetTranslation + outdated flag]` | `assets:read` | — | |
| `asset.suggest_alt` | `ids[≤100]`, `locale?`, `overwrite_human: false` | `[{id, suggestion, confidence}]` (sync up to 10 ids; more → job) | `assets:write` | `asset.updated` when `auto_fill` | `APP_NOT_CONFIGURED`, `APP_TIMEOUT` |
| `asset.accept_alt_suggestion` | `ids[]`, `edits?: {id: text}` | per-item | `assets:write` | `asset.updated` | |
| `asset.run_action` | `ids[≤100]`, `app_id`, `action_key`, `options?`, `output: new_version\|new_asset\|rendition` | `[{asset_id, session_id}]` | `assets:write` + app has `assets:write` | `asset.app_action_requested` (to app) | `APP_ACTION_UNSUPPORTED_KIND` |
| `asset.download_zip` | `ids[≤1000]` or `folder_id`, `include_private` | `{ job_id }` → result private asset in `System/Exports` with signed URL | `assets:read` (+ `assets:read_private` if private included) | `asset.archive_ready` | `PLAN_LIMIT_EXCEEDED` (> 10 GB) |

#### 9.2.1 `asset.list` filter object

```json
{
  "ids": ["ast_…"],
  "kind": ["image", "video"],
  "status": ["ready", "failed"],
  "visibility": "public",
  "folder_id": "fld_…", "include_subfolders": true,
  "tags_all": ["ss27"], "tags_any": ["suits", "shirts"], "tags_none": ["archive"],
  "orientation": ["portrait"],
  "width": { "gte": 1200 }, "height": { "gte": 1200 },
  "bytes": { "lte": 10485760 },
  "duration_ms": { "lte": 60000 },
  "mime_type": ["image/png"],
  "has_alpha": true,
  "source": ["url_import", "app"],
  "created_at": { "gte": "2026-11-01T00:00:00Z" },
  "created_by": { "type": "user", "id": "usr_…" },
  "is_used": false,
  "used_by_entity_type": "product",
  "missing_alt": true, "missing_alt_locale": "pl",
  "license_status": ["expiring", "expired"],
  "license_type": ["rights_managed"],
  "scan_status": ["infected"],
  "duplicate_of": "ast_…",
  "has_duplicates": true,
  "external_reference": "PIM-88213",
  "metadata": { "key": "shoot", "value": "ss27-day1" },
  "is_trashed": false
}
```

> **Implementation note (F09.1).** The generic list contract of F04 (`filter` = predicate grammar of 01 §8, `sort`, `first/after`) takes precedence over the single-object shape above. `asset.list` therefore accepts `filter` as an F04 predicate over the scalar fields `kind`, `status`, `visibility`, `orientation`, `mime_type`, `source`, `license_status`, `license_type`, `scan_status`, `has_alpha`, `is_animated`, `name`, `width`, `height`, `bytes`, `duration_ms`, `usage_count`, `license_expires_on`, `folder_id`, `checksum_sha256` (several fields combine with `{"and": […]}`), and the library-specific filters are flat input fields next to it: `folder_id` (+ `include_subfolders`), `tags_all`, `tags_any`, `tags_none`, `missing_alt`, `is_used`, `is_trashed`. Filters that need tables of later slices (`used_by_entity_type`, `duplicate_of`, `has_duplicates`, `metadata`, `created_by`) arrive with those slices.
> `asset_folder.delete` with `trash_contents` in F09.1 only trashes the assets of the folder (refused with `DEPENDENCY` while one is in use); the usage-aware delete policy, `asset.deleted` events and the F23 job for large folders arrive with F09.5.

### 9.3 Admin operations — uploads

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `upload_session.create` | `flow`, `filename`, `declared_bytes`, `declared_mime_type`, `declared_checksum_sha256?`, `intended_kind?`, `target_folder_id?`, `visibility?`, `asset_defaults?`, `zip_options?`, `source_url?`, `source_headers?`, `replace_asset_id?`, `part_size_bytes?` | `{ session, asset_id, upload: {method, url, headers} \| {part_size, part_count} }` | `assets:write` | `asset.created` (pending_upload) | `PLAN_LIMIT_EXCEEDED`, `FILE_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `URL_NOT_ALLOWED`, `QUOTA_EXCEEDED` |
| `upload_session.get` | `id` | `UploadSession` (+ parts, progress %) | `assets:read` | — | |
| `upload_session.list` | `filter {status, flow, created_by, parent_session_id}` | connection | `assets:read` | — | |
| `upload_session.get_part_urls` | `id`, `part_numbers[≤100]` | `[{n, url, expires_at}]` | `assets:write` | — | `STATE_TRANSITION` |
| `upload_session.report_parts` | `id`, `parts[{n, etag, bytes}]` | session | `assets:write` | — | `INVALID` (n out of range) |
| `upload_session.complete` | `id`, `parts?` | session (`uploaded`/`verifying`) | `assets:write` | `upload_session.completed` (after verifying) | `UPLOAD_INCOMPLETE`, `UPLOAD_SIZE_MISMATCH`, `CHECKSUM_MISMATCH` |
| `upload_session.cancel` | `id` | session | `assets:write` | `upload_session.failed` (reason canceled) | `STATE_TRANSITION` |
| `upload_session.retry` | `id` (failed URL import / failed child) | session | `assets:write` | | |

> **Implementation note (F09.2).**
> - `upload_session.create` accepts `flow` `direct` or `multipart`; `url_import`, `zip_import`, `app_result` and `storefront` sessions arrive with F09.4, F09.7 and F09.9. It also takes `change_note` (stored on the new `asset_version`) and returns `upload: {mode: direct|multipart|none}`; `none` means a reused duplicate. `asset.upload_inline` returns `{ asset, session }`.
> - `get_part_urls` is bound to `POST /upload-session/{id}/get-part-urls` (the part list is a body, not a query). The first call moves the session to `uploading`; `report_parts` does too.
> - Error statuses: `FILE_TOO_LARGE` 413 (`details.max_bytes`, `declared_bytes`, `kind`), `PLAN_LIMIT_EXCEEDED` 402 when the plan cap is lower than the environment limit, `QUOTA_EXCEEDED` 429 (`details.headroom_bytes`), `UNSUPPORTED_MEDIA_TYPE` 415, `UPLOAD_INCOMPLETE`, `UPLOAD_SIZE_MISMATCH`, `CHECKSUM_MISMATCH` and `KIND_MISMATCH` 422. A single request is one transaction, so a failed `complete` leaves the session in its previous state (the staging object of a size or checksum mismatch is deleted; a direct upload can be PUT again, a multipart one needs a new session) instead of moving it to `failed`.
> - Until F09.3 the `uploaded → verifying` steps run inside `complete`: size and SHA-256 come from the object store, the dedupe rule of §8.1.4 is applied, the staging object is copied to `env/{env}/originals/{asset}/v{n}/…`, the version is stored with `scan_status=pending` and the asset moves to `processing`. The declared MIME type is kept until F09.3 sniffs the content. A replacement version is stored with `is_current=false`; the pipeline makes it current (BR-F09-03, BR-F09-30).
> - The object store is a port (`MediaStorage`); the R2 adapter needs an S3 client, which 04 §9 records first. The expiry job (`expireUploadSessions`) closes sessions past `expires_at`, aborts multipart uploads, deletes staging objects and trashes provisional assets; the worker schedules it with the adapter.

> **Implementation note (F09.3).**
> - `upload_session.complete` now ends at `verifying` (F09.2 completed the session itself); the pipeline (§8.2) completes or fails it and emits `upload_session.completed` / `upload_session.failed` then. A dedupe-reuse session is still `completed` at once.
> - The queue is the table: `asset_version.pipeline_state` (`queued`/`running`/`done`/`failed`), `pipeline_attempt`, `pipeline_next_at`, `pipeline_locked_until`. A runner claims one version with `FOR UPDATE SKIP LOCKED` (cross-env reason `media_pipeline_claim`), reads the object and does the CPU work outside any transaction, then writes asset, version, session, events and audit entry in one transaction. A crashed runner's version is claimed again when its lock (15 min) expires. Up to 5 attempts, backoff 10 s doubling to 2 h; an unreachable scanner fails `SCAN_UNAVAILABLE` after 1 h. Runs in the API process (`pipelineIntervalMs`) until the worker has an object-store adapter, like the expiry job. The API reads the interval from `MEDIA_PIPELINE_INTERVAL_MS` (default 2 000 ms, `0` turns it off; B1A.18), so an upload outside tests leaves `processing` on its own; tests that build the app without it drive the runners themselves. `MEDIA_STORAGE=fs` with `MEDIA_STORAGE_DIR` keeps the objects in a local directory (`FileMediaStorage`, B1A.19) so development and the local E2E survive restarts; production refuses it. The default stays in memory until the R2 adapter, whose S3 client needs approval in 04 §9 (open item K2).
> - Object storage outside tests (B1A.19): `MEDIA_STORAGE=memory` (default) keeps objects in the process and loses them on restart; `MEDIA_STORAGE=fs` with `MEDIA_STORAGE_DIR` stores them on disk (`objects/<key>` plus a `.type` file, multipart parts under `uploads/<id>`, keys outside the directory refused) for development and the local E2E. Production refuses `fs` and needs the object-store adapter (R2, whose S3 client is still open in 04 §9). `.env.example` turns `fs` on at `.local/media`.
> - Order of steps: checksum → sniff (`FORBIDDEN_FILE_TYPE`, `UNSUPPORTED_MEDIA_TYPE`, replacement `KIND_MISMATCH`) → scan (infected: object moved to `env/{env}/quarantine/…`, asset `quarantined`, `asset.quarantined`) → image. A rejected file's object is deleted. A failed replacement leaves the previous version current; only a first version makes the asset `failed`.
> - Images: orientation is applied and the stored original loses EXIF/XMP/IPTC and GPS (JPEG: lossless segment surgery; a rotated JPEG and PNG/WebP/AVIF/TIFF/GIF are re-encoded, keeping ICC). SVG is sanitized per `svg_policy`; `data:image/svg+xml` hrefs are dropped as well as other external references, and vectors skip the raster steps (no dominant colors or placeholder until F09.4 rasterizes them). Presets with `pregenerate` and AI alt text arrive with F09.4 / F09.6.
> - Audio, video, 3D and spin assets pass the common steps and stay `processing`; their processors (F09.6 and later) finish them. `document` and `other` become `ready` after the common steps.
> - HEIC/HEIF is accepted, stored and scanned but cannot be decoded by the prebuilt image library: processing fails `IMAGE_FORMAT_UNSUPPORTED` until open decision TS-08 in 04 is settled.

> **Implementation note (F09.4).**
> - Decided in 04 §1: an origin service built on `sharp` in the API, reading originals from the object store, with the CDN caching responses in front. The transformer sits behind the `ImageTransformer` port, so a Cloudflare Images adapter can replace it. The public delivery route (`/{token}/{i|o|v|x}/{asset}/r{rev}/{transform}/{filename}.{ext}`) is hand-written in `apps/api/src/media/delivery.controller.ts`, an infrastructure-route exception to 04 §8 rule 1 like the health probes; `v` and `x` answer 404 until F09.7 and F09.9.
> - `provisionMedia` seeds the 11 system presets of §8.3.4 (read-only, `SYSTEM_PRESET_READONLY`). Existing environments are not backfilled.
> - Pregeneration: presets with `pregenerate` (max 10 per environment) queue `asset_rendition` rows (AVIF, WebP and JPEG or PNG) when an asset becomes ready; a `RenditionRunner` (cross-env reason `media_rendition_claim`) renders and stores them, and the route serves a stored rendition before rendering. A preset change that affects rendering sets its renditions pending again and purges `itp_{id}` through the `MediaCdn` port (default no-op until the Cloudflare adapter).
> - Gaps filled in the grammar: `g_auto` and `g_face` fall back to the focal point until analysis exists (F09.6+). AVIF above 24 MP falls back to WebP with `X-Format-Fallback`.
> - `asset.transform_url` and `asset.srcset` return `format_hint` `auto` for `f_auto`. `image_transform_preset.preview` rejects a nested `p` and returns a signed URL valid for 10 minutes.
> - Signing keys are derived from `MEDIA_SIGNING_MASTER` (or the auth secret) until F09.7 brings KMS-backed keys and rotation. Transform-cache MISS counts for metering arrive with F09.11.
> - Storefront `media.asset(s)` return the §9.5 `PublicAsset` for images (public, ready, not trashed, not license-blocked); other kinds follow with their pipelines. `url` is the `pdp_main` preset.
> - Events: `asset.ready`, `asset.processing_failed`, `asset.quarantined` and `asset.file_replaced` (a replacement does not emit `asset.updated`).

> **Implementation note (F09.6).**
>
> - `asset.replace_file` creates the upload session of F09.2 with `replace_asset_id` set; `upload` carries `flow`, `filename`, `declared_bytes`, `declared_mime_type`, optional `declared_checksum_sha256` and `part_size_bytes`. A file of another kind answers `KIND_MISMATCH` at once; the sniffed kind is checked again by the pipeline.
> - `asset.versions` returns `{items}` newest first. `preview_url` is not part of the output yet (it needs signed version URLs, F09.7); `pipeline_state`, `original_filename` and `duration_ms` are added.
> - `asset.revert_version` only accepts a stored, fully processed, superseded version (`VERSION_NOT_REVERTIBLE` otherwise, `NOT_FOUND` for a purged one). It makes that version current, starts the retention window of the version it replaces, bumps `delivery_rev`, queues the pre-generated renditions and emits `asset.file_replaced` with `reverted_from`. The image analysis stored on the asset (dominant colors, blurhash, placeholder, EXIF) is not recomputed on revert.
> - Version purge: job `media.version_purge` (hourly, processed by the API like `media.purge`) deletes versions whose `purge_after` has passed and that are not current, with their renditions and stored objects. It emits nothing.

> **Implementation note (F09.7).**
>
> - Private delivery: `/{token}/x/{asset}/r{rev}/{inner}?exp&kid[&dl=1]&s`, where `inner` is `o/{file}.{ext}` or `i/{transform}/{file}.{ext}` (renditions `v/…` arrive with F09.9). The signature input of §8.5.2 uses the whole `inner` as its path. The response is `Cache-Control: private, no-store` with no surrogate keys. Errors: `403 INVALID_SIGNATURE` (bad signature, unknown or expired `kid`, missing `exp`), `403 URL_EXPIRED` (valid signature, `exp` passed), `404` when the asset is not deliverable or the URL's revision is not the current one: a private URL is bound to its `delivery_rev`, so a replaced file, a revert or a visibility change ends it (no 301, the signature would not match).
> - `asset.signed_url`: public assets get a signed public URL without expiry (`expires_at` null; `download` applies to transforms only); private assets need `assets:read_private`, default the environment's `private_url_ttl_s` and write one audit entry per URL. `type: rendition` answers `ASSET_NOT_DELIVERABLE` until F09.9. `filename` (optional) replaces the SEO file name in the path.
> - `media_settings.update` is added with the delivery and privacy fields only (`signing_mode`, `private_url_ttl_s`, `hotlink_allowed_referrers`); F09.15 adds every other editable field of §5.10 except `custom_domain_id` (F02 media domains), `ai_alt_app_id` (F09.12), `loop_clip_default` and `storefront_uploads`; `strip_gps` stays locked on. `allowed_mime_types` and `max_bytes` merge per kind, `allowed_widths` is de-duplicated and sorted, only fields whose value changes are written. `virus_scan: off` in a production environment is `INVALID` (`production_requires_scanning`); plan caps arrive with F03. It emits `media_settings.updated` (`changes`, `version`).
> - Rotating the signing secret keeps the old key (`previous_signing_secret_ref`) for `grace_hours`; a second rotation replaces it. `kid` is the last segment of the secret reference. Rotating the path token stores the old one in `previous_media_path_token` (migration 0054) for 7 days: requests under it answer 301 to the same path under the new token, and a valid `s` is re-signed for the new token. Rotation purges the CDN key `env_{env}`.
> - Hotlink protection (BR-F09-56): public delivery without a valid `s` answers `403 HOTLINK_FORBIDDEN` when `hotlink_allowed_referrers` is set and the `Referer` host matches no pattern (`host` or `*.host`; a request without `Referer` is allowed).

> **Implementation note (F09.5).**
> - The usage-maintenance contract (§8.9) is a code library, `apps/api/src/media/usages.ts` (exported from the media module): `syncAssetUsages`, `removeEntityUsages`, `registerUsageEntity`, `registerUsageDetacher`, `registerUsageSource` (`list_asset_refs`). Owners call them in their own transaction; `asset.usage_count` is recomputed from the rows in that transaction (not incremented), so it cannot drift by retry. Asset ids are accepted as `ast_…` or raw uuid. Errors: `ASSET_NOT_FOUND`, `ASSET_DELETED` (409), `ASSET_PRIVATE`, `ASSET_NOT_READY`, `UNKNOWN_USAGE_ENTITY` (400).
> - `asset.delete` detaches inline, in the request's transaction, instead of in a background job: a handler that fails rolls back every detach already done, so `DETACH_INCOMPLETE` leaves the asset and all usages untouched (no `failure_code` is stored). `status` is therefore always `trashed` and `job_id` null; `detached_usages` reports the count. A detach handler is only called for entity types registered `detachable`.
> - `asset.empty_trash` purges up to 500 trashed assets without usages per call and returns `{purged, remaining, job_id: null}`; the F23 job and the store-admin-role requirement arrive with F23 (the permission is `assets:delete`). `asset_folder.delete` `trash_contents` trashes each asset under the environment's `delete_policy` (so `detach` works) in one transaction.
> - `asset.usages` is `POST /asset/{id}/usages` with `first` and `after` (the last usage `id`) and returns `total` and `next_after`; `entity_label` is null until owners register label resolvers.
> - Scheduled jobs `media.purge` (hourly) and `media.usage_reconcile` (daily) are registered in the worker and processed by the API; the reconciliation corrects rows of registered sources and every cached count, and logs `media.usage_drift`. F07, F06, F08, F21 and F05 replace their `asset_usage` ports with calls to `syncAssetUsages` and register their detach handlers and sources; until they do the index holds only what is written to it.

> **Implementation note (F09.8).**
> - `asset.import_from_url` answers per item instead of failing the call: `{items: [{url, session_id, asset_id, error}]}`. A file URL creates a `url_import` session (status `created`) and `asset_id` stays null until the background fetch has sniffed the kind and created the asset (read it with `upload_session.get`); a refused URL (`URL_NOT_ALLOWED`, reason `invalid_url|scheme|port|credentials|too_long|private_address`) or a missing folder (`INVALID_REFERENCE`) is an item `error`. YouTube, Vimeo and Wistia URLs create the `external_video` asset at once (`session_id` null), privacy-enhanced embed (`youtube-nocookie.com`, Vimeo `dnt=1`); the same provider id again returns the existing asset. `upload_session.create` takes no `url_import` flow: URL import goes through `asset.import_from_url` only, and `source_headers` is not built yet.
> - The fetcher (`apps/api/src/media/fetcher.ts`) resolves every DNS answer, refuses the whole host when any answer is not public (RFC 1918, loopback, link-local and metadata, CGNAT, multicast and reserved, IPv6 ULA/link-local, IPv4-mapped and NAT64 forms of those), pins the connection to the vetted address, follows at most 5 redirects re-checking each hop, retries 429 at most 3 times with `Retry-After`, and caps the size by `Content-Length` and while streaming. A failed fetch fails the session with `URL_FETCH_FAILED` (DNS, connect, status, too many redirects) or `FILE_TOO_LARGE`, and emits `upload_session.failed`.
> - Imports run in the API's media timer (`ImportRunner`, claim key `media_import_claim` in `cross-env.ts`), next to the pipeline. External videos get their oEmbed data and the poster (stored as an `asset_rendition` with role `external_poster`) there; 401/403/404 sets `external_status` `unavailable`. The weekly re-check of external videos is deferred.
> - ZIP import: `upload_session.create` with a ZIP MIME type and `zip_options` (`preserve_folders`, `skip_hidden`, `apply_manifest`, all default true) creates a parent session without an asset; `complete` leaves it `uploaded` and the runner extracts it. Each entry becomes an asset (source `zip_import`) with a child session; `upload_session.zip_stats` reports `entries_total`, `entries_done`, `entries_failed`, `entries_skipped` and the skipped and failed paths. Unsafe paths (absolute, `..`, drive letters) are skipped as `ZIP_ENTRY_UNSAFE`; a broken archive fails as `ZIP_INVALID`, the BR-F09-36 limits as `ZIP_BOMB`/`ZIP_TOO_MANY_ENTRIES`. `manifest.csv` columns: `filename,name,alt,title,tags` (`|`-separated)`,external_reference,folder` and `alt@<locale>` (stored as translations). The ZIP reader is our own (central directory + `inflateRaw` with an output cap) and does not read ZIP64 archives. `upload_session.retry` re-runs a failed ZIP parent from its stored archive; retrying a single failed child, and the `spin_360` option (F09.10), are deferred.
> - `UploadSession` gains `source_url`, `zip_options` and `zip_stats` (nullable). Dashboard: "Import from URLs" in the library's upload menu (§12.3); the ZIP modal and the picker's **From URL** tab are deferred.

### 9.4 Admin operations — folders, tags, presets, settings

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `asset_folder.list` | `parent_id?`, `recursive?`, `search?` | folders with counts | `assets:read` | | |
| `asset_folder.create` | `name`, `parent_id?`, `color?`, `description?`, `default_visibility?` | folder | `assets:write` | `asset_folder.created` | `UNIQUE`, `FOLDER_DEPTH_EXCEEDED` |
| `asset_folder.update` | `id`, `name?`, `parent_id?` (move), `color?`, `description?`, `default_visibility?`, `sort?` | folder | `assets:write` | `asset_folder.updated` | `FOLDER_CYCLE`, `SYSTEM_FOLDER_READONLY` |
| `asset_folder.delete` | `id`, `mode: move_contents_to_parent\|trash_contents` | `{ job_id? }` | `assets:delete` | `asset_folder.deleted` | `DEPENDENCY`, `SYSTEM_FOLDER_READONLY` |
| `asset.move` | `ids[≤100]` \| `filter` (→ F23 bulk job if > 100), `folder_id` | results | `assets:write` | `asset.updated` | |
| `asset_tag.list` | `search?`, `first` | `[{tag, count}]` | `assets:read` | | |
| `asset_tag.rename` | `from`, `to` | `{ affected }` | `assets:write` | `asset.updated` × n (coalesced) | |
| `asset_tag.delete` | `tag` | `{ affected }` | `assets:write` | | |
| `image_transform_preset.list/get` | | | `assets:read` | | |
| `image_transform_preset.create` | `name`, `slug`, `params`, `allow_overrides?`, `srcset_widths?`, `pregenerate?`, `applies_to?` | preset | `assets:settings` | `image_transform_preset.created` | `UNIQUE`, `TRANSFORM_PARAM_INVALID`, `PRESET_PREGENERATE_LIMIT` |
| `image_transform_preset.update` | `id`, fields (slug immutable for system presets) | preset | `assets:settings` | `image_transform_preset.updated` (CDN purge `itp_`) | |
| `image_transform_preset.delete` | `id` | ok | `assets:settings` | `image_transform_preset.deleted` | `SYSTEM_PRESET_READONLY` |
| `image_transform_preset.preview` | `params`, `asset_id` | `{ url (signed, 10 min), width, height, bytes_estimate }` | `assets:read` | | |
| `media_settings.get` | — | settings (secrets masked) | `assets:read` | | |
| `media_settings.update` | fields | settings | `assets:settings` | `media_settings.updated` | `PLAN_LIMIT_EXCEEDED`, `INVALID` |
| `media_settings.rotate_signing_secret` | `grace_hours (1–168, default 24)` | `{ kid, previous_expires_at }` | `assets:settings` | `media_settings.updated` | |
| `media_settings.rotate_path_token` | — | `{ media_path_token }` (old token 301-redirects for 7 days) | `assets:settings` | `media_settings.updated` | |
| `media.usage_summary` | `period?` | `{ storage_bytes, quota_bytes, by_kind:{…}, versions_bytes, renditions_bytes, trash_bytes, transcode_minutes_used, transcode_minutes_quota, transform_requests, egress_gb }` | `assets:read` | | |

### 9.5 Storefront API

Storefront never exposes private assets (except through entity-specific signed links such as F07 digital downloads), `private_metadata`, EXIF, `source_url`, license internals other than `credit`, or usages.

| Operation | Input | Output | Notes |
|---|---|---|---|
| `media.asset` | `id`, `locale?` | `PublicAsset` | Only `visibility=public` and deliverable; 404 otherwise |
| `media.assets` | `ids[≤100]`, `locale?` | `[PublicAsset]` | Batch for headless renderers |
| `media.srcset` | `id`, `preset?`/`params?`, `widths?`, `sizes?`, `max_width?`, `locale?` | srcset object (§8.7) | Signs when needed; rate limit 600/min per publishable key |
| `media.upload_session.create` | `filename`, `declared_bytes`, `declared_mime_type`, `purpose: review_media` | `{session, upload}` | Only when `storefront_uploads.enabled`; customer token or captcha-verified guest token (F14) required; flow=`storefront` |
| `media.upload_session.complete` | `id` | session | |

`PublicAsset` fields (also embedded by F07/F08/F21 resolvers as `Image`, `Video`, `Model3D`, `Spin360`, `ExternalVideo`, `Document` union members):

```json
{
  "id": "ast_3x9KqR",
  "kind": "image",
  "alt": "Model wearing a navy wool two-piece suit, front view",
  "title": "Navy suit front",
  "caption": null,
  "credit": "Photo: J. Nowak",
  "width": 4032, "height": 3024,
  "focal_point": { "x": 0.4812, "y": 0.312 },
  "placeholder": { "blurhash": "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.", "lqip": "data:image/webp;base64,…", "dominant_color": "#1f2a44" },
  "url": "https://media…/k3J9aQ2xZ1/i/ast_3x9KqR/r3/p_pdp_main/navy-wool-suit-front.jpg",
  "url(transform)": "<field with arguments: preset | params → signed/unsigned URL>",
  "srcset(args)": "<field with arguments → srcset object>"
}
```

Video (`Video`): `poster (Image)`, `hls_url`, `dash_url`, `mp4_url`, `loop_clip {mp4_url, webm_url, width, height}`, `captions [{locale, kind, label, url, is_default}]`, `sprite_vtt_url`, `duration_ms`, `aspect_ratio`. `Model3D`: `glb_url` (optimized), `usdz_url`, `poster (Image)`, `ar {placement, allows_scaling}`, `camera_orbit`. `Spin360`: `rows`, `frames_per_row`, `frames(transform) [url]`, `autoplay`, `direction`. `ExternalVideo`: `provider`, `external_id`, `embed_url`, `poster (Image)`, `title`. `Document`: `page_count`, `preview (Image)`, `download_url` (public only), `bytes`, `mime_type`.

### 9.6 Extension points (apps)

#### 9.6.1 Manifest declaration (F04 app manifest, `media` section)

```json
{
  "media": {
    "alt_text_provider": { "kinds": ["image", "spin_360", "video"], "locales": "*" },
    "actions": [
      { "key": "remove_background", "label": "Remove background", "kinds": ["image"], "outputs": ["new_version", "new_asset"], "options_schema": { "type": "object", "properties": { "bg": { "type": "string", "enum": ["transparent", "white"] } } }, "bulk": true, "estimated_seconds": 20 },
      { "key": "upscale_2x", "label": "Upscale 2×", "kinds": ["image"], "outputs": ["new_version", "new_asset"], "bulk": true },
      { "key": "transcribe", "label": "Generate captions", "kinds": ["video", "audio"], "outputs": ["rendition"], "options_schema": { "properties": { "locales": { "type": "array" } } } },
      { "key": "generate_image", "label": "Generate image", "kinds": [], "outputs": ["new_asset"], "prompt": true }
    ],
    "auto_tagging": { "kinds": ["image"] }
  }
}
```

#### 9.6.2 Sync: `asset.suggest_alt_text` (F04 sync webhook)
- Request: `{ asset: {id, kind, width, height, mime_type, preview_url (signed, 15 min, p_pdp_main), title, tags, folder_path}, context: { entity_type?, entity_name? (e.g. product name), locale, max_length: 125 } }`.
- Response: `{ "alt": "…", "confidence": 0.0–1.0, "labels": [{"label":"suit","confidence":0.97}] }`.
- Timeout 10 s; **fail-open**: no suggestion, UI shows "Suggestion unavailable". Results stored in `ai_alt_suggestion` (or applied when `auto_fill` and alt null). Labels merged into `ai_labels`.

#### 9.6.3 Async action protocol (`asset.run_action`)
```
1. F09 creates upload_session(flow=app_result, status=awaiting_app, app_action={…}, replace_asset_id if output=new_version, expires_at=now+15min (actions with estimated_seconds>600: +2h))
2. emits webhook `asset.app_action_requested` to the app only: { session_id, action_key, options, asset: {id, kind, signed_original_url (ttl = session ttl), …}, upload: { create_url_op: "upload_session.get_part_urls"/direct PUT url } }
3. app uploads result to the session (direct PUT pre-signed URL included in payload; or calls upload_session.complete with its app token) or calls `asset.action_failed {session_id, message}`
4. F09 processes the result as a normal upload:
     new_version → asset.file_replaced (change_note = "{action label} by {app name}")
     new_asset   → new asset in same folder, name "{name} ({action label})", tags copied, source=app, source_app_id
     rendition   → asset_rendition(source=app) e.g. captions VTT with locale in options
5. timeout → session expired; staff notification "Action timed out"
```
Image generation: `asset.generate` op (`app_id`, `action_key=generate_image`, `prompt`, `options`) creates session without source asset; output new_asset.

### 9.7 MCP specifics
- All operations above are tools (`asset_list`, `asset_update`, `asset_import_from_url`, `upload_session_create`, …). `asset_delete`, `asset_purge`, `asset_empty_trash`, `asset_folder_delete`, `media_settings_rotate_signing_secret` are `destructiveHint`.
- Composite agentic tools:
  - `media_find_issues` (`issue: missing_alt|unused|license_expiring|failed|duplicates|oversized (>5 MB images)`, `limit`) → list with suggested fixes.
  - `media_attach_from_urls` (`urls[]`, `alt_texts?[]`, `folder?`) → creates assets, waits up to 60 s for `ready`, returns IDs (for subsequent `product_media_add` F07 tool).
  - `media_generate_alt_texts` (`filter`, `locale`, `apply: false`) → suggestions for review; `apply: true` requires `assets:write`.
- Binary upload in MCP: `asset_upload_inline` (≤ 10 MiB base64) or `upload_session_create` returning a URL the agent's host can PUT to.

> **Implementation note (F09.15).** The composites are registry operations like the F08 ones (`media.find_issues` `POST /media/find-issues`, `media.attach_from_urls` `POST /media/attach-from-urls`, `media.generate_alt_texts` `POST /media/generate-alt-texts`), so the tools are generated; all three are in the `catalog` toolset.
> - `media_find_issues` returns `{issue, total, items[{asset_id, name, kind, bytes, usage_count, license_expires_on, duplicate_of, error_code, fix: {tool, field}}]}`; the suggested fix is a tool name, not prose. `duplicates` lists every asset whose checksum an older untrashed asset already has (`duplicate_of` = the oldest); `missing_alt` only counts ready images (`alt` NULL, BR-F09-82); `unused` skips assets still uploading or processing.
> - `media_attach_from_urls` takes `urls[≤20]`, `alt_texts[]` (one per URL), `folder_id?` and `visibility?` and **does not wait for `ready`**: an operation runs in one request transaction, and the background import cannot see its sessions before that transaction commits. It returns the `asset.import_from_url` items (`session_id`, or the `asset_id` of an external video at once); the agent reads `upload_session_get` until `asset_id` is set. Duplicates are reused.
> - `media_generate_alt_texts` takes `asset_ids[≤50]?` (else images without alt in `locale`, `limit` ≤ 50), `folder_id?`, `locale`, `apply` (default false). The suggestions come from an `AltTextProvider` port (`MediaDependencies.altText`) that F09.12 binds to the environment's alt text app; without one the call answers `409 ALT_TEXT_PROVIDER_MISSING`. `apply: true` checks `assets:write` and writes through `asset.update` (default locale) or `asset.translate` with `translated_by: machine`; a failing suggestion marks its item `ALT_TEXT_PROVIDER_FAILED`.

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload (`data`) notes |
|---|---|---|
| `asset.created` | Asset row created (any source; status may be `pending_upload`/`processing`) | Asset snapshot (no URLs if not ready), `source`, `upload_session_id` |
| `asset.ready` | First transition to `ready` | Asset snapshot incl. URLs, renditions summary |
| `asset.processing_failed` | Terminal failure (first version or replacement) | `{ asset, version_number, failure_code, failure_message, step }` |
| `asset.quarantined` | Scan infected | `{ asset_id, signature, uploaded_by }` |
| `asset.updated` | Metadata change, folder move, tags, focal point, visibility, license, poster, external_status | Snapshot + `changes` |
| `asset.file_replaced` | New version became current (incl. revert) | `{ asset, previous_version_number, new_version_number, delivery_rev, reverted_from? }` |
| `asset.rendition.ready` | A rendition reached ready (ladder rung, caption, USDZ, preset) | `{ asset_id, rendition: {role, label, locale, format, url} }` — coalesced ≤ 1 per asset per 10 s |
| `asset.deleted` | Trashed | `{ asset_id, kind, detached_usages: n }` |
| `asset.restored` | Restored from trash | snapshot |
| `asset.purged` | Permanently deleted | `{ asset_id, kind, bytes_freed }` |
| `asset.translation.updated` | Translation upserted | `{ asset_id, locale, fields }` |
| `asset.license_expiring` | Daily job transition to `expiring` | `{ asset_id, name, expires_on, days_left, usage_count }` |
| `asset.license_expired` | Transition to `expired` | `{ asset_id, expires_on, action: warn\|block_delivery }` |
| `asset.app_action_requested` | `asset.run_action` (delivered only to the target app) | §9.6.3 |
| `asset.archive_ready` | ZIP download job complete | `{ job_id, url (signed), expires_at }` |
| `asset_folder.created/updated/deleted` | Folder CRUD | folder snapshot |
| `upload_session.completed` | Session `completed` | `{ session_id, flow, asset_id, dedupe_result, zip_stats }` |
| `upload_session.failed` | Session `failed`/`expired`/`canceled` | `{ session_id, flow, error_code, error_message }` |
| `image_transform_preset.created/updated/deleted` | Preset CRUD | preset |
| `media_settings.updated` | Settings change | `changes` (secrets omitted) |
| `media.quota_threshold_reached` | 80 % / 100 % of a media entitlement | `{ meter, percent, used, limit }` |

Consumers: webhooks (all), F22 search (asset metadata changes affecting product image fields), F07 (on `asset.file_replaced`/`asset.updated` re-index product images & bump storefront caches), F21 (SEO audit missing alt), F25 notifications.

### 10.2 Consumed

| Event | Action |
|---|---|
| `product.deleted`, `category.deleted`, `collection.deleted`, `brand.deleted`, `page.deleted`, … (any registered usage entity `*.deleted` hard delete/purge) | Safety net: `asset_usage.remove_entity` if owner did not already (idempotent) |
| `app.uninstalled` (F04) | Clear `media_settings.ai_alt_app_id` if it matches; expire pending `app_result` sessions of that app |
| `environment.cloned` (F02) | Copy-on-write asset storage refs (BR-F09-40) |
| `subscription.plan_changed` (F03) | Re-evaluate limits (max file size, ladder caps); no retroactive deletion |

---

## 11. Permissions

| Code | Grants | Default roles |
|---|---|---|
| `assets:read` | View library, metadata, usages, versions, public URLs, presets, settings (masked), usage summary | All store roles incl. Read-only |
| `assets:write` | Upload, URL/ZIP import, edit metadata/translations/focal point/tags, folders create/update/move, replace file, revert version, captions, posters, run app actions, accept AI suggestions | Store admin, Catalog manager, Marketing manager |
| `assets:delete` | Trash, restore, purge, delete folders, empty trash (also requires Store admin role) | Store admin, Catalog manager |
| `assets:read_private` | Generate signed URLs for private assets, download private originals, include private files in ZIP downloads | Store admin, Order manager (invoices/labels), Customer support |
| `assets:settings` | Media settings, signing secret / path token rotation, presets CRUD, custom media domain binding | Store admin, Developer (org role with env access) |

Notes: Channel-restricted staff (F02) are not restricted for assets (assets are not channel-scoped). Apps need `assets:write` to write back action results; the storefront upload flow uses no admin permission (separate rate-limited path).


---

## 12. Dashboard UI

Navigation (F25): **Store dashboard → Content → Media library** (`/media`), **Settings → Media** (`/settings/media`), **Settings → Media → Image presets** (`/settings/media/presets`). The global **Upload queue** panel is available from the header on every screen.

### 12.1 Media library (`/media`)

**Layout:** three panes — left **folder tree** (collapsible, 260 px), center **asset browser**, right **detail drawer** (opens on single selection, 420 px). Top bar: search box, view toggle (Grid / List), sort selector, filter button with active-filter chips, saved views menu (F25 `saved_view`), primary button **Upload** (split button: *Upload files*, *Upload folder*, *Import from URLs*, *Import ZIP*, *Add YouTube/Vimeo video*, *Create 360° spin*), **Usage meter** pill ("12.4 GB of 50 GB") linking to settings.

**Folder tree:**
- Root "All media" (no folder filter), "Unfiled" (folder_id null), user folders (name + count), "System" group (Imports, Exports, Invoices, Labels, Reviews, App uploads, Digital products) shown with lock icon, **Trash** (count).
- Context menu per folder: New subfolder, Rename (inline), Move… (folder picker modal), Color, Set default visibility, Delete… (modal with mode radio: *Move contents to parent* / *Move contents to trash*), Download as ZIP.
- Drag & drop: assets onto folder = move; folder onto folder = move (cycle prevented; invalid targets dimmed).
- Validation: name required; "A folder with this name already exists here"; "Folders can be nested at most 8 levels deep".

**Grid view:** cards 160/220/300 px (density toggle). Card: thumbnail (`p_admin_grid`, blurhash placeholder while loading), kind badge (video duration `1:24`, 3D cube icon, 360 icon, PDF page count, YouTube/Vimeo logo), status overlay (`Processing 45 %` progress ring, `Failed` red, `Quarantined` red shield), warning badges (missing alt, license expiring, private — rendered as icons), filename (truncated), dimensions. Hover: checkbox, quick actions (Copy URL, Open, Download).

**List view columns** (column picker; default bold):

| Column | Sortable | Notes |
|---|---|---|
| **Preview** | — | 48 px thumbnail |
| **Name** | ✔ | + original filename secondary line |
| **Kind** | — | icon + label |
| **Dimensions / duration** | ✔ (width) | `4032×3024`, `1:24`, `12 pages` |
| **Size** | ✔ | human bytes |
| **Folder** | — | path, click to navigate |
| **Tags** | — | chips (max 3 + "+n") |
| **Alt text** | — | text or "Missing" warning |
| **Used in** | ✔ (usage_count) | count; click opens usages tab |
| **Visibility** | — | Public / Private |
| **Status** | — | Ready / Processing / Failed / Quarantined |
| License | ✔ (expiry) | status + date |
| Uploaded | ✔ | relative time + uploader avatar |
| Updated | ✔ | |
| External reference | — | |

**Filters panel** (each maps to §9.2.1): Kind (multi), Status, Visibility, Folder (+ include subfolders toggle), Tags (all/any/none), Orientation, Min width / min height (number inputs), File size range (slider with presets: < 500 KB, < 2 MB, > 5 MB, > 20 MB), Duration range, Format/MIME, Has transparency, Source, Uploaded date range (date range picker), Uploaded by (member picker), Usage (Used / Unused / Used by entity type), Alt text (Missing in default locale / Missing in locale …), License status, License type, Duplicates only, Metadata key=value. Preset quick filters (chips under search): **Missing alt**, **Unused**, **Large images (> 5 MB)**, **Expiring licenses**, **Failed**, **Videos**, **Recently uploaded**.

**Search:** full-text across name, filename, alt/title/caption (all locales), tags, AI labels, PDF text; supports `tag:ss27`, `kind:video`, `folder:"Products/Suits"`, `ext:png` tokens; results sorted by relevance when a query is present.

**Bulk actions** (selection bar appears with count; "Select all N matching" link → switches to filter-based selection, executed via F23 bulk job when > 100):
- Move to folder…
- Add tags… / Remove tags… (tag input with autocomplete)
- Set visibility (Public / Private) — confirmation listing usages that block making private assets public
- Set license… (modal: type, credit, holder, URL, expiry)
- Generate alt text (AI) → opens **Alt text review** modal
- Translate alt texts… (machine translation via F05 `translation_job`)
- Run app action ▸ (submenu listing app actions applicable to all selected kinds)
- Download (ZIP)
- Export metadata (CSV via F23 export of `asset` entity)
- Reprocess
- Delete… (modal, see 12.6)

**Empty states:**
- Library empty: illustration + "Upload your first media" + drop zone covering the browser + secondary "Import from URLs" / "Import ZIP" + link to API docs.
- Folder empty: "This folder is empty. Drop files here or move assets into it."
- No results: "No media matches your filters" + "Clear filters".
- Trash empty: "Trash is empty. Deleted media stays here for {N} days."

**Drag-and-drop:** dropping files anywhere on the library uploads into the current folder; dropping a directory preserves its structure (subfolders created). Paste (Cmd/Ctrl+V) of an image from clipboard uploads it; pasting a URL offers "Import from URL".

**Keyboard:** `/` focus search, `u` upload, arrows move selection, `space` quick-look (full-screen preview), `enter` open detail page, `cmd+a` select all on page, `del` delete, `t` add tags, `m` move.

### 12.2 Asset detail (`/media/{id}` full page; drawer shows a condensed version)

Header: breadcrumb (folder path), name (inline editable), kind/status badges, actions: **Copy URL** (dropdown: Original, Preset ▸ list, Custom transform…, Signed URL… for private), **Download** (original / current version / specific version), **Replace file**, **Run app action ▸**, **More ▸** (Reprocess, Move, Duplicate as new asset, Delete).

**Tabs:**

1. **Preview & edit** (left: viewer; right: form)
   - *Image viewer:* zoom/pan, checkerboard for alpha, **focal point editor** (click sets point; crosshair draggable; "Reset to center"), **crop preview strip** showing how presets render (1:1, 4:5, 16:9, 16:7, OG 1200×630) live with current focal point, **Rotate** buttons (90° steps), **Default crop** tool (rectangle with aspect presets; Save/Clear).
   - *Video viewer:* HLS player with quality selector & captions menu, ladder status table (rung, resolution, bitrate, status), **Poster** panel (Auto / Pick frame from timeline scrubber / Upload custom image via asset picker), **Loop clip** panel (enable toggle, start time + duration slider 1–10 s, preview loop), **Captions** panel (table locale/kind/label/default/outdated badge, Upload VTT/SRT button, Generate captions ▸ app action, delete).
   - *3D viewer:* orbit viewer (glb_optimized), "View in AR" QR code (links to a signed preview page), validation summary (errors/warnings expandable), triangles/textures stats, AR settings (placement floor/wall, allow scaling), camera orbit picker (rotate then "Use current view as default/poster").
   - *Spin viewer:* drag-to-rotate, frame strip (reorder via drag & drop → re-sequences renditions), settings (autoplay, speed ms, direction, initial frame — "Use current frame").
   - *External video:* embedded player, provider info, status (Available/Unavailable with "Check now"), player options (start time, controls, autoplay muted).
   - *Document:* PDF viewer (first pages previews + "Open full"), page count, extracted text preview (collapsed).
   - **Form fields** (right):

     | Field | Editor | Validation |
     |---|---|---|
     | Name | text | required, ≤ 255 |
     | SEO filename | text (slug) with auto-sync toggle | slug pattern, ≤ 120 |
     | Alt text | textarea with char counter (recommended ≤ 125) + **Suggest (AI)** button (shows suggestion inline with Accept / Edit / Dismiss) + "Decorative image" checkbox (sets empty alt) | ≤ 512 |
     | Title | text | ≤ 255 |
     | Caption | textarea | ≤ 1 000 |
     | Description | textarea | ≤ 5 000 |
     | Tags | tag input with autocomplete | ≤ 50, each ≤ 64 |
     | Folder | folder picker | |
     | Visibility | segmented Public / Private | blocked message lists private-context usages |
     | External reference | text | unique |
     | Metadata / Private metadata | key-value editor (F25 component) | 01 §4 limits |
   - Read-only info panel: kind, MIME, original filename, size, dimensions, color space, dominant colors (swatches with hex, click-to-copy), blurhash preview, uploaded by/at, source (with URL), checksum (copy), EXIF summary (camera, lens, settings, taken at), "GPS removed" note.

2. **Translations** — table per enabled locale: alt, title, caption, status (draft/published), translated by, **Outdated** badge when `source_hash` mismatch; row editor; "Machine-translate missing" button.

3. **Usage** — table: entity type icon, entity name (link), field, locale, storefront-visible flag; filters by entity type; header text "Used in 4 places". Empty: "Not used anywhere — safe to delete."

4. **Versions** — list: version #, thumbnail, size, dimensions, uploaded by/at, change note, current badge, purge date; actions: Download, Compare (side-by-side slider for images), Revert to this version (confirm modal: "All usages will show this version. CDN caches will be refreshed.").

5. **Renditions** (advanced; collapsed by default for non-video) — table: role, label, format, dimensions, bitrate, size, status, created; actions: Copy URL, Regenerate (single), view error.

6. **Rights** — License type select, Credit, Copyright holder, License URL, Expiry date picker (shows "Expires in 23 days" badge), Rights notes textarea; banner when expired and delivery blocked.

7. **Activity** — audit entries for this asset (F02 `audit_log_entry` filtered by subject) + processing log (steps with timestamps, failures with codes).

**Processing/failed states:** banner "Processing… (transcoding 720p, 2 of 5 renditions)" with live progress (polls `asset.get` every 3 s or subscribes to dashboard live events); failed banner shows `failure_message` + **Retry** + **Replace file**.

### 12.3 Upload flows

**Upload modal (files / folder):** drop zone + file picker; per-file pre-check (type/size) with inline errors ("HEIC images are supported", "This file is 6.2 GB; the maximum for video is 5 GB"); destination folder picker; visibility; tags to apply to all; "Apply alt text later" note; **Duplicate handling** (when `dedupe_mode=warn`): client computes SHA-256 for files ≤ 500 MB before upload; on match shows row-level choice *Use existing* / *Upload anyway* (+ "Apply to all duplicates").

**Upload queue panel** (header tray, persists across navigation): rows per file with progress bar, speed, ETA, state (Queued, Uploading, Processing, Ready, Failed, Paused), actions Pause/Resume (multipart), Cancel, Retry; summary "37 of 200 uploaded"; concurrency 4 files, 4 parts per multipart file; on browser close warning if uploads pending; resume after reload for multipart (re-select file prompt).

**Import from URLs modal:** textarea (one URL per line, ≤ 100; or CSV paste with `url,name,alt,tags`), destination folder, visibility, on duplicate (reuse/create); results table with per-URL status; YouTube/Vimeo URLs auto-detected (shown as "External video").

**Import ZIP modal:** file input (multipart), options: Preserve folder structure (on), Skip hidden files (on), Treat as 360° spin (off; when on: frames per row auto-detected, rows from subfolders), Apply manifest.csv if present (on; link to format doc); progress with entries count; result summary with downloadable error list.

**Create 360° spin modal:** select ≥ 8 images (upload or from library), natural-sort ordering preview with drag reorder, rows input, name, then creates a `spin_360` asset (images from library are copied as frames; originals untouched).

**Replace file modal:** file drop/URL; warns if kind differs ("You can only replace an image with another image"); shows dimensions diff ("New image is 3000×2000 — previously 4032×3024; focal point is preserved"); change note; "Previous version kept for {N} days".

**Implementation note (F09.13).** The upload queue is a plain external store (`apps/admin/src/shared/uploads`, read with `useSyncExternalStore`) mounted once in the store shell, so the library and the asset picker (F09.14) share one queue; it is not a Zustand store. Built in F09.13: library (tree with drag-to-folder, grid/list, quick filters Missing alt/Unused/Processing/Failed, kind, sort, search, bulk move/tags/visibility/delete, trash with restore and empty), the drawer and full detail page (preview with focal point and crop previews, metadata form with optimistic locking, translations, usage, versions with revert, rights), upload modal with pre-checks and dedupe choices, the queue panel (pause/resume/cancel/retry, close warning), replace-file modal, single and bulk delete flows. Deferred to follow-ups: the ZIP and 360° spin modals (the URL import modal arrived with F09.8), saved views and the full filter panel, grid density, the storage usage meter, renditions and activity tabs, per-kind preview editors beyond images, copy-URL, multipart resume after reload, and the AI alt text modal (§12.4).

### 12.4 Alt text review modal (AI)

Table of selected images (thumbnail, current alt, suggestion editable textarea, confidence bar, context e.g. "Used in: Navy wool suit"), row checkboxes, locale selector, buttons **Accept selected**, **Accept all ≥ 0.8 confidence**, **Regenerate**, **Cancel**. Requires an alt-text provider app; otherwise empty state "Install an AI media app to suggest alt texts" + link to app catalog (F24).

### 12.5 Asset picker component (shared; F25 component registry name `AssetPicker`)

Used by F05 (logo), F06 (file/swatch attribute values), F07 (product/variant media, digital content), F08 (category/collection/brand images), F14 (n/a admin), F19 (email/push editor), F20 (reward image), F21 (rich-text image/video/gallery blocks, menu icon, SEO OG image), F23 (import file selection).

**Props (contract):**

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `accept_kinds` | kind[] | all | Restrict selectable kinds |
| `accept_mime` | string[] | — | Further restrict (e.g. `["application/pdf"]`) |
| `multiple` | bool | false | |
| `min` / `max` | int | 0 / 1 or 250 | Selection count bounds |
| `min_width` / `min_height` | int | — | Disable assets smaller (tooltip "Too small: needs ≥ 1200 px") |
| `aspect_hint` | `W:H` | — | Shows crop preview overlay |
| `visibility` | `public\|private\|any` | `public` | Private-only for digital content |
| `require_alt` | bool | false | After selection, prompts for alt on images missing it |
| `default_folder_id` | id | last used | |
| `allow_upload` | bool | true | |
| `context` | `{entity_type, entity_id?, field, locale?}` | — | Shown in alt suggestion context; does **not** write usage (owner module does on save) |
| `initial_selection` | asset ids | [] | Pre-checked, ordered |

**UI:** modal (90 % viewport). Tabs: **Library** (folder tree + grid + search + filters subset: kind, tags, orientation, unused, recent), **Upload** (drop zone; uploads land in `default_folder_id`; uploaded assets auto-selected, selectable while processing), **From URL** (single URL or YouTube/Vimeo), **Recent** (last 50 assets the user uploaded or picked). Bottom **selection tray**: ordered thumbnails (drag to reorder), remove ×, count "3 / 10"; buttons **Cancel** / **Insert (n)**. Disabled assets show reason tooltip (wrong kind, private, too small, failed). Returns `[{asset_id, order}]` plus resolved preview URLs.

**Implementation note (F09.14).** `apps/admin/src/shared/inputs/asset-picker.tsx` takes the props above in camelCase (`acceptKinds`, `acceptMime`, `minWidth`, `minHeight`, `min`, `max`, `visibility`, `defaultFolderId`, `allowUpload`, `initialSelection`) and returns the chosen `Asset` objects in tray order (the host maps them to `{asset_id, order}`; thumbnails come from `asset.preview_urls`). **Recent** reads the F25 preference `media.picker_recent` (asset ids, newest first, 50 at most; written on Insert) and loads them with `asset.list` `ids`. Uploads go through the dashboard's shared upload queue. Deferred: the **From URL** tab (with F09.8), the tags and orientation filters, `aspect_hint` crop overlay, `require_alt` prompt and `context`.

### 12.6 Delete flows

- **Delete modal (single):** if unused: "Move '{name}' to trash? It can be restored for {N} days." [Move to trash]. If used: table of usages (first 20 + "and n more") with radio *Keep and cancel* (default when policy=block) / *Remove from all places and delete* (disabled with explanation if any non-detachable usage, e.g. "Used by a published email template version — replace the image there first"). Button text: "Remove from 4 places and delete".
- **Bulk delete:** summary "12 unused will be moved to trash; 3 are in use" + same radio for in-use ones.
- **Trash view:** list with Deleted at, Deleted by, Purge on; actions Restore, Delete permanently (confirm: "This cannot be undone"), Empty trash (Store admin).

### 12.7 Media settings (`/settings/media`)

Sections (form, Save bar):
1. **Storage & usage** — usage bars (storage, transcode minutes, transform requests, egress) with plan limits and "Upgrade plan" link (F03); breakdown by kind (donut), originals vs versions vs renditions vs trash.
2. **Uploads** — allowed file types per kind (checkbox matrix), max size per kind (number + unit, capped by plan with hint "Your plan allows up to 2 GB"), max image megapixels, default visibility, duplicate handling (Off / Warn / Reuse existing), storefront uploads (enable, max size, per-customer daily limit).
3. **Privacy & security** — strip metadata (toggle), always remove GPS (locked on, info), retained EXIF fields (multi-select), virus scanning (All / Non-images / Off — Off disabled in production), SVG handling (Sanitize / Rasterize only / Reject), hotlink protection (allowed referrer hosts list).
4. **Delivery** — custom media domain (select verified F02 `environment_domain` of type media or "Add domain" link), URL signing mode (Off / Presets & standard sizes unsigned / Always require signatures) with explanation, allowed widths (tag-style number list), max output dimension, default quality (slider), automatic format (toggle), private URL default TTL, **Rotate signing secret** (danger button → modal with grace period), **Rotate URL token** (danger; explains 7-day redirect).
5. **Video** — ladder profile (Economy / Standard / Premium with table preview; Premium disabled if plan lacks), formats (HLS, DASH, MP4), max duration, loop clip defaults (enable, duration, height).
6. **Lifecycle** — delete policy default (Block / Detach), trash retention days, version retention days.
7. **Rights** — license warning days, on expiry (Warn only / Block delivery).
8. **AI** — alt text mode (Off / Suggest / Auto-fill empty), provider app (select from installed apps declaring `alt_text_provider`), list of installed media actions (read-only, link to app).

Validation messages: "Must be between 1 and 90 days", "Exceeds your plan limit of 2 GB", "Virus scanning cannot be disabled in production environments", "Select a verified media domain".

**Implementation note (2026-12-24).** The page uses the settings layout of the design README §4a. Image presets are a tab next to it and a full-size table.

### 12.8 Image presets (`/settings/media/presets`)

List: name, slug (`p_card_480` copy chip), params summary (`480×480 cover focal auto`), pregenerate badge, system badge, updated. Actions: New preset, Edit, Duplicate, Delete (non-system).
Editor (split view): left form — Name, Slug (immutable for system), Width, Height, Aspect ratio (select + custom), Fit (select with diagrams), Gravity (select; "Focal point" default), Format (Auto / AVIF / WebP / JPEG / PNG), Quality (Auto / Auto high / Auto low / custom slider), DPR overrides allowed (checkbox list of keys), Background color (color picker), Blur, Sharpen, srcset widths (number tags), Pregenerate on upload (toggle; counter "3 of 10 used"), Applies to (kinds). Right: live preview against a chosen sample asset (asset picker) at 1× and 2× with output size/bytes, plus the resulting URL. Validation: "Slug may contain lowercase letters, digits and underscores (2–48)", "Width or height is required for fit = cover", "Maximum 10 pregenerated presets".

**Implementation note (F09.15).** `/settings/media` (`apps/admin/src/features/media/pages/media-settings-page.tsx`) has the Uploads, Privacy & security, Delivery (with both rotations behind a confirmation), Video, Lifecycle, Rights and AI sections; it is read-only without `assets:settings` and sends only the fields that changed, with `expected_version`. Deferred: Storage & usage (needs F09.11 metering), the custom media domain (F02), the allowed-types checkbox matrix (the API takes `allowed_mime_types`), loop clip defaults, storefront uploads, the provider app select and media actions list (F09.12) and plan-limit hints (F03); quality is a number field, not a slider. `/settings/media/presets` lists the presets with the pre-generation counter and has the editor (name, slug, width, height, fit, gravity, format, quality, srcset widths, pre-generate) with a preview against a sample picked with the asset picker (`image_transform_preset.preview`, one size). Deferred in the editor: aspect ratio, DPR overrides, background colour, blur, sharpen, applies-to and the 2× preview. Navigation: Settings → Media and Settings → Image presets (F25).

### 12.9 Notifications (F25 staff_notification)
- "Video '{name}' is ready" (uploader), "Processing failed for '{name}'" (uploader), "'{name}' was quarantined (malware detected)" (uploader + admins), "{n} assets' licenses expire within 30 days" (weekly), "Media storage at 80 % / 100 %" (admins), "App action '{label}' finished/failed for {n} assets".

---

## 13. Edge cases & failure modes

| Case | Behavior |
|---|---|
| Client declares 10 MB, uploads 12 MB via direct PUT | Storage rejects (content-length condition); if bypassed, `complete` fails `UPLOAD_SIZE_MISMATCH`, staging deleted |
| Multipart part uploaded twice with different content | Last ETag reported wins; completion uses reported ETags; mismatch with store ⇒ `UPLOAD_INCOMPLETE` listing parts to re-upload |
| Network drop at 80 % of a 4 GB video | Dashboard resumes: queries uploaded parts, uploads missing parts only |
| Session expires mid-upload (> 7 days multipart) | Status `expired`, provisional asset hard-deleted if it never had a version (no usages possible); user must restart |
| HEIC from iPhone with rotation | Auto-oriented; served `f_auto` as AVIF/WebP/JPEG; `f=original` serves JPEG conversion (BR); original HEIC downloadable via Download original |
| CMYK JPEG / 16-bit PNG / wide-gamut P3 | Transforms convert to sRGB 8-bit; P3 preserved only with `meta_keep` signed + `f=avif/png` (ICC embedded) |
| Animated GIF 40 MB | Allowed (≤ 50 MB); `f_auto` → animated WebP/AVIF; oversized animation (BR-F09-54) → first frame + header `X-Animation-Dropped: 1` |
| SVG with embedded script | Sanitized (scripts removed); report in `media_details.svg_sanitized = {"removed":["script","onload"]}`; policy reject → `SVG_UNSAFE` |
| Polyglot file (JPEG+ZIP) | Sniffed as JPEG; decoder re-encodes for transforms; original served with `X-Content-Type-Options: nosniff` and `Content-Disposition: inline; filename=…` for images, `attachment` for `other`/documents except PDF |
| PDF with JavaScript | Ready, flagged `has_javascript`; served with `Content-Disposition: attachment` unless `media_settings` override (not in v1) |
| Encrypted PDF | No preview/text; UI shows lock icon |
| Video without audio | `has_audio_track=false`; loop clip identical pipeline; no audio stream in HLS |
| Vertical (9:16) video | Ladder by short side → 1080×1920 for "1080p" rung |
| Transcode quota exhausted | Deferred (BR-F09-44); poster and metadata still produced so the asset is visible in the library with "Waiting for transcoding quota" status (asset status `processing`) |
| GLB with external texture URIs | Rejected `MODEL_EXTERNAL_RESOURCES` (only embedded or ZIP-packaged resources allowed) |
| USDZ conversion fails | Asset ready with warning; storefront `usdz_url = null`; UI badge "iOS AR unavailable" |
| YouTube video made private later | Weekly check → `external_status=unavailable`; `asset.updated` → F21 SEO audit flags; storefront still returns asset with `status` field so renderer can hide |
| Asset replaced while a CDN edge still serves r2 | URLs now contain r3; r2 requests 301 → r3; purge completes ≤ 60 s anyway |
| Two editors change focal point concurrently | `expected_version` → second gets `CONFLICT`; UI reloads and reapplies |
| Asset referenced by a module that does not call `sync` correctly | Nightly reconciliation fixes counts; delete safety checks re-verify via owner `list_asset_refs(asset)` before purge (purge guard) |
| Detach partially fails (one product locked/conflict) | Job retries 3×; then `DETACH_INCOMPLETE`; asset stays (not trashed) with remaining usages listed; user retries |
| Delete folder containing 50 000 assets with trash_contents | Runs as F23 bulk job; UI shows progress; folder removed at end |
| Private asset requested via public path | `404` (does not reveal existence) |
| Signed URL with expired `exp` | `403` `X-Error-Code: URL_EXPIRED` |
| Signing secret rotated | Old signatures valid until `previous_secret_expires_at`, then `403` |
| Hotlinked image from unknown referrer, protection on | `403` for unsigned; empty `Referer` allowed (privacy browsers) |
| Environment cloned (prod → staging) | Assets visible in staging with same IDs? **No** — new IDs per clone (F02 clone maps IDs); storage objects shared copy-on-write |
| ZIP with 10 001 entries | Rejected `ZIP_TOO_MANY_ENTRIES` before extraction |
| URL import returns HTML (login page) | Sniffed `text/html` → `FORBIDDEN_FILE_TYPE` with hint "The URL returned a web page, not a file" |
| Duplicate upload while dedupe=reuse and user wanted a separate copy | `asset.duplicate` op creates a new asset sharing storage (copy-on-write) with independent metadata |
| License expired on an image used as product main image with block_delivery | Storefront omits it; F07 falls back to next media as thumbnail; SEO audit (F21) flags |
| Storage quota exceeded on hard-cap plan | New sessions rejected `QUOTA_EXCEEDED`; replacements also rejected; deletions/purges always allowed |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Upload throughput | Direct-to-storage; API servers never proxy bytes (except `upload_inline` ≤ 10 MiB). Dashboard sustains 200 parallel-queued images with 4 concurrent uploads |
| Processing latency | Image (≤ 24 MP) `ready` p95 < 5 s after completion; PDF < 15 s; video fast-start p95 < 2× real-time for 1080p sources ≤ 10 min (e.g. 2 min video → < 4 min to ready); 3D < 2 min for ≤ 50 MB |
| Transform latency | Cache hit (CDN) p95 < 50 ms TTFB; cache miss p95 < 800 ms for ≤ 12 MP source, < 2 s for ≤ 50 MP; AVIF fallback rule §8.3.3 |
| Availability | Delivery edge 99.95 %; transform origin 99.9 %; upload API 99.9 % |
| Scale | ≤ 500 000 assets/env (default), ≤ 10 000 renditions per video asset (segments not rows — HLS segments are objects, not `asset_rendition` rows) |
| Storage durability | Object store ≥ 11 nines; originals versioned; quarantine bucket isolated (no public access, separate KMS key) |
| Region | All objects stored in the environment's region (01 T-4); CDN caches globally (public only) |
| Security | Pre-signed URLs scoped to single key and size; SSRF guard for URL import; strict MIME sniffing; `X-Content-Type-Options: nosniff` everywhere; SVG CSP sandbox; signing secrets in KMS; private assets `no-store`; audit log for signed URL generation of private assets (actor, asset, ttl) |
| Privacy | GPS always stripped by default; EXIF retained subset only; customer-uploaded media (reviews) erased on GDPR erasure (F14 calls `asset.delete(on_usage=detach)` + immediate purge) |
| Retention | Trash 30 d (1–90); old versions 30 d (0–365); quarantine 30 d; expired upload sessions purged 1 h after expiry; transform cache LRU 30 d; app_result sessions 30 d metadata |
| Rate limits | Admin upload sessions: 600/min per env; URL import: 100 URLs/call, 5 000 queued per env; Storefront `media.srcset`: 600/min per key; storefront uploads: per customer `per_customer_per_day`, per IP 50/day |
| Concurrency | Pipeline workers autoscale; per-env fair share (max 20 concurrent image jobs, 4 concurrent video transcodes per env; enterprise configurable) |
| Observability | Metrics: pipeline step durations/failures by kind, transform cache hit ratio (target > 95 %), egress per env, signature failures, SSRF blocks; traces linked by `correlation_id` from upload to ready |
| Accessibility | Picker & library fully keyboard operable; alt text prompts; WCAG 2.2 AA |

---

## 15. Acceptance criteria

- **AC-F09-01** Given a user with `assets:write`, when they create a direct upload session for a 3 MB JPEG and PUT the file and call complete, then within 5 s the asset is `ready` with width/height, blurhash, LQIP, dominant colors, `scan_status=clean`, and `asset.created` then `asset.ready` events were emitted.
- **AC-F09-02** Given a JPEG containing GPS EXIF, when processed, then the downloadable original contains no GPS IFD and `asset.exif` contains only retained fields.
- **AC-F09-03** Given a 4.5 GB MOV, when uploaded via multipart with 100 MiB parts and the browser is reloaded at 60 %, then re-selecting the file resumes from the uploaded parts and completes without re-uploading them.
- **AC-F09-04** Given a 6 GB video, when creating a session, then `FILE_TOO_LARGE` is returned with `details.max_bytes = 5368709120`.
- **AC-F09-05** Given `dedupe_mode=reuse` and an existing ready asset with SHA-256 X, when uploading a file with the same checksum, then no new asset is created and the session returns `dedupe_result.action=reused` with the existing asset id.
- **AC-F09-06** Given a file named `photo.jpg` that is actually a Windows executable, when uploaded, then the session fails with `FORBIDDEN_FILE_TYPE` and no asset becomes deliverable.
- **AC-F09-07** Given an EICAR test file, when uploaded, then the asset becomes `quarantined`, `asset.quarantined` is emitted, the file is not retrievable via any URL, and the uploader receives a notification.
- **AC-F09-08** Given a ready image 4000×3000 with focal point (0.8, 0.2), when requesting `w_400,h_400,fit_cover,g_focal`, then the output is 400×400 and the crop window is positioned so the focal point is as near the center as bounds allow (right/top region).
- **AC-F09-09** Given a request with `Accept: image/avif,image/webp,*/*` and `f_auto`, then the response is AVIF with `Vary: Accept`; with `Accept: image/webp` it is WebP; with `Accept: */*` it is JPEG (or PNG if alpha).
- **AC-F09-10** Given `signing_mode=presets_unsigned`, when requesting unsigned `w_777`, then `403 SIGNATURE_REQUIRED`; `w_768` succeeds; `p_card_480,dpr_2` succeeds; a signed `w_777` succeeds.
- **AC-F09-11** Given a 1000 px wide source, when requesting `w_2000` without `upscale`, then the output width is 1000.
- **AC-F09-12** Given an asset used by 2 products, when `asset.delete` with `on_usage=block`, then `DEPENDENCY` is returned with both usages; with `on_usage=detach`, then both `product_media` rows are removed by F07, `usage_count` becomes 0, and the asset is in trash.
- **AC-F09-13** Given an asset used in a `digital_content`, when deleting with `detach`, then the operation fails `DETACH_INCOMPLETE` listing the non-detachable usage.
- **AC-F09-14** Given an image used on a product, when the file is replaced, then the asset ID is unchanged, `version_number` and `delivery_rev` increment, the product's storefront URLs contain the new `r`, old `r` URLs 301 to the new one, and `asset.file_replaced` is emitted.
- **AC-F09-15** Given a replaced asset, when reverting to version 1 within retention, then version 1 becomes current and `delivery_rev` increments again.
- **AC-F09-16** Given a private asset, when requesting its public URL, then `404`; when generating `asset.signed_url` with ttl 300 by a user with `assets:read_private`, then the URL works for 300 s and returns `Cache-Control: private, no-store`; after expiry `403 URL_EXPIRED`.
- **AC-F09-17** Given a private asset, when F07 tries to add it as product gallery media, then `asset_usage.sync` raises `ASSET_PRIVATE`.
- **AC-F09-18** Given a 1080p 3-min video with the `standard` profile, when processed, then HLS master lists rungs 240p–1080p, DASH manifest exists, MP4 fallback is 720p, poster is chosen per §8.6.3, sprite VTT covers the full duration, a 5 s muted loop clip exists, and `asset.ready` was emitted after fast-start (before all rungs finished).
- **AC-F09-19** Given an uploaded SRT caption for locale `pl`, when processed, then a VTT `caption` rendition exists and the HLS master includes a SUBTITLES media entry for `pl`.
- **AC-F09-20** Given a valid GLB, when processed, then optimized GLB, USDZ and poster renditions exist and `model.ar.ios_usdz_rendition_id` is set; given a GLB with validator errors, then status `failed` with `MODEL_INVALID` and the validation report is downloadable.
- **AC-F09-21** Given a ZIP with 36 images and `spin_360=true`, then one `spin_360` asset with 36 `spin_frame` renditions ordered by natural filename sort is created.
- **AC-F09-22** Given a ZIP with folders `Suits/Navy/1.jpg` and `preserve_folders=true`, then folders `Suits` → `Navy` are created under the target folder and the asset is placed in `Navy`.
- **AC-F09-23** Given a YouTube URL, when imported, then an `external_video` asset with provider `youtube`, privacy-enhanced embed URL, and a poster rendition is created; importing the same video again returns the same asset.
- **AC-F09-24** Given a URL resolving to `169.254.169.254`, when imported, then `URL_NOT_ALLOWED`.
- **AC-F09-25** Given `license_expires_on` = today + 10 and warning days 30, when the daily job runs, then `license_status=expiring` and `asset.license_expiring` is emitted once; given `block_delivery` and the date passes, then the public URL returns `451` and storefront media lists omit the asset.
- **AC-F09-26** Given an alt-text provider app and an image without alt, when `asset.suggest_alt` is called, then `ai_alt_suggestion` is stored and `alt` remains null until accepted; when accepted, `alt_source=ai`.
- **AC-F09-27** Given the app action `remove_background` with output `new_version`, when the app uploads the result, then the asset gets a new version with change note "Remove background by {app}" and `asset.file_replaced` is emitted.
- **AC-F09-28** Given `media.srcset` for a 1500 px image with preset `pdp_main`, then entries are `[480,640,768,960,1200,1500]` (intrinsic appended), each URL unsigned and valid, with placeholder data.
- **AC-F09-29** Given storage at 95 % of a hard-cap quota, when a session declares bytes exceeding the remainder, then `QUOTA_EXCEEDED`; at crossing 80 % a `media.quota_threshold_reached` event fired once.
- **AC-F09-30** Given an asset in trash for 30 days with zero usages, when the purge job runs, then storage objects and rows are removed, the CDN is purged and `asset.purged` is emitted.
- **AC-F09-31** Given a folder at depth 7, when creating a subfolder, then `FOLDER_DEPTH_EXCEEDED`.
- **AC-F09-32** Given translations for `pl` with alt set, when the default alt changes, then the `pl` translation shows **Outdated** in UI (source_hash mismatch).
- **AC-F09-33** Given a storefront request for a product image in locale `pl` without `pl` alt translation, then alt falls back to the default-locale alt.
- **AC-F09-34** Given a preset's params are changed, then CDN entries tagged `itp_<id>` are purged within 60 s and subsequent requests render with new params.
- **AC-F09-35** Given an MCP session for a user without `assets:delete`, when calling `asset_delete`, then `PERMISSION_DENIED`.

---

## 16. Build slices

| Slice | Scope | Depends on | Deliverable / done when |
|---|---|---|---|
| **F09.1** Core data model & CRUD | Tables `asset`, `asset_version`, `asset_folder`, `asset_tag`, `asset_translation`, `media_settings` (seeded defaults, system folders); `asset.get/list/update/facets`, folder ops, tag ops, translations; search_text; events `asset.created/updated`, folder events; permissions | F02, F04 core, F05 locales | AC-F09-31, 32 |
| **F09.2** Upload sessions (direct, multipart, inline) | `upload_session` table & state machine, pre-signed URLs, multipart parts API, completion verification, size/quota checks (stub F03 entitlement client), expiry cleanup job | F09.1, F03 entitlements API | AC-F09-03, 04 |
| **F09.3** Common pipeline & image processing | Worker framework (steps, retries, `processing` jsonb), checksum/dedupe, MIME sniffing & allow-list, virus scan integration + quarantine, image metadata/EXIF/GPS strip, auto-orient, dominant colors, blurhash, LQIP, SVG sanitize, HEIC support; `asset.ready/processing_failed/quarantined` | F09.2 | AC-F09-01, 02, 05, 06, 07 |
| **F09.4** Image delivery & transform service | Edge/origin service: URL parsing, canonicalization, geometry (§8.3.2), format negotiation, signing & unsigned policy, transform cache, cache headers, surrogate keys & purge, `image_transform_preset` CRUD + seeds + pregeneration, `asset.transform_url/srcset`, Storefront `media.asset(s)/srcset` | F09.3 | AC-F09-08–11, 28, 34 |
| **F09.5** Usage index & safe delete | `asset_usage` table, `asset_usage.sync/remove_entity` contract library for other modules, usage registry, delete/restore/purge/trash, detach orchestration, purge job, reconciliation job, `asset.usages` | F09.1 | AC-F09-12, 13, 17, 30 |
| **F09.6** Versioning & replace | `asset.replace_file`, `asset.versions`, `asset.revert_version`, delivery_rev rules, old-rev 301, version retention purge | F09.4, F09.5 | AC-F09-14, 15 |
| **F09.7** Private assets & signed URLs | Visibility rules, private delivery path, `asset.signed_url`, signing secret rotation, path token rotation, hotlink protection, audit of private URL generation | F09.4 | AC-F09-16 |
| **F09.8** URL import, external video & ZIP import | SSRF-safe fetcher, `asset.import_from_url`, external video parsing/oEmbed/poster/weekly checks, ZIP extraction with guards, manifest.csv, folder preservation | F09.3 | AC-F09-22, 23, 24 |
| **F09.9** Video & audio pipeline | Probe, ladder transcode (CMAF HLS/DASH), MP4 fallback, fast-start, poster selection, sprites + VTT, loop clips, captions upload/convert, audio transcode & waveform, transcode metering & deferral | F09.3, F09.4 (rendition delivery) | AC-F09-18, 19 |
| **F09.10** 3D, spin & document pipelines | GLB validation/optimization, USDZ conversion, poster render, AR metadata; spin assembly & frame delivery; PDF preview & text extraction | F09.3, F09.8 (ZIP for spin) | AC-F09-20, 21 |
| **F09.11** Metering, quotas & licensing | Hourly storage metering, egress/transform counting from CDN logs, quota alerts, license job & block_delivery, `media.usage_summary` | F09.4, F03 | AC-F09-25, 29 |
| **F09.12** AI & app extension points | Manifest `media` section handling (with F04), `asset.suggest_alt_text` sync webhook, alt review flow, `asset.run_action` + `app_result` sessions, `asset.generate`, captions via app | F09.6, F04 apps | AC-F09-26, 27 |
| **F09.13** Media library UI | Library (tree, grid/list, filters, search, bulk actions, trash), asset detail tabs (preview editors per kind, focal point, translations, usage, versions, renditions, rights, activity), upload modal + queue (multipart resume), URL/ZIP/spin modals, delete flows | F09.1–F09.8, F25 shell | UI acceptance per §12 |
| **F09.14** Asset picker component | `AssetPicker` component per §12.5 + Recent tab, upload-in-picker | F09.13 (shared pieces) | Used by F07 product media slice |
| **F09.15** Settings & presets UI, MCP composites | `/settings/media`, `/settings/media/presets` editor with live preview, MCP composite tools `media_find_issues`, `media_attach_from_urls`, `media_generate_alt_texts` | F09.4, F09.7, F09.11, F09.12 | AC-F09-35 |

Parallelism: after F09.3, slices F09.4, F09.5, F09.8 can proceed in parallel; F09.9 and F09.10 in parallel after F09.4; UI slices can start against mocked APIs after F09.1.

---

## 17. Open questions

1. **NEW tables:** `asset_version` (prefix `asv`) and `media_settings` (1:1 env) are not in the registry — request registry addition. Alternative for `media_settings`: columns in F05 `store_settings` (rejected: F09 is self-contained Layer 1).
2. **`asset_tag` vocabulary:** defined here as free-text media tags independent of F08 `tag` (F09 must not depend on Layer 2). Should the dashboard unify them (shared tag autocomplete)? Proposal: keep separate in v1.
3. **Registry `asset.kind` enum** lists `image, video, audio, document, model_3d, other`; this spec adds `external_video` and `spin_360` — registry update needed.
4. **F03 meters/entitlements to add:** `media.video_transcode_minutes`, `media.transform_requests`, `media.egress_gb`, `media.max_file_size_mb`, `media.max_video_resolution`, `media.max_video_duration_s`, `media.max_assets`; registry lists only `storage GB`.
5. **F02 `environment_domain.type`** must include `media` for custom media domains.
6. **F07 `product_media.role`** values (gallery, thumbnail, hero, swatch, size_chart, video, model_3d) — should add `spin_360`, `external_video`, `document` roles, and the F07 storefront resolver must filter non-deliverable assets (BR-F09-71).
7. **Usage-maintenance contract**: all consuming modules must call `asset_usage.sync` in-transaction and implement `detach` + `list_asset_refs` handlers (§8.9). Confirm F19 published template versions are non-detachable (block delete).
8. **Storefront uploads** (review photos) require F14 to define the review-media flow and captcha/guest token; confirm.
9. Should old asset versions count fully against storage quota, or at a discount (infrequent storage class)? Current: full count.
10. AVIF animated output support depends on the image library; flag `avif_animation_supported_flag` default off in v1?
11. Should `license_expiry_action=block_delivery` also block usage in email sends (F19)? Proposal: yes, F19 checks deliverability at send time.
