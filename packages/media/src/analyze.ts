import { encode } from 'blurhash';
import sharp from 'sharp';
import { dominantColors, type DominantColor } from './colors.js';
import { MediaProcessingError } from './errors.js';
import { parseExif, retainExif, type ExifSummary } from './exif.js';
import { jpegExif } from './jpeg.js';

export type ImageAnalysis = {
  format: string;
  /** After applying the EXIF orientation. */
  width: number;
  height: number;
  hasAlpha: boolean;
  isAnimated: boolean;
  frameCount: number | null;
  orientation: number;
  exif: Record<string, unknown> | null;
  /** The full parsed EXIF, before retention rules; never stored. */
  exifAll: ExifSummary;
  dominantColors: DominantColor[];
  blurhash: string;
  lqip: string;
};

export type AnalyzeOptions = {
  maxMegapixels: number;
  retainExifFields: readonly string[];
};

const LQIP_MAX_CHARS = 1600;

function decodeError(error: unknown): MediaProcessingError {
  const message = error instanceof Error ? error.message : 'unknown';
  if (/pixel limit|exceeds pixel/i.test(message)) {
    return new MediaProcessingError('IMAGE_TOO_LARGE', 'The image has more pixels than allowed.');
  }
  if (/heif|heic|codec/i.test(message)) {
    return new MediaProcessingError(
      'IMAGE_FORMAT_UNSUPPORTED',
      'The image format cannot be decoded.',
    );
  }
  return new MediaProcessingError('IMAGE_DECODE_ERROR', `The image cannot be decoded: ${message}`);
}

/**
 * §8.2.1: header first (format, size, frames, alpha, orientation) under the megapixel limit, then
 * the derived data: dominant colors (64×64, Lab k-means), BlurHash (32×32, 4×3 or 3×4 components)
 * and an LQIP data URI (24 px WebP q30, 16 px when the URI would exceed 1 600 characters).
 */
export async function analyzeImage(
  input: Uint8Array,
  options: AnalyzeOptions,
): Promise<ImageAnalysis> {
  const limit = Math.floor(options.maxMegapixels * 1_000_000);
  try {
    const source = sharp(input, { animated: true, limitInputPixels: limit });
    const meta = await source.metadata();
    const frames = meta.pages ?? 1;
    const frameHeight = meta.pageHeight ?? meta.height;
    const orientation = meta.orientation ?? 1;
    const swap = orientation >= 5;
    const width = swap ? frameHeight : meta.width;
    const height = swap ? meta.width : frameHeight;
    if (width * height > limit) {
      throw new MediaProcessingError('IMAGE_TOO_LARGE', 'The image has more pixels than allowed.');
    }

    const exifBlock = meta.format === 'jpeg' ? jpegExif(input) : (meta.exif ?? null);
    const exifAll = exifBlock ? parseExif(exifBlock) : {};
    const retained = retainExif(exifAll, options.retainExifFields);

    const still = () => sharp(input, { limitInputPixels: limit }).rotate();
    const small = await still().resize(64, 64, { fit: 'inside' }).ensureAlpha().raw().toBuffer();
    const hashed = await still().resize(32, 32, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    const portrait = height > width;
    const blurhash = encode(
      new Uint8ClampedArray(hashed),
      32,
      32,
      portrait ? 3 : 4,
      portrait ? 4 : 3,
    );
    let lqip = '';
    for (const lqipWidth of [24, 16]) {
      const webp = await still().resize({ width: lqipWidth }).webp({ quality: 30 }).toBuffer();
      lqip = `data:image/webp;base64,${webp.toString('base64')}`;
      if (lqip.length <= LQIP_MAX_CHARS) break;
    }
    return {
      format: meta.format,
      width,
      height,
      hasAlpha: meta.hasAlpha,
      isAnimated: frames > 1,
      frameCount: frames > 1 ? frames : null,
      orientation,
      exif: Object.keys(retained).length > 0 ? retained : null,
      exifAll,
      dominantColors: dominantColors(small),
      blurhash,
      lqip,
    };
  } catch (error) {
    throw error instanceof MediaProcessingError ? error : decodeError(error);
  }
}
