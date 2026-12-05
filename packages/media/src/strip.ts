import sharp from 'sharp';
import { MediaProcessingError } from './errors.js';
import { stripJpegGps, stripJpegMetadata } from './jpeg.js';

export type StripOptions = { stripMetadata: boolean; stripGps: boolean };

/**
 * §8.2.1: the stored original keeps its pixels. JPEGs are rewritten at the segment level, which
 * is lossless; a rotated JPEG, and formats that cannot be edited in place (PNG, WebP, AVIF, TIFF,
 * GIF), are re-encoded without EXIF/XMP/IPTC and with the ICC profile kept. BMP carries no
 * metadata and is left alone. With `stripMetadata` off the GPS data still goes (`stripGps`).
 */
export async function prepareOriginal(
  input: Uint8Array,
  format: string,
  orientation: number,
  options: StripOptions,
): Promise<{ bytes: Uint8Array; reencoded: boolean }> {
  if (!options.stripMetadata && !options.stripGps) return { bytes: input, reencoded: false };
  try {
    if (format === 'jpeg') {
      if (orientation !== 1) {
        const rotated = await sharp(input)
          .rotate()
          .keepIccProfile()
          .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
          .toBuffer();
        return { bytes: rotated, reencoded: true };
      }
      return {
        bytes: options.stripMetadata ? stripJpegMetadata(input) : stripJpegGps(input),
        reencoded: false,
      };
    }
    if (!options.stripMetadata && format !== 'tiff' && format !== 'webp' && format !== 'heif') {
      return { bytes: input, reencoded: false };
    }
    const pipeline = sharp(input, { animated: true }).rotate().keepIccProfile();
    switch (format) {
      case 'png':
        return { bytes: await pipeline.png({ compressionLevel: 9 }).toBuffer(), reencoded: true };
      case 'webp':
        return { bytes: await pipeline.webp({ quality: 95 }).toBuffer(), reencoded: true };
      case 'avif':
      case 'heif':
        return {
          bytes: await pipeline.avif({ quality: 90, effort: 4 }).toBuffer(),
          reencoded: true,
        };
      case 'tiff':
        return { bytes: await pipeline.tiff({ compression: 'lzw' }).toBuffer(), reencoded: true };
      case 'gif':
        return { bytes: await pipeline.gif().toBuffer(), reencoded: true };
      default:
        return { bytes: input, reencoded: false };
    }
  } catch (error) {
    throw new MediaProcessingError(
      'IMAGE_DECODE_ERROR',
      `The metadata could not be removed: ${error instanceof Error ? error.message : 'unknown'}`,
    );
  }
}
