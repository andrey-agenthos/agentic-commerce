// F09 §8.3: renders one transform of an original with sharp. The geometry comes from
// `transformGeometry` (pure, tested without pixels); this file turns it into a pipeline, so the
// delivery route and the pre-generation job produce identical bytes.
import sharp from 'sharp';
import {
  type Focal,
  type Geometry,
  type OutputFormat,
  type TransformParams,
  resolveFormat,
  resolveQuality,
  transformGeometry,
  withDefaults,
} from './transform.js';

export interface RenderOptions {
  params: TransformParams;
  /** The `f_auto` bucket for this request (from `Accept`); used when `f` is `auto` or absent. */
  bucket: OutputFormat;
  settings: { maxOutputDimension: number; defaultQuality: number; autoFormat: boolean };
  focal?: Focal | null;
  storedCrop?: [number, number, number, number] | null;
  /** `asset.rotation`: degrees clockwise on top of `params.rot`. */
  storedRotation?: number;
  /** Refuse sources larger than this many pixels (`media_settings.max_image_megapixels`). */
  maxInputPixels?: number;
}

export interface Rendered {
  body: Buffer;
  format: OutputFormat;
  contentType: string;
  width: number;
  height: number;
  /** Set when the requested format could not be used for this size. */
  fallback: 'avif-too-large' | null;
  frames: number;
}

export const CONTENT_TYPES: Record<OutputFormat, string> = {
  avif: 'image/avif',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

const SOURCE_FORMATS: Record<string, OutputFormat> = {
  jpeg: 'jpeg',
  jpg: 'jpeg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
  avif: 'avif',
  heif: 'avif',
  tiff: 'jpeg',
  svg: 'png',
};

const hex = (value: string): { r: number; g: number; b: number; alpha: number } => ({
  r: parseInt(value.slice(0, 2), 16),
  g: parseInt(value.slice(2, 4), 16),
  b: parseInt(value.slice(4, 6), 16),
  alpha: value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1,
});

function background(
  bg: string | undefined,
  format: OutputFormat,
): { r: number; g: number; b: number; alpha: number } {
  const transparentOk = format !== 'jpeg';
  if (bg === undefined || bg === 'transparent') {
    return transparentOk ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 255, g: 255, b: 255, alpha: 1 };
  }
  return hex(bg);
}

/** Unsharp strength: `sharpen_N` as given, else a light default when shrinking by more than 2×. */
function sharpening(params: TransformParams, shrink: number): number {
  if (params.sharpen !== undefined) return params.sharpen / 50;
  return shrink > 2 ? 0.5 : 0;
}

/**
 * Renders `source` for the parameters. The source's own dimensions drive the geometry (after the
 * stored rotation, `rot` and `trim`), so the output is right even when the stored columns lag.
 */
export async function renderImage(source: Uint8Array, options: RenderOptions): Promise<Rendered> {
  const { settings } = options;
  const params = withDefaults(options.params, { autoFormat: settings.autoFormat });
  const limit = (options.maxInputPixels ?? 250_000_000) * 1;
  const head = await sharp(source, { limitInputPixels: limit, animated: true }).metadata();
  const sourceFormat = SOURCE_FORMATS[head.format] ?? 'jpeg';
  const frames = head.pages ?? 1;
  const animated = frames > 1 && params.anim !== false;

  const turn = ((((options.storedRotation ?? 0) + (params.rot ?? 0)) % 360) + 360) % 360;
  let working: Buffer | Uint8Array = source;
  let size = { width: head.width, height: head.height };
  if (animated) size = { width: size.width, height: head.pageHeight ?? size.height };
  // Rotation and trim change the picture the geometry works on, so they run first.
  if (!animated && (turn !== 0 || params.trim !== undefined)) {
    let pre = sharp(source, { limitInputPixels: limit }).rotate(turn);
    if (params.trim !== undefined) pre = pre.trim({ threshold: params.trim });
    const out = await pre.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
    working = out.data;
    size = { width: out.info.width, height: out.info.height };
  }

  const geometry: Geometry = transformGeometry(size, params, {
    maxOutputDimension: settings.maxOutputDimension,
    focal: options.focal ?? null,
    storedCrop: options.storedCrop ?? null,
  });
  const picked = resolveFormat(
    params.f,
    options.bucket,
    { format: sourceFormat, isAnimated: animated, hasAlpha: head.hasAlpha },
    { width: geometry.width, height: geometry.height },
  );
  // A single frame cannot be encoded as GIF with a palette we trust: animated GIF stays GIF.
  const format = picked.format;
  const quality = resolveQuality(params.q, format, params.dpr ?? 1, settings.defaultQuality);

  let image = sharp(working, { limitInputPixels: limit, animated });
  if (animated) {
    image = image.resize(geometry.width, geometry.height, {
      fit: params.fit === 'inside' || params.fit === 'contain' ? 'inside' : 'cover',
      withoutEnlargement: !params.upscale,
    });
  } else {
    const full =
      geometry.region.left === 0 &&
      geometry.region.top === 0 &&
      geometry.region.width === size.width &&
      geometry.region.height === size.height;
    if (!full) image = image.extract(geometry.region);
    image = image.resize(geometry.resize.width, geometry.resize.height, {
      fit: 'fill',
      kernel: 'lanczos3',
    });
    if (geometry.crop) image = image.extract(geometry.crop);
    if (geometry.extend) {
      const bottom = geometry.height - geometry.resize.height - geometry.extend.top;
      const right = geometry.width - geometry.resize.width - geometry.extend.left;
      image = image.extend({
        top: geometry.extend.top,
        left: geometry.extend.left,
        bottom: Math.max(0, bottom),
        right: Math.max(0, right),
        background: background(params.bg, format),
      });
    }
  }
  if (params.flip === 'h' || params.flip === 'hv') image = image.flop();
  if (params.flip === 'v' || params.flip === 'hv') image = image.flip();
  if (params.blur !== undefined) image = image.blur(Math.max(0.3, params.blur / 10));
  const shrink = size.width / Math.max(1, geometry.resize.width);
  const strength = sharpening(params, shrink);
  if (strength > 0) image = image.sharpen({ sigma: 1, m2: Math.min(strength, 10) });
  if (format === 'jpeg') image = image.flatten({ background: background(params.bg, format) });
  if (params.meta === 'keep') image = image.keepMetadata();

  switch (format) {
    case 'avif':
      image = image.avif({ quality, effort: 4 });
      break;
    case 'webp':
      image = image.webp({ quality, effort: 4 });
      break;
    case 'jpeg':
      image = image.jpeg({ quality, mozjpeg: true });
      break;
    case 'png':
      image = image.png({ compressionLevel: 6 });
      break;
    case 'gif':
      image = image.gif();
      break;
  }
  const done = await image.toBuffer({ resolveWithObject: true });
  return {
    body: done.data,
    format,
    contentType: CONTENT_TYPES[format],
    width: done.info.width,
    height: animated && done.info.pageHeight ? done.info.pageHeight : done.info.height,
    fallback: picked.fallback,
    frames: animated ? frames : 1,
  };
}
