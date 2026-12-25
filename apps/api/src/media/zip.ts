import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * F09.8 §8.1.7 / BR-F09-36: a small ZIP reader over the central directory (stored and deflate
 * entries; ZIP64 is not read, so archives and entries stay below 4 GiB). No dependency: the
 * guards (entry count, compression ratio, total size, unsafe paths) sit next to the parsing.
 */

export const ZIP_MAX_ENTRIES = 10_000;
export const ZIP_MAX_TOTAL_RATIO = 20;
export const ZIP_MAX_ENTRY_RATIO = 200;
export const ZIP_MAX_UNCOMPRESSED = 50 * 1024 ** 3;

export class ZipError extends Error {
  constructor(
    readonly code: 'ZIP_INVALID' | 'ZIP_BOMB' | 'ZIP_TOO_MANY_ENTRIES',
    message: string,
  ) {
    super(message);
  }
}

export type ZipEntry = {
  /** The path inside the archive, `/`-separated. */
  path: string;
  compressedBytes: number;
  bytes: number;
  method: number;
  /** Offset of the local file header. */
  offset: number;
};

export type SkippedEntry = { path: string; reason: 'ZIP_ENTRY_UNSAFE' | 'hidden' | 'directory' };

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Paths that leave the target (`..`, absolute, drive letters) are unsafe. */
export function unsafePath(path: string): boolean {
  if (path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:/.test(path)) return true;
  return path.split(/[\\/]/).some((part) => part === '..');
}

/** macOS resource forks, Windows thumbnails and dotfiles (BR-F09-36 `skip_hidden`). */
export function hiddenPath(path: string): boolean {
  const parts = path.split('/');
  if (parts[0] === '__MACOSX') return true;
  const name = parts[parts.length - 1] ?? '';
  return name === '.DS_Store' || name === 'Thumbs.db' || parts.some((part) => part.startsWith('.'));
}

/** Lists the entries and applies the archive-wide guards. */
export function readZip(
  archive: Uint8Array,
  options: { skipHidden: boolean },
): { entries: ZipEntry[]; skipped: SkippedEntry[] } {
  const data = view(archive);
  // The end-of-central-directory record sits in the last 22 + 65 535 bytes.
  let eocd = -1;
  for (let i = archive.byteLength - 22; i >= Math.max(0, archive.byteLength - 65_557); i -= 1) {
    if (data.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('ZIP_INVALID', 'no end of central directory');
  const count = data.getUint16(eocd + 10, true);
  const size = data.getUint32(eocd + 12, true);
  let cursor = data.getUint32(eocd + 16, true);
  if (count > ZIP_MAX_ENTRIES) throw new ZipError('ZIP_TOO_MANY_ENTRIES', String(count));
  if (cursor + size > archive.byteLength) throw new ZipError('ZIP_INVALID', 'directory outside');

  const entries: ZipEntry[] = [];
  const skipped: SkippedEntry[] = [];
  let totalCompressed = 0;
  let totalBytes = 0;
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n += 1) {
    if (cursor + 46 > archive.byteLength || data.getUint32(cursor, true) !== CENTRAL) {
      throw new ZipError('ZIP_INVALID', 'bad central header');
    }
    const method = data.getUint16(cursor + 10, true);
    const compressedBytes = data.getUint32(cursor + 20, true);
    const bytes = data.getUint32(cursor + 24, true);
    const nameLength = data.getUint16(cursor + 28, true);
    const extraLength = data.getUint16(cursor + 30, true);
    const commentLength = data.getUint16(cursor + 32, true);
    const offset = data.getUint32(cursor + 42, true);
    const path = decoder.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith('/')) {
      skipped.push({ path, reason: 'directory' });
      continue;
    }
    if (unsafePath(path)) {
      skipped.push({ path, reason: 'ZIP_ENTRY_UNSAFE' });
      continue;
    }
    if (options.skipHidden && hiddenPath(path)) {
      skipped.push({ path, reason: 'hidden' });
      continue;
    }
    if (method !== 0 && method !== 8) throw new ZipError('ZIP_INVALID', `method ${String(method)}`);
    if (bytes > Math.max(compressedBytes, 1) * ZIP_MAX_ENTRY_RATIO) {
      throw new ZipError('ZIP_BOMB', `entry ratio of ${path}`);
    }
    totalCompressed += compressedBytes;
    totalBytes += bytes;
    entries.push({ path, compressedBytes, bytes, method, offset });
  }
  if (
    totalBytes > ZIP_MAX_UNCOMPRESSED ||
    totalBytes > Math.max(totalCompressed, 1) * ZIP_MAX_TOTAL_RATIO
  ) {
    throw new ZipError('ZIP_BOMB', 'total ratio');
  }
  return { entries, skipped };
}

/** The bytes of one entry; the declared size is enforced while inflating. */
export function extractEntry(archive: Uint8Array, entry: ZipEntry): Uint8Array {
  const data = view(archive);
  if (data.getUint32(entry.offset, true) !== LOCAL) {
    throw new ZipError('ZIP_INVALID', `bad local header of ${entry.path}`);
  }
  const nameLength = data.getUint16(entry.offset + 26, true);
  const extraLength = data.getUint16(entry.offset + 28, true);
  const start = entry.offset + 30 + nameLength + extraLength;
  const compressed = archive.subarray(start, start + entry.compressedBytes);
  if (entry.method === 0) return compressed.slice();
  try {
    // `maxOutputLength` stops a lying header from inflating past what it declared.
    return new Uint8Array(
      inflateRawSync(compressed, { maxOutputLength: Math.max(entry.bytes, 1) }),
    );
  } catch {
    throw new ZipError('ZIP_BOMB', `entry ${entry.path} inflates past its size`);
  }
}

/** `a2.jpg` before `a10.jpg` (spin frames, §8.1.7). */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** RFC 4180 CSV with a header row; returns one record per line keyed by header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((line) => line.some((cell) => cell.trim() !== ''));
  if (!header) return [];
  const keys = header.map((key) => key.trim().replace(/^\uFEFF/, ''));
  return body.map((line) => Object.fromEntries(keys.map((key, i) => [key, line[i]?.trim() ?? ''])));
}

/** 1980-01-01 00:00, the first MS-DOS date: the files carry no time of their own. */
const DOS_DATE = 0x0021;
/** Bit 11: the names are UTF-8. */
const UTF8_NAMES = 0x0800;

/** A deflated ZIP of files held in memory (F14 data exports; no ZIP64, so below 4 GiB). */
export function writeZip(files: readonly { path: string; bytes: Uint8Array }[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const data = deflateRawSync(file.bytes);
    // The fields the local and the central header share, from `version needed` to `extra length`.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(file.bytes), 10);
    common.writeUInt32LE(data.byteLength, 14);
    common.writeUInt32LE(file.bytes.byteLength, 18);
    common.writeUInt16LE(name.byteLength, 22);
    const local = Buffer.alloc(4);
    local.writeUInt32LE(LOCAL, 0);
    const central = Buffer.alloc(6);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    // Comment length, disk, internal and external attributes (all 0), then the local offset.
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    parts.push(local, common, name, data);
    directory.push(central, common, tail, name);
    offset += local.byteLength + common.byteLength + name.byteLength + data.byteLength;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}
