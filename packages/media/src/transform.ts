// Image transform parameters (F09 §8.3): the URL grammar, canonicalization, geometry, format
// negotiation and quality. Pure: no I/O, so the api, the worker and the tests share one definition.
import { createHash } from 'node:crypto';

export type TransformErrorCode = 'TRANSFORM_PARAM_INVALID' | 'SIGNATURE_REQUIRED';

/** `TRANSFORM_PARAM_INVALID` is a 400, `SIGNATURE_REQUIRED` a 403 (§8.3.1, §8.5.3). */
export class TransformError extends Error {
  constructor(
    readonly code: TransformErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TransformError';
  }
}

export const FITS = ['cover', 'contain', 'fill', 'inside', 'outside', 'pad'] as const;
export const FORMATS = ['auto', 'avif', 'webp', 'jpeg', 'png', 'gif', 'original'] as const;
export const QUALITY_MODES = ['auto', 'auto_low', 'auto_high'] as const;
export const GRAVITIES = [
  'focal',
  'auto',
  'center',
  'north',
  'south',
  'east',
  'west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
  'face',
] as const;
export const DPRS = [1, 1.5, 2, 3, 4] as const;
/** Keys that only a signed URL may carry in every signing mode (§8.3.1). */
export const SIGNED_ONLY_KEYS = ['upscale', 'meta', 't'] as const;
/** A rendered picture never exceeds this many pixels (BR-F09-51). */
export const MAX_OUTPUT_PIXELS = 50_000_000;

export type Fit = (typeof FITS)[number];
export type Format = (typeof FORMATS)[number];
export type Quality = number | (typeof QUALITY_MODES)[number];
export type Crop = [x: number, y: number, w: number, h: number];

export interface TransformParams {
  p?: string;
  w?: number;
  h?: number;
  ar?: [number, number];
  fit?: Fit;
  /** A named gravity or `x{0-1}y{0-1}`. */
  g?: string;
  /** Normalized crop, or `stored` for `asset.default_crop`. */
  c?: Crop | 'stored';
  f?: Format;
  q?: Quality;
  dpr?: number;
  /** `RRGGBB`, `RRGGBBAA` (upper case) or `transparent`. */
  bg?: string;
  blur?: number;
  sharpen?: number;
  rot?: 0 | 90 | 180 | 270;
  flip?: 'h' | 'v' | 'hv';
  trim?: number;
  anim?: boolean;
  page?: number;
  frame?: number;
  t?: number;
  upscale?: true;
  meta?: 'keep';
  dl?: 1;
}

const invalid = (message: string): never => {
  throw new TransformError('TRANSFORM_PARAM_INVALID', message);
};

function int(key: string, raw: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) invalid(`${key} must be an integer`);
  const n = Number(raw);
  if (n < min || n > max) invalid(`${key} must be between ${min} and ${max}`);
  return n;
}

function decimal(key: string, raw: string, min: number, max: number): number {
  if (!/^\d+(\.\d+)?$/.test(raw)) invalid(`${key} must be a number`);
  const n = Number(raw);
  if (n < min || n > max) invalid(`${key} must be between ${min} and ${max}`);
  return n;
}

function oneOf<T extends string>(key: string, raw: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(raw))
    invalid(`${key} must be one of ${allowed.join(', ')}`);
  return raw as T;
}

const FOCAL_GRAVITY = /^x(0|1|0\.\d{1,4})y(0|1|0\.\d{1,4})$/;
const PRESET_SLUG = /^[a-z0-9][a-z0-9_]{1,47}$/;

function setParam(out: TransformParams, key: string, raw: string): void {
  switch (key) {
    case 'p':
      if (!PRESET_SLUG.test(raw)) invalid('p must be a preset slug');
      out.p = raw;
      return;
    case 'w':
      out.w = int(key, raw, 1, 8192);
      return;
    case 'h':
      out.h = int(key, raw, 1, 8192);
      return;
    case 'ar': {
      const m = /^(\d+):(\d+)$/.exec(raw);
      const a = m ? Number(m[1]) : 0;
      const b = m ? Number(m[2]) : 0;
      if (!m || a < 1 || a > 100 || b < 1 || b > 100)
        invalid('ar must be W:H with each side 1–100');
      out.ar = [a, b];
      return;
    }
    case 'fit':
      out.fit = oneOf(key, raw, FITS);
      return;
    case 'g':
      if (!FOCAL_GRAVITY.test(raw)) oneOf(key, raw, GRAVITIES);
      out.g = raw;
      return;
    case 'c': {
      if (raw === 'stored') {
        out.c = 'stored';
        return;
      }
      const parts = raw.split(':');
      if (parts.length !== 4) invalid('c must be x:y:w:h or stored');
      const [x, y, w, h] = parts.map((part) => decimal('c', part, 0, 1)) as Crop;
      if (w <= 0 || h <= 0 || x + w > 1.0001 || y + h > 1.0001) invalid('c lies outside the image');
      out.c = [x, y, w, h];
      return;
    }
    case 'f':
      out.f = oneOf(key, raw, FORMATS);
      return;
    case 'q':
      out.q = (QUALITY_MODES as readonly string[]).includes(raw)
        ? (raw as Quality)
        : int(key, raw, 1, 100);
      return;
    case 'dpr': {
      const n = decimal(key, raw, 1, 4);
      if (!(DPRS as readonly number[]).includes(n)) invalid('dpr must be 1, 1.5, 2, 3 or 4');
      out.dpr = n;
      return;
    }
    case 'bg':
      if (raw === 'transparent') out.bg = raw;
      else if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw)) out.bg = raw.toUpperCase();
      else invalid('bg must be RRGGBB, RRGGBBAA or transparent');
      return;
    case 'blur':
      out.blur = int(key, raw, 1, 250);
      return;
    case 'sharpen':
      out.sharpen = int(key, raw, 0, 100);
      return;
    case 'rot':
      out.rot = Number(oneOf(key, raw, ['0', '90', '180', '270'])) as 0 | 90 | 180 | 270;
      return;
    case 'flip':
      out.flip = oneOf(key, raw, ['h', 'v', 'hv']);
      return;
    case 'trim':
      out.trim = int(key, raw, 1, 50);
      return;
    case 'anim':
      out.anim = oneOf(key, raw, ['true', 'false']) === 'true';
      return;
    case 'page':
      out.page = int(key, raw, 1, 3);
      return;
    case 'frame':
      out.frame = int(key, raw, 0, 100_000);
      return;
    case 't':
      out.t = decimal(key, raw, 0, 86_400);
      return;
    case 'upscale':
      oneOf(key, raw, ['true']);
      out.upscale = true;
      return;
    case 'meta':
      oneOf(key, raw, ['keep']);
      out.meta = 'keep';
      return;
    case 'dl':
      oneOf(key, raw, ['1']);
      out.dl = 1;
      return;
    default:
      invalid(`unknown parameter ${key}`);
  }
}

/**
 * Parses a transform segment: comma-separated `key_value` tokens in any order. `-` is the no-op
 * transform. Anything out of range, unknown or repeated is `TRANSFORM_PARAM_INVALID`.
 */
export function parseTransform(segment: string): TransformParams {
  const out: TransformParams = {};
  if (segment === '-' || segment === '') return out;
  const seen = new Set<string>();
  for (const token of segment.split(',')) {
    const at = token.indexOf('_');
    if (at < 1 || at === token.length - 1) invalid(`malformed parameter ${token}`);
    const key = token.slice(0, at);
    if (seen.has(key)) invalid(`${key} is given twice`);
    seen.add(key);
    setParam(out, key, token.slice(at + 1));
  }
  return out;
}

const num = (n: number): string => String(Number(n.toFixed(4)));

function serialize(key: string, value: unknown): string {
  if (key === 'ar') return `ar_${(value as [number, number]).join(':')}`;
  if (key === 'c') return `c_${value === 'stored' ? 'stored' : (value as Crop).map(num).join(':')}`;
  if (typeof value === 'number') return `${key}_${num(value)}`;
  return `${key}_${String(value)}`;
}

/** The segment with keys sorted alphabetically (no defaults filled: those need the settings). */
export function serializeTransform(params: TransformParams): string {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, value]) => serialize(key, value));
  return parts.length > 0 ? parts.join(',') : '-';
}

export interface CanonicalOptions {
  /** `media_settings.auto_format`: the default of `f` when the URL does not say. */
  autoFormat: boolean;
}

/** Fills the defaults of §8.3.1 so that equivalent requests share one cache key. */
export function withDefaults(params: TransformParams, options: CanonicalOptions): TransformParams {
  const both = (params.w !== undefined && params.h !== undefined) || params.ar !== undefined;
  const none = params.w === undefined && params.h === undefined;
  return {
    ...params,
    fit: params.fit ?? (both || none ? 'cover' : 'inside'),
    g: params.g ?? 'focal',
    f: params.f ?? (options.autoFormat ? 'auto' : 'original'),
    q: params.q ?? 'auto',
    dpr: params.dpr ?? 1,
  };
}

export function canonicalTransform(params: TransformParams, options: CanonicalOptions): string {
  return serializeTransform(withDefaults(params, options));
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `base62(sha256(canonical + asset_id + version_id + delivery_rev))[0:16]` (§8.3.1). */
export function paramsHash(
  canonical: string,
  assetId: string,
  versionId: string,
  deliveryRev: number,
): string {
  let n = BigInt(
    `0x${createHash('sha256').update(`${canonical}${assetId}${versionId}${deliveryRev}`).digest('hex')}`,
  );
  let out = '';
  while (n > 0n) {
    out = BASE62.charAt(Number(n % 62n)) + out;
    n /= 62n;
  }
  return out.slice(0, 16);
}

// ─── Geometry (§8.3.2) ────────────────────────────────────────────────────────────────────

export interface Size {
  width: number;
  height: number;
}
export interface Focal {
  x: number;
  y: number;
}
export interface Geometry {
  /** Pixels of the source taken into account (the explicit crop, else all of it). */
  region: { left: number; top: number; width: number; height: number };
  /** The region scaled to this size. */
  resize: Size;
  /** Output size. */
  width: number;
  height: number;
  /** `cover`: the window cut from the scaled region. */
  crop: { left: number; top: number; width: number; height: number } | null;
  /** `contain` / `pad`: where the scaled region sits on the canvas. */
  extend: { left: number; top: number } | null;
}

const CENTER: Focal = { x: 0.5, y: 0.5 };
const COMPASS: Record<string, Focal> = {
  center: CENTER,
  north: { x: 0.5, y: 0 },
  south: { x: 0.5, y: 1 },
  east: { x: 1, y: 0.5 },
  west: { x: 0, y: 0.5 },
  northeast: { x: 1, y: 0 },
  northwest: { x: 0, y: 0 },
  southeast: { x: 1, y: 1 },
  southwest: { x: 0, y: 1 },
};

/**
 * The point of the picture the crop window follows. `auto` (saliency) and `face` need image
 * analysis the origin does not have for every request: they fall back to the focal point, as §8.4
 * does for `face` without a face.
 */
export function resolveGravity(g: string | undefined, focal: Focal | null | undefined): Focal {
  const fallback = focal ?? CENTER;
  if (g === undefined || g === 'focal' || g === 'auto' || g === 'face') return fallback;
  const named = COMPASS[g];
  if (named) return named;
  const m = FOCAL_GRAVITY.exec(g);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : fallback;
}

/** Round half up, never below one pixel. */
const px = (n: number): number => Math.max(1, Math.floor(n + 0.5));
const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), hi);

export interface GeometryOptions {
  /** `media_settings.max_output_dimension`. */
  maxOutputDimension: number;
  focal?: Focal | null;
  /** `asset.default_crop`, used for `c_stored`. */
  storedCrop?: Crop | null;
}

interface Plan {
  tw: number | undefined;
  th: number | undefined;
  fit: Fit;
}

function layout(region: Size, plan: Plan, focal: Focal, gravity: Focal) {
  const { tw, th, fit } = plan;
  const rw = region.width;
  const rh = region.height;
  // How much each target side asks of the region; a side that was not given asks nothing.
  const kw = tw === undefined ? undefined : tw / rw;
  const kh = th === undefined ? undefined : th / rh;
  // The sides of a canvas: a lone one follows the region's aspect.
  const cw = tw ?? rw * (kh ?? 1);
  const ch = th ?? rh * (kw ?? 1);
  let scale: number;
  let out: Size;
  let resize: Size;
  let crop: Geometry['crop'] = null;
  let extend: Geometry['extend'] = null;
  switch (fit) {
    case 'inside':
      scale = Math.min(kw ?? Infinity, kh ?? Infinity);
      resize = out = { width: px(rw * scale), height: px(rh * scale) };
      break;
    case 'outside':
      scale = Math.max(kw ?? 0, kh ?? 0);
      resize = out = { width: px(rw * scale), height: px(rh * scale) };
      break;
    case 'fill':
      out = resize = { width: px(cw), height: px(ch) };
      scale = Math.max(out.width / rw, out.height / rh);
      break;
    case 'contain':
    case 'pad':
      scale = Math.min(cw / rw, ch / rh);
      resize = { width: px(rw * scale), height: px(rh * scale) };
      out = { width: px(cw), height: px(ch) };
      extend = {
        left: Math.floor((out.width - resize.width) * gravity.x + 0.5),
        top: Math.floor((out.height - resize.height) * gravity.y + 0.5),
      };
      break;
    case 'cover':
      scale = Math.max(cw / rw, ch / rh);
      resize = { width: px(rw * scale), height: px(rh * scale) };
      out = { width: Math.min(px(cw), resize.width), height: Math.min(px(ch), resize.height) };
      crop = {
        left: Math.floor(
          clamp(focal.x * resize.width - out.width / 2, 0, resize.width - out.width) + 0.5,
        ),
        top: Math.floor(
          clamp(focal.y * resize.height - out.height / 2, 0, resize.height - out.height) + 0.5,
        ),
        width: out.width,
        height: out.height,
      };
      break;
  }
  return { scale, out, resize, crop, extend };
}

/** The pixels a request produces from a source of this size (§8.3.2). */
export function transformGeometry(
  source: Size,
  p: TransformParams,
  options: GeometryOptions,
): Geometry {
  let region = { left: 0, top: 0, width: source.width, height: source.height };
  const c = p.c === 'stored' ? options.storedCrop : p.c;
  if (c) {
    region = {
      left: Math.floor(c[0] * source.width),
      top: Math.floor(c[1] * source.height),
      width: px(c[2] * source.width),
      height: px(c[3] * source.height),
    };
  }
  const dpr = p.dpr ?? 1;
  let tw = p.w === undefined ? undefined : Math.round(p.w * dpr);
  let th = p.h === undefined ? undefined : Math.round(p.h * dpr);
  if (p.ar) {
    if (tw !== undefined && th === undefined) th = Math.round((tw * p.ar[1]) / p.ar[0]);
    else if (th !== undefined && tw === undefined) tw = Math.round((th * p.ar[0]) / p.ar[1]);
  }
  if (tw === undefined && th === undefined) {
    tw = region.width;
    th = region.height;
  }
  const fit: Fit = p.fit ?? (tw !== undefined && th !== undefined ? 'cover' : 'inside');
  const focal = resolveGravity(p.g, options.focal);
  const first = layout(region, { tw, th, fit }, focal, focal);
  // BR-F09-50: without `upscale` the picture is never enlarged: the request shrinks with it
  // (for cover the window keeps its aspect). BR-F09-51: and it stays inside the pixel budget.
  let factor = 1;
  if (!p.upscale && first.scale > 1) factor = 1 / first.scale;
  const biggest = Math.max(first.out.width, first.out.height);
  if (biggest * factor > options.maxOutputDimension) factor = options.maxOutputDimension / biggest;
  const area = first.out.width * first.out.height * factor * factor;
  if (area > MAX_OUTPUT_PIXELS) factor *= Math.sqrt(MAX_OUTPUT_PIXELS / area);
  const final =
    factor < 1
      ? layout(
          region,
          {
            tw: tw === undefined ? undefined : tw * factor,
            th: th === undefined ? undefined : th * factor,
            fit,
          },
          focal,
          focal,
        )
      : first;
  return {
    region,
    resize: final.resize,
    width: final.out.width,
    height: final.out.height,
    crop: final.crop,
    extend: final.extend,
  };
}

// ─── Format and quality (§8.3.3, §8.3.1) ───────────────────────────────────────────────────

export type OutputFormat = 'avif' | 'webp' | 'jpeg' | 'png' | 'gif';

/** The `Accept` types the browser prefers to receive, ignoring those with `q=0`. */
export function acceptedImageTypes(accept: string | undefined): Set<string> {
  const types = new Set<string>();
  for (const part of (accept ?? '').split(',')) {
    const [type, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((s) => s.trim()).find((s) => s.startsWith('q='));
    if (type && !(q && Number(q.slice(2)) === 0)) types.add(type.trim());
  }
  return types;
}

export interface FormatSource {
  isAnimated: boolean;
  hasAlpha: boolean;
}

/** `f_auto`: the format bucket of a request, which is also what the CDN keys on (§8.3.3). */
export function negotiateFormat(
  accept: string | undefined,
  source: FormatSource,
  options: { anim?: boolean; avifAnimation?: boolean } = {},
): OutputFormat {
  const types = acceptedImageTypes(accept);
  if (source.isAnimated && options.anim !== false) {
    if (types.has('image/avif') && options.avifAnimation) return 'avif';
    if (types.has('image/webp')) return 'webp';
    return 'gif';
  }
  if (types.has('image/avif')) return 'avif';
  if (types.has('image/webp')) return 'webp';
  return source.hasAlpha ? 'png' : 'jpeg';
}

/** Above this many pixels an AVIF encode misses the 2 s budget and the request gets WebP. */
export const AVIF_MAX_PIXELS = 24_000_000;

/** The format an output is encoded in and why it differs from the negotiated one, if it does. */
export function resolveFormat(
  f: Format | undefined,
  bucket: OutputFormat,
  source: FormatSource & { format: OutputFormat },
  output: Size,
): { format: OutputFormat; fallback: 'avif-too-large' | null } {
  let format: OutputFormat =
    f === undefined || f === 'auto' ? bucket : f === 'original' ? source.format : f;
  let fallback: 'avif-too-large' | null = null;
  if (format === 'avif' && output.width * output.height > AVIF_MAX_PIXELS) {
    format = 'webp';
    fallback = 'avif-too-large';
  }
  return { format, fallback };
}

/** `q`: a number, or `auto*` computed from the environment's `default_quality` (§8.3.1). */
export function resolveQuality(
  q: Quality | undefined,
  format: OutputFormat,
  dpr: number,
  defaultQuality: number,
): number {
  if (typeof q === 'number') return q;
  // `auto` is specified; `auto_high` and `auto_low` are the +10 / −15 steps around it.
  let value = defaultQuality;
  if (format === 'avif') value -= 20;
  else if (format === 'webp') value -= 5;
  if (dpr >= 2) value = Math.max(40, value - 10);
  if (q === 'auto_high') value = Math.min(95, value + 10);
  if (q === 'auto_low') value = Math.max(30, value - 15);
  return clamp(Math.round(value), 1, 100);
}
