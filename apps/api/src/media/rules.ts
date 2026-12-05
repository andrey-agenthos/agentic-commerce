import { createHash } from 'node:crypto';

/** Serbian Cyrillic and the Latin letters of bs/hr/sr that NFKD does not decompose. */
const TRANSLITERATION: Readonly<Record<string, string>> = {
  đ: 'dj',
  ђ: 'dj',
  љ: 'lj',
  њ: 'nj',
  џ: 'dz',
  ж: 'z',
  ч: 'c',
  ш: 's',
  ћ: 'c',
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  з: 'z',
  и: 'i',
  ј: 'j',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'c',
  ł: 'l',
  ø: 'o',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
};

export const SEO_FILENAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SEO_FILENAME_MAX = 120;

/** BR-F09-04: slugify, transliterate, at most 120 characters; `asset` when nothing is left. */
export function slugifyFilename(text: string): string {
  const lower = text.toLowerCase();
  let out = '';
  for (const char of lower) out += TRANSLITERATION[char] ?? char;
  const slug = out
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SEO_FILENAME_MAX)
    .replace(/-+$/g, '');
  return slug === '' ? 'asset' : slug;
}

/** The name an upload gets: the filename without its extension (§5.1 `name`). */
export function nameFromFilename(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const trimmed = base.trim().slice(0, 255);
  return trimmed === '' ? 'Untitled' : trimmed;
}

const TAG_CHARS = /^[\p{L}\p{N} _\-.:/]+$/u;

/** §5.6 / BR-F09-23: trimmed, lowercased, whitespace collapsed; null when it is not a valid tag. */
export function normalizeTag(input: string): string | null {
  const tag = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (tag.length < 1 || tag.length > 64 || !TAG_CHARS.test(tag)) return null;
  return tag;
}

/** §5.1 `orientation`: within 2 % of square counts as square. */
export function orientationOf(
  width: number | null,
  height: number | null,
): 'landscape' | 'portrait' | 'square' | null {
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  if (Math.abs(width - height) / Math.max(width, height) <= 0.02) return 'square';
  return width > height ? 'landscape' : 'portrait';
}

/** §5.2 `source_hash`: sha256 of the default-locale `alt|title|caption|description`. */
export function sourceHash(text: {
  alt: string | null;
  title: string | null;
  caption: string | null;
  description: string | null;
}): string {
  return createHash('sha256')
    .update(
      [text.alt ?? '', text.title ?? '', text.caption ?? '', text.description ?? ''].join('|'),
    )
    .digest('hex');
}

/** §7.4: `none` without a date, `expired` when it is past, `expiring` inside the warning window. */
export function licenseStatusOf(
  expiresOn: string | null,
  warningDays: number,
  today: string,
): 'none' | 'valid' | 'expiring' | 'expired' {
  if (expiresOn === null) return 'none';
  if (expiresOn < today) return 'expired';
  const days = (Date.parse(expiresOn) - Date.parse(today)) / 86_400_000;
  return days <= warningDays ? 'expiring' : 'valid';
}

/** The keys of `media_details` a client may change per kind (§9.2 `asset.update`). */
export const EDITABLE_MEDIA_DETAILS: Readonly<Record<string, readonly string[]>> = {
  video: ['poster', 'loop_clip'],
  model_3d: ['ar', 'camera', 'environment_image'],
  spin_360: ['autoplay', 'autoplay_speed_ms', 'direction', 'loop', 'initial_frame', 'zoom_enabled'],
  external_video: ['aspect_ratio', 'start_s', 'autoplay_muted', 'controls'],
};

/** System folders that can never serve public files (BR-F09-13). */
export const PRIVATE_ONLY_FOLDER_KEYS: ReadonlySet<string> = new Set([
  'imports',
  'exports',
  'invoices',
  'labels',
]);

export const MAX_FOLDER_DEPTH = 7;
export const TREE_RECURSION_LIMIT = 10_000;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** `media_settings.media_path_token`: 10 random base62 characters. */
export function randomPathToken(randomBytes: (size: number) => Uint8Array): string {
  const bytes = randomBytes(10);
  let out = '';
  for (const byte of bytes) out += BASE62.charAt(byte % 62);
  return out;
}

/** Escapes `%`, `_` and `\` for a `LIKE` pattern. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// ---------------------------------------------------------------------------------------------
// Uploads (F09.2)

type MimeMatrix = Record<string, readonly string[]>;
const MIME_KIND_ORDER = ['image', 'video', 'audio', 'document', 'model_3d', 'other'] as const;

function mimeMatches(pattern: string, mime: string): boolean {
  return pattern.endsWith('*') ? mime.startsWith(pattern.slice(0, -1)) : pattern === mime;
}

/**
 * The kind a MIME type belongs to under the environment's allow-list (§8.1.1, §8.1.2), or null
 * when no kind allows it. `application/octet-stream` is only in `other`.
 */
export function kindOfMime(
  allowed: MimeMatrix,
  mime: string,
): (typeof MIME_KIND_ORDER)[number] | null {
  const type = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  for (const kind of MIME_KIND_ORDER) {
    if ((allowed[kind] ?? []).some((pattern) => mimeMatches(pattern, type))) return kind;
  }
  return null;
}

/** The object-store key part of a filename: no path, no control or odd characters, ≤ 120. */
export function storageFilename(filename: string): string {
  const base = (filename.split(/[/\\]/).pop() ?? '').normalize('NFKC');
  const cleaned = base.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._]+/, '');
  const extension = /\.[A-Za-z0-9]{1,10}$/.exec(cleaned)?.[0] ?? '';
  const stem = cleaned.slice(0, cleaned.length - extension.length).slice(0, 110 - extension.length);
  return `${stem === '' ? 'file' : stem}${extension.toLowerCase()}`;
}

export function extensionOf(filename: string): string | null {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(filename);
  return match?.[1] ? match[1].toLowerCase() : null;
}

const MIB = 1024 * 1024;
export const MULTIPART_MIN_PART = 5 * MIB;
export const MULTIPART_MAX_PART = 100 * MIB;
export const MULTIPART_MAX_PARTS = 10_000;

/** §8.1.5: part size and count of a multipart upload; null when no valid plan exists. */
export function multipartPlan(
  declaredBytes: number,
  requestedPartSize?: number,
): { partSize: number; partCount: number } | null {
  const partSize =
    requestedPartSize ??
    Math.ceil(
      Math.min(
        MULTIPART_MAX_PART,
        Math.max(8 * MIB, Math.ceil(declaredBytes / MULTIPART_MAX_PARTS)),
      ) / MIB,
    ) * MIB;
  if (partSize < MULTIPART_MIN_PART || partSize > MULTIPART_MAX_PART) return null;
  const partCount = Math.max(1, Math.ceil(declaredBytes / partSize));
  return partCount > MULTIPART_MAX_PARTS ? null : { partSize, partCount };
}

/** The numbers 1..count that `parts` does not cover. */
export function missingParts(count: number, parts: readonly { n: number }[]): number[] {
  const have = new Set(parts.map((part) => part.n));
  const missing: number[] = [];
  for (let n = 1; n <= count; n += 1) if (!have.has(n)) missing.push(n);
  return missing;
}
