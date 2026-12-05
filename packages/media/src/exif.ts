export type ExifSummary = {
  Make?: string;
  Model?: string;
  LensModel?: string;
  ISO?: number;
  ExposureTime?: number;
  FNumber?: number;
  /** ISO 8601 without zone: EXIF dates carry none. */
  DateTimeOriginal?: string;
  Orientation?: number;
};

type Entry = { tag: number; type: number; count: number; valueAt: number };
const TYPE_SIZE: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  7: 1,
  9: 4,
  10: 8,
};

/** The TIFF structure inside an EXIF block: its byte order and entries. */
class Tiff {
  readonly littleEndian: boolean;
  constructor(
    readonly bytes: Uint8Array,
    readonly base: number,
  ) {
    this.littleEndian = bytes[base] === 0x49;
  }
  private view = (): DataView =>
    new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  u16(at: number): number {
    return this.view().getUint16(at, this.littleEndian);
  }
  u32(at: number): number {
    return this.view().getUint32(at, this.littleEndian);
  }
  valid(): boolean {
    return (
      this.base + 8 <= this.bytes.length &&
      ((this.bytes[this.base] === 0x49 && this.bytes[this.base + 1] === 0x49) ||
        (this.bytes[this.base] === 0x4d && this.bytes[this.base + 1] === 0x4d)) &&
      this.u16(this.base + 2) === 42
    );
  }
  /** Entries of the IFD at `offset` (relative to the TIFF header). */
  ifd(offset: number): Entry[] {
    const at = this.base + offset;
    if (offset <= 0 || at + 2 > this.bytes.length) return [];
    const count = this.u16(at);
    const entries: Entry[] = [];
    for (let index = 0; index < count; index += 1) {
      const entryAt = at + 2 + index * 12;
      if (entryAt + 12 > this.bytes.length) break;
      const type = this.u16(entryAt + 2);
      const items = this.u32(entryAt + 4);
      const size = (TYPE_SIZE[type] ?? 1) * items;
      const valueAt = size <= 4 ? entryAt + 8 : this.base + this.u32(entryAt + 8);
      entries.push({ tag: this.u16(entryAt), type, count: items, valueAt });
    }
    return entries;
  }
  ascii(entry: Entry): string {
    const end = Math.min(entry.valueAt + entry.count, this.bytes.length);
    return new TextDecoder()
      .decode(this.bytes.subarray(entry.valueAt, end))
      .replace(/\0.*$/s, '')
      .trim();
  }
  number(entry: Entry): number | undefined {
    if (entry.valueAt + 2 > this.bytes.length) return undefined;
    if (entry.type === 3) return this.u16(entry.valueAt);
    if (entry.type === 4) return this.u32(entry.valueAt);
    if (entry.type === 5 && entry.valueAt + 8 <= this.bytes.length) {
      const denominator = this.u32(entry.valueAt + 4);
      return denominator === 0 ? undefined : this.u32(entry.valueAt) / denominator;
    }
    return undefined;
  }
}

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];

/** Offset of the TIFF header in a block that may or may not start with `Exif\0\0`. */
function tiffStart(block: Uint8Array): number {
  return EXIF_HEADER.every((byte, index) => block[index] === byte) ? 6 : 0;
}

function isoDate(exif: string): string | undefined {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(exif);
  return match
    ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`
    : undefined;
}

/** The fields `media_settings.retain_exif_fields` can name; GPS is never read (§8.2.1). */
export function parseExif(block: Uint8Array): ExifSummary {
  const tiff = new Tiff(block, tiffStart(block));
  if (!tiff.valid()) return {};
  const summary: ExifSummary = {};
  let exifPointer = 0;
  for (const entry of tiff.ifd(tiff.u32(tiff.base + 4))) {
    if (entry.tag === 0x010f) summary.Make = tiff.ascii(entry);
    else if (entry.tag === 0x0110) summary.Model = tiff.ascii(entry);
    else if (entry.tag === 0x0112) {
      const value = tiff.number(entry);
      if (value !== undefined) summary.Orientation = value;
    } else if (entry.tag === 0x8769) exifPointer = tiff.number(entry) ?? 0;
  }
  for (const entry of tiff.ifd(exifPointer)) {
    if (entry.tag === 0x829a) {
      const value = tiff.number(entry);
      if (value !== undefined) summary.ExposureTime = value;
    } else if (entry.tag === 0x829d) {
      const value = tiff.number(entry);
      if (value !== undefined) summary.FNumber = value;
    } else if (entry.tag === 0x8827) {
      const value = tiff.number(entry);
      if (value !== undefined) summary.ISO = value;
    } else if (entry.tag === 0x9003) {
      const date = isoDate(tiff.ascii(entry));
      if (date) summary.DateTimeOriginal = date;
    } else if (entry.tag === 0xa434) summary.LensModel = tiff.ascii(entry);
  }
  return summary;
}

/** Keeps only the fields the environment retains, dropping empty ones. */
export function retainExif(
  summary: ExifSummary,
  fields: readonly string[],
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const field of fields) {
    const value = (summary as Record<string, unknown>)[field];
    if (value !== undefined && value !== '' && field !== 'Orientation') kept[field] = value;
  }
  return kept;
}

/**
 * Removes the GPS IFD of an EXIF block in place: its entries and their values are zeroed and the
 * pointer in IFD0 becomes a padding tag, so no GPS IFD is left in the file (AC-F09-02).
 */
export function zeroGps(block: Uint8Array): boolean {
  const tiff = new Tiff(block, tiffStart(block));
  if (!tiff.valid()) return false;
  const ifd0 = tiff.u32(tiff.base + 4);
  const at = tiff.base + ifd0;
  const pointer = tiff.ifd(ifd0).findIndex((entry) => entry.tag === 0x8825);
  if (pointer < 0) return false;
  const entryAt = at + 2 + pointer * 12;
  const gpsOffset = tiff.u32(entryAt + 8);
  const gps = tiff.ifd(gpsOffset);
  for (const entry of gps) {
    const size = (TYPE_SIZE[entry.type] ?? 1) * entry.count;
    if (size > 4) block.fill(0, entry.valueAt, Math.min(entry.valueAt + size, block.length));
  }
  const gpsAt = tiff.base + gpsOffset;
  block.fill(0, gpsAt, Math.min(gpsAt + 2 + gps.length * 12 + 4, block.length));
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  view.setUint16(entryAt, 0xea1c, tiff.littleEndian);
  view.setUint16(entryAt + 2, 7, tiff.littleEndian);
  view.setUint32(entryAt + 4, 4, tiff.littleEndian);
  view.setUint32(entryAt + 8, 0, tiff.littleEndian);
  return true;
}

/** Whether the EXIF block still has a GPS IFD pointer (used by tests and the pipeline check). */
export function hasGps(block: Uint8Array): boolean {
  const tiff = new Tiff(block, tiffStart(block));
  return tiff.valid() && tiff.ifd(tiff.u32(tiff.base + 4)).some((entry) => entry.tag === 0x8825);
}
