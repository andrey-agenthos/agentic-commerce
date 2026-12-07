import {
  type TransformParams,
  TransformError,
  canonicalTransform,
  parseTransform,
  paramsHash,
} from './transform.js';

/** F09 §5.9: the JSON a preset stores, `{"w":480,"ar":"1:1","fit":"cover"}`. */
export type PresetParamsJson = Record<string, string | number | boolean>;

export interface SystemPreset {
  slug: string;
  name: string;
  params: PresetParamsJson;
  srcsetWidths: readonly number[] | null;
  pregenerate: boolean;
  /** Keys a URL may add on top of the preset without a signature (§5.9 default `{dpr,f}`). */
  allowOverrides?: readonly string[];
  description?: string;
}

/** §8.3.4: seeded into every environment. Params are editable later, slugs are not. */
export const SYSTEM_PRESETS: readonly SystemPreset[] = [
  {
    slug: 'thumb_64',
    name: 'Thumbnail 64',
    params: { w: 64, h: 64, fit: 'cover', g: 'focal' },
    srcsetWidths: null,
    pregenerate: false,
  },
  {
    slug: 'thumb_160',
    name: 'Thumbnail 160',
    params: { w: 160, h: 160, fit: 'cover', g: 'focal' },
    srcsetWidths: null,
    pregenerate: true,
  },
  {
    slug: 'card_480',
    name: 'Product card 480',
    params: { w: 480, ar: '1:1', fit: 'cover', g: 'focal' },
    srcsetWidths: [240, 320, 480, 640, 960],
    pregenerate: false,
  },
  {
    slug: 'card_portrait',
    name: 'Product card portrait',
    params: { w: 480, ar: '4:5', fit: 'cover', g: 'focal' },
    srcsetWidths: [240, 320, 480, 640, 960],
    pregenerate: false,
  },
  {
    slug: 'pdp_main',
    name: 'Product page main',
    params: { w: 1200, fit: 'inside' },
    srcsetWidths: [480, 640, 768, 960, 1200, 1600, 2048],
    pregenerate: false,
  },
  {
    slug: 'pdp_zoom',
    name: 'Product page zoom',
    params: { w: 2560, fit: 'inside', q: 'auto_high' },
    srcsetWidths: [1600, 2048, 2560, 3200],
    pregenerate: false,
  },
  {
    slug: 'hero_wide',
    name: 'Hero wide',
    params: { w: 1920, ar: '16:7', fit: 'cover', g: 'focal' },
    srcsetWidths: [640, 960, 1280, 1600, 1920, 2560, 3200],
    pregenerate: false,
  },
  {
    slug: 'og_image',
    name: 'Social share image',
    params: { w: 1200, h: 630, fit: 'cover', g: 'focal', f: 'jpeg', q: 85 },
    srcsetWidths: null,
    pregenerate: false,
  },
  {
    slug: 'email_600',
    name: 'Email 600',
    params: { w: 600, fit: 'inside', f: 'jpeg' },
    srcsetWidths: [600, 1200],
    pregenerate: false,
    // Email clients lack AVIF, so the format cannot be overridden.
    allowOverrides: ['dpr'],
  },
  {
    slug: 'swatch_48',
    name: 'Swatch 48',
    params: { w: 48, h: 48, fit: 'cover', g: 'center' },
    srcsetWidths: null,
    pregenerate: false,
  },
  {
    slug: 'admin_grid',
    name: 'Dashboard grid',
    params: { w: 320, h: 320, fit: 'contain', bg: 'F4F4F5' },
    srcsetWidths: null,
    pregenerate: true,
  },
];

/**
 * Parses stored preset params into transform params. A preset never carries `p` (no nesting) or
 * keys that only a signed URL may set; anything the grammar rejects is `TRANSFORM_PARAM_INVALID`.
 */
export function presetParams(json: PresetParamsJson): TransformParams {
  const tokens: string[] = [];
  for (const [key, value] of Object.entries(json)) {
    if (key === 'p') {
      throw new TransformError('TRANSFORM_PARAM_INVALID', 'a preset cannot reference a preset');
    }
    tokens.push(`${key}_${String(value)}`);
  }
  const parsed = parseTransform(tokens.join(','));
  for (const key of ['upscale', 'meta', 't'] as const) {
    if (parsed[key] !== undefined) {
      throw new TransformError('TRANSFORM_PARAM_INVALID', `a preset cannot set ${key}`);
    }
  }
  return parsed;
}

/** The hash a pre-generated rendition of a preset is stored under (§5.5 `params_hash`). */
export function presetParamsHash(
  json: PresetParamsJson,
  identity: { assetId: string; versionId: string; rev: number },
  options: { autoFormat: boolean },
): string {
  return paramsHash(
    canonicalTransform(presetParams(json), options),
    identity.assetId,
    identity.versionId,
    identity.rev,
  );
}
