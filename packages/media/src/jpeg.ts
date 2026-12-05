import { hasGps, zeroGps } from './exif.js';

const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
const XMP_ID = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/');

type Segment = { marker: number; start: number; end: number };

function startsWith(bytes: Uint8Array, at: number, id: ArrayLike<number>): boolean {
  for (let index = 0; index < id.length; index += 1)
    if (bytes[at + index] !== id[index]) return false;
  return true;
}

/** Segments up to the start of scan; the entropy-coded rest is copied verbatim. */
function segments(bytes: Uint8Array): { list: Segment[]; scanStart: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const list: Segment[] = [];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda) return { list, scanStart: at };
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      list.push({ marker, start: at, end: at + 2 });
      at += 2;
      continue;
    }
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    list.push({ marker, start: at, end: at + 2 + length });
    at += 2 + length;
  }
  return null;
}

/** The EXIF block of a JPEG (without the APP1 header), or null. */
export function jpegExif(bytes: Uint8Array): Uint8Array | null {
  const parsed = segments(bytes);
  const found = parsed?.list.find(
    (s) => s.marker === 0xe1 && startsWith(bytes, s.start + 4, EXIF_ID),
  );
  return found ? bytes.subarray(found.start + 4, found.end) : null;
}

/**
 * Lossless metadata surgery on a JPEG: drops EXIF/XMP (APP1), IPTC (APP13) and comments, keeps
 * the ICC profile (APP2), JFIF and Adobe (colour transform) segments and every pixel byte.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  const parsed = segments(bytes);
  if (!parsed) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  for (const segment of parsed.list) {
    const drop =
      (segment.marker === 0xe1 &&
        (startsWith(bytes, segment.start + 4, EXIF_ID) ||
          startsWith(bytes, segment.start + 4, XMP_ID))) ||
      segment.marker === 0xed ||
      segment.marker === 0xfe;
    if (!drop) parts.push(bytes.subarray(segment.start, segment.end));
  }
  parts.push(bytes.subarray(parsed.scanStart));
  return Buffer.concat(parts);
}

/** Removes the GPS IFD but keeps the rest of the EXIF; returns a copy. */
export function stripJpegGps(bytes: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(bytes);
  const block = jpegExif(copy);
  if (block) zeroGps(block);
  return copy;
}

export function jpegHasGps(bytes: Uint8Array): boolean {
  const block = jpegExif(bytes);
  return block !== null && hasGps(block);
}
