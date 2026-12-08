// F09 media library, slice F09.7 (private assets & signed URLs): `asset.signed_url`,
// `media_settings.update` (every editable field since F09.15), `media_settings.rotate_signing_secret`, `media_settings.rotate_path_token` and the event
// `media_settings.updated`. Handlers: apps/api/src/media/private.handlers.ts. The private delivery
// path (`/{token}/x/…`) is part of the infrastructure route, apps/api/src/media/delivery.route.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ASSET_KINDS, ASSET_VISIBILITIES, MediaSettingsSchema } from './media.js';
import { registry } from './registry.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const MimeType = z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+*-]+$/);

/** §8.5.4 / BR-F09-10: a private URL lives at most seven days. */
export const MAX_SIGNED_URL_TTL_S = 604_800;

/** A host or `*.host` wildcard (BR-F09-56). */
export const HotlinkPattern = z
  .string()
  .min(1)
  .max(253)
  .regex(/^(\*\.)?(localhost|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/);

export const assetSignedUrl = registry.define({
  name: 'asset.signed_url',
  surface: 'admin',
  kind: 'read_action',
  title: 'Create a signed URL for an asset',
  summary:
    'Returns a signed delivery URL. A private asset needs `assets:read_private`; its URL carries an expiry (`ttl_s`, at most 7 days, default the environment’s `private_url_ttl_s`) and is served with `Cache-Control: private, no-store`. A public asset gets a URL with a signature and no expiry. `type` is `original`, `transform` (needs `transform`: `-`, `p_{slug}` or the ad-hoc grammar) or `rendition` (arrives with the video, audio and 3D pipelines). Each private URL generated is audited.',
  input: z.object({
    id: AssetRef,
    type: z.enum(['original', 'transform', 'rendition']),
    transform: z.string().min(1).max(512).optional(),
    rendition_path: z.string().min(1).max(512).optional(),
    ttl_s: z.number().int().min(1).max(MAX_SIGNED_URL_TTL_S).optional(),
    download: z.boolean().optional(),
    filename: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
      .optional(),
  }),
  output: z.object({ url: z.string(), expires_at: z.iso.datetime().nullable() }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/{id}/signed-url' },
});

export const mediaSettingsUpdate = registry.define({
  name: 'media_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update media settings',
  summary:
    'Changes the media settings of the environment (§5.10): uploads (allowed types and sizes per kind, megapixels, default visibility, dedupe), privacy (metadata stripping, retained EXIF fields, virus scanning, SVG policy, hotlink referrers as `shop.example.com` or `*.example.com`, `null` allows every referrer), delivery (signing mode, allowed widths, output limits, quality, automatic format, private URL TTL), video, lifecycle, rights and AI alt text. Only the fields sent change. Virus scanning cannot be turned off in a production environment.',
  input: z.object({
    signing_mode: z.enum(['off', 'presets_unsigned', 'required']).optional(),
    private_url_ttl_s: z.number().int().min(60).max(MAX_SIGNED_URL_TTL_S).optional(),
    hotlink_allowed_referrers: z.array(HotlinkPattern).max(50).nullable().optional(),
    allowed_widths: z.array(z.number().int().min(1).max(8192)).min(1).max(64).optional(),
    max_output_dimension: z.number().int().min(256).max(8192).optional(),
    default_quality: z.number().int().min(30).max(100).optional(),
    auto_format: z.boolean().optional(),
    allowed_mime_types: z.partialRecord(z.enum(ASSET_KINDS), z.array(MimeType).max(100)).optional(),
    max_bytes: z.partialRecord(z.enum(ASSET_KINDS), z.number().int().min(1)).optional(),
    max_image_megapixels: z.number().int().min(1).max(250).optional(),
    max_video_duration_s: z.number().int().min(1).max(86_400).optional(),
    default_visibility: z.enum(ASSET_VISIBILITIES).optional(),
    dedupe_mode: z.enum(['off', 'warn', 'reuse']).optional(),
    strip_metadata: z.boolean().optional(),
    retain_exif_fields: z.array(z.string().min(1).max(64)).max(50).optional(),
    virus_scan: z.enum(['all', 'non_images', 'off']).optional(),
    svg_policy: z.enum(['sanitize', 'rasterize_only', 'reject']).optional(),
    video_ladder_profile: z.enum(['economy', 'standard', 'premium']).optional(),
    video_formats: z
      .array(z.enum(['hls', 'dash', 'mp4']))
      .min(1)
      .optional(),
    delete_policy: z.enum(['block', 'detach']).optional(),
    trash_retention_days: z.number().int().min(1).max(90).optional(),
    version_retention_days: z.number().int().min(0).max(365).optional(),
    license_warning_days: z.number().int().min(1).max(180).optional(),
    license_expiry_action: z.enum(['warn', 'block_delivery']).optional(),
    ai_alt_text: z.enum(['off', 'suggest', 'auto_fill']).optional(),
    expected_version: z.number().int().optional(),
  }),
  output: MediaSettingsSchema,
  permissions: ['assets:settings'],
  http: { method: 'PATCH', path: '/media-settings' },
});

export const mediaSettingsRotateSigningSecret = registry.define({
  name: 'media_settings.rotate_signing_secret',
  surface: 'admin',
  kind: 'action',
  title: 'Rotate the media signing secret',
  summary:
    'Starts using a new signing key. URLs signed with the old key stay valid for `grace_hours` (1–168, default 24), then answer 403. Rotating again replaces the old key, so URLs signed two keys ago stop working at once.',
  input: z.object({ grace_hours: z.number().int().min(1).max(168).default(24) }),
  output: z.object({ kid: z.string(), previous_expires_at: z.iso.datetime() }),
  permissions: ['assets:settings'],
  destructive: true,
  http: { path: '/media-settings/rotate-signing-secret' },
});

export const mediaSettingsRotatePathToken = registry.define({
  name: 'media_settings.rotate_path_token',
  surface: 'admin',
  kind: 'action',
  title: 'Rotate the media path token',
  summary:
    'Changes the path segment of every delivery URL. The old token redirects (301) to the new one for 7 days; a second rotation inside those 7 days ends the first token at once.',
  input: z.object({}),
  output: z.object({
    media_path_token: z.string(),
    previous_expires_at: z.iso.datetime(),
  }),
  permissions: ['assets:settings'],
  destructive: true,
  http: { path: '/media-settings/rotate-path-token' },
});

export const mediaSettingsUpdated = eventRegistry.define({
  type: 'media_settings.updated',
  emitterModule: 'F09',
  subjectType: 'media_settings',
  description:
    'The media settings changed. `changes` lists the fields and their new values; signing secrets and the path token are never included.',
  data: z.object({
    changes: z.record(z.string(), z.unknown()),
    version: z.number().int(),
  }),
  sample: { changes: { hotlink_allowed_referrers: ['shop.example.com'] }, version: 2 },
  requiredPermission: 'assets:settings',
});
