// F09 §9.7 MCP composites (slice F09.15): the operations behind `media_find_issues`,
// `media_attach_from_urls` and `media_generate_alt_texts`. MCP tools are generated from the
// registry, so each is one operation; handlers: apps/api/src/media/composites.handlers.ts.
import { z } from 'zod';
import { ASSET_KINDS, ASSET_VISIBILITIES } from './media.js';
import { registry } from './registry.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const FolderRef = z.string().regex(/^fld_[0-9A-Za-z]{22}$/);
const UploadRef = z.string().regex(/^upl_[0-9A-Za-z]{22}$/);
const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);

export const MEDIA_ISSUES = [
  'missing_alt',
  'unused',
  'license_expiring',
  'failed',
  'duplicates',
  'oversized',
] as const;
export type MediaIssue = (typeof MEDIA_ISSUES)[number];

/** Images above this size are `oversized` (§9.7). */
export const OVERSIZED_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACH_URLS = 20;
export const MAX_ALT_SUGGESTIONS = 50;

export const mediaFindIssues = registry.define({
  name: 'media.find_issues',
  surface: 'admin',
  kind: 'read_action',
  title: 'Find media issues',
  summary:
    'Lists assets with one kind of problem and the tool that fixes it: `missing_alt` (images without alt text; fix with `asset_update` or `media_generate_alt_texts`), `unused` (no usages; `asset_delete`), `license_expiring` (license ends within `media_settings.license_warning_days`; `asset_update`), `failed` (processing failed; `asset_replace_file` or `asset_delete`), `duplicates` (same checksum as an older asset; `asset_delete`), `oversized` (images over 5 MB; `asset_replace_file`). Trashed assets are left out. Never writes.',
  input: z.object({
    issue: z.enum(MEDIA_ISSUES),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  output: z.object({
    issue: z.enum(MEDIA_ISSUES),
    total: z.number().int(),
    items: z.array(
      z.object({
        asset_id: AssetRef,
        name: z.string(),
        kind: z.enum(ASSET_KINDS),
        bytes: z.number().int().nullable(),
        usage_count: z.number().int(),
        license_expires_on: z.string().nullable(),
        duplicate_of: AssetRef.nullable(),
        error_code: z.string().nullable(),
        fix: z.object({
          tool: z.enum([
            'asset_update',
            'asset_delete',
            'asset_replace_file',
            'media_generate_alt_texts',
          ]),
          field: z.string().nullable(),
        }),
      }),
    ),
  }),
  permissions: ['assets:read'],
  toolsets: ['catalog'],
  http: { method: 'POST', path: '/media/find-issues', success: 200 },
});

export const mediaAttachFromUrls = registry.define({
  name: 'media.attach_from_urls',
  surface: 'admin',
  kind: 'action',
  title: 'Import media from URLs',
  summary:
    'Imports up to 20 URLs with their alt texts (`alt_texts[i]` belongs to `urls[i]`) into one folder, reusing an asset with the same file. YouTube, Vimeo and Wistia links return their `external_video` asset at once; a file URL returns its `session_id` and is fetched in the background: call `upload_session_get` until `asset_id` is set, then attach it (for example with `product_media_add`). A refused URL fails only its item.',
  input: z
    .object({
      urls: z.array(z.string().min(1).max(2048)).min(1).max(MAX_ATTACH_URLS),
      alt_texts: z.array(z.string().max(512)).max(MAX_ATTACH_URLS).optional(),
      folder_id: FolderRef.optional(),
      visibility: z.enum(ASSET_VISIBILITIES).optional(),
    })
    .refine((input) => !input.alt_texts || input.alt_texts.length === input.urls.length, {
      path: ['alt_texts'],
      error: 'alt_texts must have one entry per URL',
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
  toolsets: ['catalog'],
  http: { method: 'POST', path: '/media/attach-from-urls', success: 200 },
});

export const mediaGenerateAltTexts = registry.define({
  name: 'media.generate_alt_texts',
  surface: 'admin',
  kind: 'action',
  title: 'Generate alt texts',
  summary:
    'Asks the alt text provider app (§9.6) for alt text suggestions in `locale` for up to 50 images: the given `asset_ids`, or else images without alt text (in that locale). With `apply: false` (default) nothing is written and the suggestions are for review; `apply: true` needs `assets:write` and stores each suggestion as the alt text (the source alt for the default locale, a machine translation otherwise). Fails with `ALT_TEXT_PROVIDER_MISSING` when no app provides alt texts.',
  input: z.object({
    asset_ids: z.array(AssetRef).min(1).max(MAX_ALT_SUGGESTIONS).optional(),
    folder_id: FolderRef.optional(),
    locale: Locale,
    limit: z.number().int().min(1).max(MAX_ALT_SUGGESTIONS).default(20),
    apply: z.boolean().default(false),
  }),
  output: z.object({
    locale: z.string(),
    applied: z.boolean(),
    items: z.array(
      z.object({
        asset_id: AssetRef,
        name: z.string(),
        current_alt: z.string().nullable(),
        suggestion: z.string().nullable(),
        error_code: z.string().nullable(),
      }),
    ),
  }),
  permissions: ['assets:read'],
  toolsets: ['catalog'],
  http: { method: 'POST', path: '/media/generate-alt-texts', success: 200 },
});
