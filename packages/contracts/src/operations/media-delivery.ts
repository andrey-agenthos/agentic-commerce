// F09 media library, slice F09.4 (image delivery & transform service): the image presets
// (`image_transform_preset.*`, §9.4), `asset.transform_url` and `asset.srcset` (§9.2) and the
// Storefront `media.srcset` (§9.5). Handlers: apps/api/src/media/delivery.handlers.ts. The
// delivery route itself (apps/api/src/media/delivery) is infrastructure, like the health probes.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const PresetRef = z.string().regex(/^itp_[0-9A-Za-z]{22}$/);
const Locale = z.string().min(2).max(35);
const JsonObject = z.record(z.string(), z.unknown());

export const PRESET_APPLIES_TO = [
  'image',
  'video',
  'spin_360',
  'model_3d',
  'document',
  'external_video',
] as const;

/** The stored params of a preset: the transform grammar of §8.3.1 as JSON, without `p`. */
export const PresetParamsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
const PresetSlug = z.string().regex(/^[a-z0-9][a-z0-9_]{1,47}$/);
const SrcsetWidths = z.array(z.number().int().min(16).max(8192)).min(1).max(12);

export const ImageTransformPresetSchema = z.object({
  id: PresetRef,
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  params: PresetParamsSchema,
  allow_overrides: z.array(z.string()),
  srcset_widths: z.array(z.number().int()).nullable(),
  pregenerate: z.boolean(),
  applies_to: z.array(z.enum(PRESET_APPLIES_TO)),
  is_system: z.boolean(),
  sort: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: JsonObject,
});
export type ImageTransformPreset = z.infer<typeof ImageTransformPresetSchema>;

export const imageTransformPresetList = registry.define({
  name: 'image_transform_preset.list',
  surface: 'admin',
  kind: 'list',
  title: 'List image presets',
  summary:
    'Lists the named image transforms of the environment (`p_<slug>` in delivery URLs), system presets first.',
  input: listInput({}),
  output: listOutput(ImageTransformPresetSchema),
  permissions: ['assets:read'],
});

export const imageTransformPresetGet = registry.define({
  name: 'image_transform_preset.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an image preset',
  summary: 'Reads one image preset by id or by slug.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: ImageTransformPresetSchema,
  permissions: ['assets:read'],
});

export const imageTransformPresetCreate = registry.define({
  name: 'image_transform_preset.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an image preset',
  summary:
    'Creates a named transform. `params` follow the delivery grammar (`w`, `h`, `ar`, `fit`, `g`, `f`, `q`, `bg`, …) but never `p`. `allow_overrides` lists the URL parameters that may sit on top of the preset without a signature (default `dpr`, `f`). At most 10 presets may `pregenerate`.',
  input: z.object({
    name: z.string().min(1).max(100),
    slug: PresetSlug,
    description: z.string().max(500).nullable().optional(),
    params: PresetParamsSchema,
    allow_overrides: z.array(z.string().min(1).max(10)).max(20).optional(),
    srcset_widths: SrcsetWidths.nullable().optional(),
    pregenerate: z.boolean().optional(),
    applies_to: z.array(z.enum(PRESET_APPLIES_TO)).min(1).optional(),
  }),
  output: ImageTransformPresetSchema,
  permissions: ['assets:settings'],
});

export const imageTransformPresetUpdate = registry.define({
  name: 'image_transform_preset.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an image preset',
  summary:
    'Changes a preset. The slug of a system preset cannot change. New params purge the CDN entries tagged with the preset (within 60 seconds) and regenerate its pre-generated renditions.',
  input: z.object({
    id: PresetRef,
    name: z.string().min(1).max(100).optional(),
    slug: PresetSlug.optional(),
    description: z.string().max(500).nullable().optional(),
    params: PresetParamsSchema.optional(),
    allow_overrides: z.array(z.string().min(1).max(10)).max(20).optional(),
    srcset_widths: SrcsetWidths.nullable().optional(),
    pregenerate: z.boolean().optional(),
    applies_to: z.array(z.enum(PRESET_APPLIES_TO)).min(1).optional(),
    sort: z.number().int().optional(),
  }),
  output: ImageTransformPresetSchema,
  permissions: ['assets:settings'],
});

export const imageTransformPresetDelete = registry.define({
  name: 'image_transform_preset.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an image preset',
  summary:
    'Deletes a preset and its pre-generated renditions. System presets cannot be deleted. URLs that name the deleted preset answer 404.',
  input: z.object({ id: PresetRef }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['assets:settings'],
  destructive: true,
});

export const imageTransformPresetPreview = registry.define({
  name: 'image_transform_preset.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview an image preset',
  summary:
    'Renders `params` against an asset: returns a signed URL valid for 10 minutes and the output size. Nothing is saved.',
  input: z.object({ params: PresetParamsSchema, asset_id: AssetRef }),
  output: z.object({
    url: z.string(),
    width: z.number().int(),
    height: z.number().int(),
    bytes_estimate: z.number().int(),
    expires_at: z.iso.datetime(),
  }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/image-transform-preset/preview' },
});

// ---------------------------------------------------------------------------------------------
// URLs and srcset (§8.5, §8.7)

const TransformInput = z.union([PresetParamsSchema, z.string().min(1).max(500)]);

export const assetTransformUrl = registry.define({
  name: 'asset.transform_url',
  surface: 'admin',
  kind: 'read_action',
  title: 'Build a delivery URL',
  summary:
    'Builds the delivery URL of an image asset for a transform (an object or the `w_800,fit_cover` string) or a preset. The URL is signed when the unsigned policy of the environment requires it, or when `sign` is true.',
  input: z.object({
    id: AssetRef,
    transform: TransformInput.optional(),
    preset: z.string().min(1).max(100).optional(),
    sign: z.boolean().optional(),
  }),
  output: z.object({
    url: z.string(),
    width: z.number().int(),
    height: z.number().int(),
    format_hint: z.enum(['auto', 'avif', 'webp', 'jpeg', 'png', 'gif', 'original']),
    signed: z.boolean(),
  }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/transform-url' },
});

/**
 * F09.13: the dashboard's thumbnails, a page at a time. The admin resource carries no delivery
 * URLs (signed URLs must not travel in events), so the library asks for them in one batch.
 */
export const assetPreviewUrls = registry.define({
  name: 'asset.preview_urls',
  surface: 'admin',
  kind: 'read_action',
  title: 'Build preview URLs for assets',
  summary:
    'Returns the delivery URL of up to 100 assets through a preset (`admin_grid` by default), in the order asked. `url` is null for assets that have no image preview yet: not an image, not ready, trashed or private (private previews need `asset.signed_url`).',
  input: z.object({
    ids: z.array(AssetRef).min(1).max(100),
    preset: z.string().min(1).max(100).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: AssetRef,
        url: z.string().nullable(),
        width: z.number().int().nullable(),
        height: z.number().int().nullable(),
      }),
    ),
  }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/preview-urls' },
});

export const SrcsetSchema = z.object({
  src: z.string(),
  srcset: z.string(),
  sizes: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  placeholder: z.object({
    blurhash: z.string().nullable(),
    lqip_data_uri: z.string().nullable(),
    dominant_color: z.string().nullable(),
  }),
  alt: z.string().nullable(),
  entries: z.array(
    z.object({ url: z.string(), width: z.number().int(), height: z.number().int() }),
  ),
  sources: z.array(z.object({ type: z.string(), srcset: z.string() })),
});
export type Srcset = z.infer<typeof SrcsetSchema>;

const SrcsetInput = {
  preset: z.string().min(1).max(100).optional(),
  params: PresetParamsSchema.optional(),
  widths: z.array(z.number().int().min(16).max(8192)).min(1).max(12).optional(),
  sizes: z.string().max(500).optional(),
  max_width: z.number().int().min(16).max(8192).optional(),
  locale: Locale.optional(),
};

export const assetSrcset = registry.define({
  name: 'asset.srcset',
  surface: 'admin',
  kind: 'read_action',
  title: 'Build a responsive srcset',
  summary:
    'Returns `src`, `srcset`, `sizes`, the intrinsic size, the placeholder and the alt text of an image asset, for a preset or explicit params. Widths snap to the environment’s allowed widths unless a preset states them.',
  input: z.object({ id: AssetRef, ...SrcsetInput }),
  output: SrcsetSchema,
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/srcset' },
});

export const mediaSrcset = registry.define({
  name: 'media.srcset',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Build a responsive srcset',
  summary:
    'The `srcset` of a public image asset for a preset or params. Private, trashed and blocked assets answer NOT_FOUND.',
  input: z.object({ id: AssetRef, ...SrcsetInput }),
  output: SrcsetSchema,
  permissions: [],
  mcp: { exclude: true },
  http: { method: 'POST', path: '/media/srcset' },
});

// ---------------------------------------------------------------------------------------------
// Storefront assets (§9.5)

export const PublicAssetSchema = z.object({
  id: AssetRef,
  kind: z.literal('image'),
  alt: z.string().nullable(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  credit: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  focal_point: z.object({ x: z.number(), y: z.number() }).nullable(),
  placeholder: z.object({
    blurhash: z.string().nullable(),
    lqip: z.string().nullable(),
    dominant_color: z.string().nullable(),
  }),
  /** The asset through the `pdp_main` preset: a sensible default; use `media.srcset` for more. */
  url: z.string(),
});
export type PublicAsset = z.infer<typeof PublicAssetSchema>;

export const mediaAsset = registry.define({
  name: 'media.asset',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Read a public asset',
  summary:
    'A public image with its alt text, size, focal point, placeholder and a delivery URL. Private, trashed, unfinished and license-blocked assets answer NOT_FOUND. Other kinds arrive with their pipelines.',
  input: z.object({ id: AssetRef, locale: Locale.optional() }),
  output: PublicAssetSchema,
  permissions: [],
  mcp: { exclude: true },
  http: { method: 'GET', path: '/media/asset' },
});

export const mediaAssets = registry.define({
  name: 'media.assets',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Read public assets in a batch',
  summary:
    'Up to 100 public assets by id, in the order asked. Ids that are not public and deliverable are left out.',
  input: z.object({ ids: z.array(AssetRef).min(1).max(100), locale: Locale.optional() }),
  output: z.object({ items: z.array(PublicAssetSchema) }),
  permissions: [],
  mcp: { exclude: true },
  http: { method: 'POST', path: '/media/assets' },
});

// ---------------------------------------------------------------------------------------------
// Events (F09 §10.1)

export const SAMPLE_PRESET: ImageTransformPreset = {
  id: 'itp_0000000000000000000000',
  name: 'Product card 480',
  slug: 'card_480',
  description: null,
  params: { w: 480, ar: '1:1', fit: 'cover', g: 'focal' },
  allow_overrides: ['dpr', 'f'],
  srcset_widths: [240, 320, 480, 640, 960],
  pregenerate: false,
  applies_to: ['image'],
  is_system: true,
  sort: 2,
  created_at: '2026-12-07T09:00:00.000Z',
  updated_at: '2026-12-07T09:00:00.000Z',
  version: 1,
  metadata: {},
};

export const imageTransformPresetCreated = eventRegistry.define({
  type: 'image_transform_preset.created',
  emitterModule: 'F09',
  subjectType: 'image_transform_preset',
  description: 'An image preset was created.',
  data: ImageTransformPresetSchema,
  sample: SAMPLE_PRESET,
  requiredPermission: 'assets:read',
});

export const imageTransformPresetUpdated = eventRegistry.define({
  type: 'image_transform_preset.updated',
  emitterModule: 'F09',
  subjectType: 'image_transform_preset',
  description:
    'An image preset changed. The CDN entries tagged with the preset are purged and its pre-generated renditions are regenerated. `changes` carries `{ field: [old, new] }`.',
  data: ImageTransformPresetSchema,
  sample: SAMPLE_PRESET,
  requiredPermission: 'assets:read',
});

export const imageTransformPresetDeleted = eventRegistry.define({
  type: 'image_transform_preset.deleted',
  emitterModule: 'F09',
  subjectType: 'image_transform_preset',
  description: 'An image preset was deleted.',
  data: ImageTransformPresetSchema,
  sample: SAMPLE_PRESET,
  requiredPermission: 'assets:read',
});
