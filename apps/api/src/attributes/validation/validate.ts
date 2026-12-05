import { ApiError, attributeError, decodePublicId, encodePublicId } from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { AttributeAssets, AttributeStoreContext, FileAssetInfo } from '../ports.js';
import { parseInputConfig } from '../rules.js';
import {
  NAIVE_TIMESTAMP,
  RELATIVE_DAYS,
  dateBound,
  hasControlCharacter,
  domainAllowed,
  isEmailAddress,
  parseIsoDate,
  parseTimestamp,
  todayIn,
  urlUniqueKey,
} from './formats.js';
import {
  canonical,
  cmp,
  decimal,
  div,
  isInteger,
  parseDecimal,
  round,
  scaleOf,
  sub,
  wholeDigits,
  type Decimal,
} from './decimal.js';
import {
  BLOCK_TYPES,
  INLINE_MARKS,
  RichTextError,
  sanitizeDocument,
  type BlockType,
  type InlineMark,
} from './sanitize.js';
import { convert, formatWithUnit, hasUnit, isCatalogSystem, toBase, unitsOf } from './units.js';

// F06 §8.2: validation of the values an owner holds in the free-value attributes (plain_text,
// rich_text, numeric, date, date_time, file, url, email). The result is what the assignment
// service (F06.6) writes into `attribute_value`: the typed columns, the generated label (§8.4)
// and the uniqueness key (§8.6).

type AttributeRow = schema.AttributeRow;

export type ValidationAttribute = Pick<
  AttributeRow,
  | 'id'
  | 'slug'
  | 'input_type'
  | 'input_config'
  | 'unit_system'
  | 'unit'
  | 'unit_label'
  | 'is_unique'
  | 'visible_in_storefront'
>;

export type ValidationContext = {
  attribute: ValidationAttribute;
  /** Where errors point: `attributes[2].plain_text`. */
  field: string;
  assets: AttributeAssets;
  store: AttributeStoreContext;
};

export type OwnedColumns = Partial<{
  plain_text: string;
  rich_text: Record<string, unknown>;
  rich_text_plaintext: string;
  numeric_value: string;
  numeric_value_base: string;
  date_value: string;
  date_time_value: string;
  file_asset_id: string;
  url_value: string;
  email_value: string;
}>;

export type OwnedValue = {
  kind: 'owned';
  /** `attribute_value.name` (§8.4). */
  name: string;
  columns: OwnedColumns;
  /** §8.6, set when the attribute is unique. */
  uniqueKey: string | null;
  /** The value in the form the input envelope carries it, normalized (a default is stored as this). */
  normalized: unknown;
};
export type ClearedValue = { kind: 'clear' };
export type ValidatedValue = ClearedValue | OwnedValue;

export const OWNED_TYPES: readonly schema.InputType[] = [
  'plain_text',
  'rich_text',
  'numeric',
  'date',
  'date_time',
  'file',
  'url',
  'email',
];

const MAX_NAME = 255;
const URL_IMPORT_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Errors

function refOf(attribute: ValidationAttribute) {
  return { id: encodePublicId('atr', attribute.id), slug: attribute.slug };
}
const fail = (
  ctx: ValidationContext,
  code: Parameters<typeof attributeError>[0],
  details: Record<string, unknown> = {},
  message?: string,
) => attributeError(code, ctx.field, { attribute: refOf(ctx.attribute), ...details }, message);
const invalid = (ctx: ValidationContext, reason: string, details: Record<string, unknown> = {}) =>
  new ApiError({
    code: 'INVALID',
    field: ctx.field,
    details: { reason, attribute: refOf(ctx.attribute), ...details },
  });

// ---------------------------------------------------------------------------------------------
// Helpers

const charLength = (text: string): number => Array.from(text).length;
const truncate = (text: string, max: number): string => Array.from(text).slice(0, max).join('');

function configOf(ctx: ValidationContext): Record<string, unknown> {
  const parsed = parseInputConfig(ctx.attribute.input_type, ctx.attribute.input_config);
  return 'config' in parsed ? parsed.config : ctx.attribute.input_config;
}

/** `{ "plain_text": … }` → the value; any other envelope is INVALID. */
export function unwrapEnvelope(ctx: ValidationContext, envelope: Record<string, unknown>): unknown {
  const type = ctx.attribute.input_type;
  const keys = Object.keys(envelope);
  if (keys.length !== 1 || keys[0] !== type)
    throw invalid(ctx, 'wrong_input_key', { expected: type });
  return envelope[type];
}

const isEmpty = (raw: unknown): boolean =>
  raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0);

// ---------------------------------------------------------------------------------------------
// The entry point

export async function validateOwnedValue(
  ctx: ValidationContext,
  raw: unknown,
): Promise<ValidatedValue> {
  if (isEmpty(raw)) return { kind: 'clear' };
  const result = await validateByType(ctx, raw);
  if (result.kind === 'owned' && !ctx.attribute.is_unique) return { ...result, uniqueKey: null };
  return result;
}

function validateByType(
  ctx: ValidationContext,
  raw: unknown,
): Promise<ValidatedValue> | ValidatedValue {
  switch (ctx.attribute.input_type) {
    case 'plain_text':
      return plainText(ctx, raw);
    case 'rich_text':
      return richText(ctx, raw);
    case 'numeric':
      return numeric(ctx, raw);
    case 'date':
      return dateValue(ctx, raw);
    case 'date_time':
      return dateTimeValue(ctx, raw);
    case 'file':
      return fileValue(ctx, raw);
    case 'url':
      return urlValue(ctx, raw);
    case 'email':
      return emailValue(ctx, raw);
    case 'dropdown':
    case 'multiselect':
    case 'swatch':
    case 'boolean':
    case 'reference':
    case 'multi_reference':
      throw invalid(ctx, 'not_an_owned_type');
  }
}

// ---------------------------------------------------------------------------------------------
// plain_text (§5.13.5)

const regexCache = new Map<string, RegExp>();

function fullMatch(pattern: string, text: string): boolean {
  let expression = regexCache.get(pattern);
  if (!expression) {
    expression = new RegExp(`^(?:${pattern})$`, 'u');
    regexCache.set(pattern, expression);
  }
  return expression.test(text);
}

function plainText(ctx: ValidationContext, raw: unknown): ValidatedValue {
  if (typeof raw !== 'string') throw invalid(ctx, 'not_text');
  const config = configOf(ctx);
  let text = raw.normalize('NFC').replaceAll('\r\n', '\n');
  if (config['trim'] !== false) text = text.trim();
  if (text === '') return { kind: 'clear' };
  const multiline = config['multiline'] === true;
  if (!multiline && text.includes('\n')) throw invalid(ctx, 'line_breaks_not_allowed');
  if (hasControlCharacter(text, multiline ? [10] : [])) throw invalid(ctx, 'control_characters');
  if (config['transform'] === 'uppercase') text = text.toUpperCase();
  else if (config['transform'] === 'lowercase') text = text.toLowerCase();
  const length = charLength(text);
  const min = Number(config['min_length'] ?? 0);
  const max = Number(config['max_length'] ?? 255);
  if (length < min) throw fail(ctx, 'VALUE_TOO_SHORT', { min, length });
  if (length > max) throw fail(ctx, 'VALUE_TOO_LONG', { max, length });
  const pattern = config['regex'];
  if (typeof pattern === 'string' && pattern !== '' && !fullMatch(pattern, text)) {
    const message = config['regex_message'];
    throw fail(
      ctx,
      'VALUE_PATTERN_MISMATCH',
      { regex: pattern },
      typeof message === 'string' && message !== '' ? message : undefined,
    );
  }
  const label = length > MAX_NAME ? `${truncate(text, MAX_NAME - 1)}…` : text;
  return {
    kind: 'owned',
    name: label,
    columns: { plain_text: text },
    uniqueKey: text.toLowerCase().trim(),
    normalized: text,
  };
}

// ---------------------------------------------------------------------------------------------
// rich_text (§5.13.6)

async function richText(ctx: ValidationContext, raw: unknown): Promise<ValidatedValue> {
  const config = configOf(ctx);
  const allowedBlocks = (config['allowed_blocks'] as BlockType[] | undefined) ?? [
    'paragraph',
    'header',
    'list',
    'quote',
    'delimiter',
  ];
  const allowedInline = (config['allowed_inline'] as InlineMark[] | undefined) ?? [...INLINE_MARKS];
  const headerLevels = (config['header_levels'] as number[] | undefined) ?? [2, 3, 4];
  let sanitized;
  try {
    sanitized = sanitizeDocument(raw, { allowedBlocks, allowedInline, headerLevels });
  } catch (error) {
    if (error instanceof RichTextError) {
      throw invalid(ctx, error.reason, { path: error.path });
    }
    throw error;
  }
  if (sanitized.plaintext === '' && !sanitized.hasMedia) return { kind: 'clear' };
  const max = Number(config['max_length'] ?? 10000);
  const length = charLength(sanitized.plaintext);
  if (length > max) throw fail(ctx, 'VALUE_TOO_LONG', { max, length });
  for (const publicId of sanitized.assetIds) {
    const info = await requireAsset(ctx, publicId);
    if (info.kind !== 'image')
      throw invalid(ctx, 'image_block_needs_an_image', { asset: publicId });
  }
  return {
    kind: 'owned',
    name: sanitized.plaintext === '' ? '…' : truncate(sanitized.plaintext, MAX_NAME),
    columns: { rich_text: sanitized.document, rich_text_plaintext: sanitized.plaintext },
    uniqueKey: null,
    normalized: sanitized.document,
  };
}

export const RICH_TEXT_BLOCK_TYPES: readonly string[] = BLOCK_TYPES;
export const RICH_TEXT_INLINE_MARKS: readonly string[] = INLINE_MARKS;

// ---------------------------------------------------------------------------------------------
// numeric (§5.13.7)

const MAX_NUMERIC_WHOLE_DIGITS = 14; // numeric(20,6)
const MAX_BASE_WHOLE_DIGITS = 21; // numeric(30,9)

function decimalOf(ctx: ValidationContext, raw: unknown): Decimal {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : undefined;
  const parsed = text === undefined ? undefined : parseDecimal(text);
  if (!parsed) throw invalid(ctx, 'not_a_number');
  return parsed;
}

function numeric(ctx: ValidationContext, raw: unknown): ValidatedValue {
  const { attribute } = ctx;
  const config = configOf(ctx);
  const system = attribute.unit_system;
  const places = Number(config['decimal_places'] ?? 2);
  let entered: unknown = raw;
  let enteredUnit: string | undefined;
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const body = raw as { value?: unknown; unit?: unknown };
    entered = body.value;
    if (body.unit !== undefined) {
      if (typeof body.unit !== 'string') throw invalid(ctx, 'unit_not_text');
      enteredUnit = body.unit;
    }
  }
  let value = decimalOf(ctx, entered);

  if (enteredUnit !== undefined && enteredUnit !== attribute.unit) {
    if (!isCatalogSystem(system) || attribute.unit === null || !hasUnit(system, enteredUnit)) {
      throw fail(ctx, 'UNIT_INCOMPATIBLE', {
        unit: enteredUnit,
        unit_system: system,
        allowed: isCatalogSystem(system) ? unitsOf(system) : [],
      });
    }
    value = convert(value, system, enteredUnit, attribute.unit, places);
  } else if (scaleOf(value) > places) {
    throw fail(ctx, 'VALUE_TOO_PRECISE', { decimal_places: places });
  }
  if (config['integer_only'] === true && !isInteger(value)) {
    throw fail(ctx, 'VALUE_TOO_PRECISE', { decimal_places: 0 });
  }
  if (wholeDigits(value) > MAX_NUMERIC_WHOLE_DIGITS) throw invalid(ctx, 'number_too_large');

  const min = typeof config['min'] === 'string' ? decimal(config['min']) : undefined;
  const max = typeof config['max'] === 'string' ? decimal(config['max']) : undefined;
  if ((min && cmp(value, min) < 0) || (max && cmp(value, max) > 0)) {
    throw fail(ctx, 'VALUE_OUT_OF_RANGE', {
      min: min ? canonical(min) : null,
      max: max ? canonical(max) : null,
    });
  }
  if (typeof config['step'] === 'string') {
    const step = decimal(config['step']);
    const steps = div(sub(value, min ?? decimal(0)), step, 12);
    const distance = sub(steps, round(steps, 0));
    if (cmp(distance, decimal('0.000000001')) > 0 || cmp(distance, decimal('-0.000000001')) < 0) {
      throw fail(ctx, 'VALUE_STEP_MISMATCH', { step: canonical(step) });
    }
  }

  const base =
    isCatalogSystem(system) && attribute.unit !== null
      ? toBase(value, system, attribute.unit)
      : round(value, 9);
  if (wholeDigits(base) > MAX_BASE_WHOLE_DIGITS) throw invalid(ctx, 'number_too_large');
  return {
    kind: 'owned',
    name: formatWithUnit(value, places, system, attribute.unit, attribute.unit_label),
    columns: { numeric_value: canonical(value), numeric_value_base: canonical(base) },
    uniqueKey: canonical(base),
    normalized: canonical(value),
  };
}

// ---------------------------------------------------------------------------------------------
// date (§5.13.8) and date_time (§5.13.9)

async function dateValue(ctx: ValidationContext, raw: unknown): Promise<ValidatedValue> {
  if (typeof raw !== 'string') throw invalid(ctx, 'not_a_date');
  const date = parseIsoDate(raw.trim());
  if (!date) throw invalid(ctx, 'not_a_date');
  const config = configOf(ctx);
  const today = todayIn(await ctx.store.timezone(), ctx.store.now());
  const min =
    typeof config['min_date'] === 'string' ? dateBound(config['min_date'], today) : undefined;
  const max =
    typeof config['max_date'] === 'string' ? dateBound(config['max_date'], today) : undefined;
  if ((min && date < min) || (max && date > max)) {
    throw fail(ctx, 'VALUE_OUT_OF_RANGE', { min: min ?? null, max: max ?? null });
  }
  return {
    kind: 'owned',
    name: date,
    columns: { date_value: date },
    uniqueKey: date,
    normalized: date,
  };
}

const iso = (time: Date): string => time.toISOString().replace(/\.000Z$/, 'Z');

function dateTimeValue(ctx: ValidationContext, raw: unknown): ValidatedValue {
  if (typeof raw !== 'string') throw invalid(ctx, 'not_a_timestamp');
  const text = raw.trim();
  if (NAIVE_TIMESTAMP.test(text)) throw invalid(ctx, 'timezone_offset_required');
  const parsed = parseTimestamp(text);
  if (!parsed) throw invalid(ctx, 'not_a_timestamp');
  const config = configOf(ctx);
  const time = new Date(parsed);
  time.setUTCMilliseconds(0);
  if (config['precision'] !== 'second') time.setUTCSeconds(0);
  const now = ctx.store.now();
  const bound = (spec: unknown): Date | undefined => {
    if (typeof spec !== 'string') return undefined;
    const relative = RELATIVE_DAYS.exec(spec);
    if (relative?.[1] === 'now') {
      const days =
        relative[3] === undefined ? 0 : Number(relative[3]) * (relative[2] === '-' ? -1 : 1);
      return new Date(now.getTime() + days * 86_400_000);
    }
    return parseTimestamp(spec);
  };
  const min = bound(config['min']);
  const max = bound(config['max']);
  if ((min && time < min) || (max && time > max)) {
    throw fail(ctx, 'VALUE_OUT_OF_RANGE', {
      min: min ? iso(min) : null,
      max: max ? iso(max) : null,
    });
  }
  return {
    kind: 'owned',
    name: iso(time),
    columns: { date_time_value: iso(time) },
    uniqueKey: null,
    normalized: iso(time),
  };
}

// ---------------------------------------------------------------------------------------------
// file (§5.13.10)

const EXECUTABLE_TYPES: ReadonlySet<string> = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  'application/x-executable',
  'application/x-sh',
  'application/x-csh',
  'application/x-bat',
  'application/x-msi',
  'application/x-apple-diskimage',
  'application/java-archive',
  'application/x-httpd-php',
]);

export const isExecutableType = (mime: string): boolean =>
  EXECUTABLE_TYPES.has(mime.toLowerCase().split(';')[0]?.trim() ?? '');

export function mimeMatches(mime: string, patterns: readonly string[]): boolean {
  const type = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  return patterns.some((pattern) => {
    const wanted = pattern.toLowerCase();
    if (wanted === '*/*' || wanted === type) return true;
    return wanted.endsWith('/*') && type.startsWith(wanted.slice(0, -1));
  });
}

async function requireAsset(ctx: ValidationContext, publicId: string): Promise<FileAssetInfo> {
  const id = decodePublicId('ast', publicId);
  const info = id === undefined ? null : await ctx.assets.lookupFile(id);
  if (!info) throw new ApiError({ code: 'NOT_FOUND', field: ctx.field });
  if (info.status !== 'ready') {
    throw fail(ctx, 'ASSET_NOT_READY', { asset: publicId, status: info.status });
  }
  return info;
}

async function fileValue(ctx: ValidationContext, raw: unknown): Promise<ValidatedValue> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid(ctx, 'not_a_file');
  const body = raw as { asset?: unknown; url?: unknown };
  let info: FileAssetInfo;
  if (typeof body.asset === 'string') {
    const id = decodePublicId('ast', body.asset);
    const found = id === undefined ? null : await ctx.assets.lookupFile(id);
    if (!found) throw new ApiError({ code: 'NOT_FOUND', field: ctx.field });
    info = found;
  } else if (typeof body.url === 'string') {
    let target: URL;
    try {
      target = new URL(body.url);
    } catch {
      throw invalid(ctx, 'not_a_url');
    }
    if (target.protocol !== 'https:') throw invalid(ctx, 'url_scheme_not_allowed');
    const imported = await ctx.assets.importFromUrl(target.href, URL_IMPORT_BYTES);
    if (imported.status === 'pending') {
      throw fail(ctx, 'ASSET_NOT_READY', { upload_session: imported.sessionId });
    }
    info = imported.asset;
  } else {
    throw invalid(ctx, 'asset_or_url_required');
  }
  const config = configOf(ctx);
  if (info.status !== 'ready') throw fail(ctx, 'ASSET_NOT_READY', { status: info.status });
  const patterns = (config['allowed_mime_types'] as string[] | undefined) ?? ['*/*'];
  const kinds = (config['allowed_asset_kinds'] as string[] | undefined) ?? [];
  if (
    isExecutableType(info.mimeType) ||
    !mimeMatches(info.mimeType, patterns) ||
    (kinds.length > 0 && !kinds.includes(info.kind))
  ) {
    throw fail(ctx, 'FILE_TYPE_NOT_ALLOWED', { mime_type: info.mimeType });
  }
  const maxBytes = Number(config['max_file_size_bytes'] ?? 20 * 1024 * 1024);
  if (info.bytes > maxBytes)
    throw fail(ctx, 'FILE_TOO_LARGE', { max_bytes: maxBytes, bytes: info.bytes });
  if (ctx.attribute.visible_in_storefront && info.isPrivate) throw fail(ctx, 'FILE_NOT_PUBLIC');
  return {
    kind: 'owned',
    name: truncate(info.filename, MAX_NAME) || '…',
    columns: { file_asset_id: info.id },
    uniqueKey: null,
    normalized: { asset: encodePublicId('ast', info.id) },
  };
}

// ---------------------------------------------------------------------------------------------
// url (§5.13.13) and email (§5.13.14)

function urlValue(ctx: ValidationContext, raw: unknown): ValidatedValue {
  if (typeof raw !== 'string') throw invalid(ctx, 'not_a_url');
  const text = raw.trim();
  if (text === '') return { kind: 'clear' };
  const config = configOf(ctx);
  const maxLength = Number(config['max_length'] ?? 2048);
  if (charLength(text) > maxLength) throw fail(ctx, 'VALUE_TOO_LONG', { max: maxLength });
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(ctx, 'not_a_url');
  }
  const schemes = (config['allowed_schemes'] as string[] | undefined) ?? ['https'];
  if (!schemes.includes(url.protocol.slice(0, -1))) {
    throw fail(ctx, 'URL_SCHEME_NOT_ALLOWED', { allowed: schemes });
  }
  if (url.username !== '' || url.password !== '') throw invalid(ctx, 'credentials_not_allowed');
  if (url.hostname === '') throw invalid(ctx, 'not_a_url');
  const domains = config['allowed_domains'] as string[] | undefined;
  if (domains && domains.length > 0 && !domainAllowed(url.hostname, domains)) {
    throw fail(ctx, 'URL_DOMAIN_NOT_ALLOWED', { allowed: domains });
  }
  const label = url.href.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const key = urlUniqueKey(url.href);
  return {
    kind: 'owned',
    name: truncate(label, MAX_NAME),
    columns: { url_value: url.href },
    uniqueKey: key,
    normalized: url.href,
  };
}

function emailValue(ctx: ValidationContext, raw: unknown): ValidatedValue {
  if (typeof raw !== 'string') throw invalid(ctx, 'not_an_email');
  const address = raw.trim();
  if (address === '') return { kind: 'clear' };
  if (!isEmailAddress(address)) throw invalid(ctx, 'not_an_email');
  const config = configOf(ctx);
  const domains = config['allowed_domains'] as string[] | undefined;
  const domain = address.slice(address.lastIndexOf('@') + 1);
  if (domains && domains.length > 0 && !domainAllowed(domain, domains)) {
    throw fail(ctx, 'EMAIL_DOMAIN_NOT_ALLOWED', { allowed: domains });
  }
  return {
    kind: 'owned',
    name: address,
    columns: { email_value: address },
    uniqueKey: address.toLowerCase(),
    normalized: address,
  };
}
