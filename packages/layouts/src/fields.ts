import { BLOCK_TYPES, normalizeDocument, RichTextError } from '@commerce/rich-text';
import {
  FIELD_TYPES,
  KEY_PATTERN,
  LIMITS,
  type FieldSpec,
  type FieldType,
  type Issue,
} from './types.js';
import { charLength, isRecord, join, newNodeId, type Issues, type Json } from './util.js';

// ---------------------------------------------------------------------------------------------
// §8.2 field specs (checked at push)
// ---------------------------------------------------------------------------------------------

const COMMON = ['type', 'required', 'label', 'help', 'translatable', 'deprecated', 'default'];
const OPTIONS: Record<FieldType, readonly string[]> = {
  text: ['max', 'multiline', 'pattern'],
  rich_text: ['blocks', 'max_bytes'],
  number: ['min', 'max', 'step', 'integer'],
  boolean: [],
  select: ['options'],
  date_time: ['min', 'max'],
  asset: ['kinds', 'aspect_ratio', 'min_width', 'min_height', 'alt'],
  link: ['allow', 'entity_types', 'label_max', 'name'],
  product: ['allow_variant'],
  product_list: ['sources', 'min', 'max', 'sorts', 'exclude_out_of_stock'],
  category: [],
  collection: [],
  brand: [],
  page: ['page_types'],
  list: ['item', 'min', 'max'],
};
const TRANSLATABLE: readonly FieldType[] = ['text', 'rich_text', 'asset', 'link'];

/** F09 asset kinds. */
export const ASSET_KINDS = [
  'image',
  'video',
  'external_video',
  'audio',
  'document',
  'model_3d',
  'spin_360',
  'other',
];
/** §8.2 `rich_text.blocks`: the F21 catalog minus these. */
export const RICH_TEXT_EXCLUDED = ['html', 'columns', 'accordion', 'product_grid'] as const;
export const RICH_TEXT_ALLOWED: readonly string[] = BLOCK_TYPES.filter(
  (type) => !(RICH_TEXT_EXCLUDED as readonly string[]).includes(type),
);
export const LINK_ENTITY_TYPES = ['product', 'category', 'collection', 'brand', 'page'] as const;
export const PRODUCT_LIST_SOURCES = ['manual', 'collection', 'category'] as const;
const LINK_ALLOW = ['entity', 'path', 'url'];
const LABEL_MODES = ['none', 'optional', 'required'];

const ASPECT = /^([1-9]\d{0,2}):([1-9]\d{0,2})$/;
export function parseAspect(text: string): number | null {
  const match = ASPECT.exec(text);
  return match ? Number(match[1]) / Number(match[2]) : null;
}

const isInt = (value: unknown): value is number => Number.isInteger(value);
const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function checkLabelMap(value: unknown, path: string, max: number, issues: Issues): void {
  if (value === undefined) return;
  if (!isRecord(value)) return issues.invalid(path, 'label_map');
  if (typeof value['en'] !== 'string') issues.add('REQUIRED', join(path, 'en'));
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text !== 'string' || text.length > max || text.length === 0) {
      issues.invalid(join(path, locale), 'label_text', { max });
    }
  }
}
export const checkLabel = (value: unknown, path: string, issues: Issues): void =>
  checkLabelMap(value, path, LIMITS.labelChars, issues);
export const checkHelp = (value: unknown, path: string, issues: Issues): void =>
  checkLabelMap(value, path, LIMITS.helpChars, issues);

/** Validates the field specs of one block or section (and the `item` of a list, one level deep). */
export function checkFieldSpecs(
  fields: unknown,
  path: string,
  issues: Issues,
  nested = false,
): void {
  if (fields === undefined) return;
  if (!isRecord(fields)) return issues.invalid(path, 'object');
  const keys = Object.keys(fields);
  if (keys.length > LIMITS.fields) {
    issues.add('TOO_MANY_ITEMS', path, { max: LIMITS.fields });
  }
  for (const key of keys) {
    const here = join(path, key);
    if (!KEY_PATTERN.test(key)) {
      issues.invalid(here, 'key_format');
      continue;
    }
    checkFieldSpec(fields[key], here, issues, nested);
  }
}

function checkFieldSpec(raw: unknown, path: string, issues: Issues, nested: boolean): void {
  if (!isRecord(raw)) return issues.invalid(path, 'object');
  const type = raw['type'];
  if (typeof type !== 'string' || !(FIELD_TYPES as readonly string[]).includes(type)) {
    return issues.invalid(join(path, 'type'), 'field_type_unknown', { type: String(type) });
  }
  const fieldType = type as FieldType;
  const allowed = new Set([...COMMON, ...OPTIONS[fieldType]]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) issues.invalid(join(path, key), 'unknown_key');
  }
  for (const key of ['required', 'translatable', 'deprecated'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') {
      issues.invalid(join(path, key), 'boolean');
    }
  }
  if (raw['translatable'] === true && !TRANSLATABLE.includes(fieldType)) {
    issues.invalid(join(path, 'translatable'), 'translatable_not_allowed');
  }
  // A link's `label` is its label mode (`none|optional|required`, §8.1 example) and its
  // field label is `name`; elsewhere `label` is a locale map.
  if (fieldType === 'link' && typeof raw['label'] === 'string') {
    if (!LABEL_MODES.includes(raw['label'])) issues.invalid(join(path, 'label'), 'label_mode');
  } else {
    checkLabel(raw['label'], join(path, 'label'), issues);
  }
  checkHelp(raw['help'], join(path, 'help'), issues);

  const bound = (key: string, min: number, max: number) => {
    const value = raw[key];
    if (value !== undefined && (!isInt(value) || value < min || value > max)) {
      issues.invalid(join(path, key), 'range', { min, max });
    }
  };
  switch (fieldType) {
    case 'text':
      bound('max', 1, LIMITS.textMax);
      if (raw['multiline'] !== undefined && typeof raw['multiline'] !== 'boolean') {
        issues.invalid(join(path, 'multiline'), 'boolean');
      }
      if (raw['pattern'] !== undefined) {
        const pattern = raw['pattern'];
        let ok = typeof pattern === 'string' && pattern.length <= 200;
        if (ok) {
          try {
            new RegExp(pattern as string, 'u');
          } catch {
            ok = false;
          }
        }
        if (!ok) issues.invalid(join(path, 'pattern'), 'pattern');
      }
      if (raw['default'] !== undefined && typeof raw['default'] !== 'string') {
        issues.invalid(join(path, 'default'), 'string');
      }
      break;
    case 'rich_text': {
      bound('max_bytes', 1, LIMITS.richTextBytes);
      const blocks = raw['blocks'];
      if (blocks !== undefined) {
        if (!isStringList(blocks)) issues.invalid(join(path, 'blocks'), 'string_list');
        else {
          blocks.forEach((block, index) => {
            if (!RICH_TEXT_ALLOWED.includes(block)) {
              issues.invalid(join(path, `blocks[${String(index)}]`), 'rich_text_block_forbidden', {
                block,
              });
            }
          });
        }
      }
      break;
    }
    case 'number': {
      for (const key of ['min', 'max', 'step']) {
        if (raw[key] !== undefined && !isNum(raw[key])) issues.invalid(join(path, key), 'number');
      }
      if (raw['step'] !== undefined && isNum(raw['step']) && raw['step'] <= 0) {
        issues.invalid(join(path, 'step'), 'range');
      }
      if (isNum(raw['min']) && isNum(raw['max']) && raw['min'] > raw['max']) {
        issues.invalid(join(path, 'min'), 'min_above_max');
      }
      if (raw['integer'] !== undefined && typeof raw['integer'] !== 'boolean') {
        issues.invalid(join(path, 'integer'), 'boolean');
      }
      if (raw['default'] !== undefined && !isNum(raw['default'])) {
        issues.invalid(join(path, 'default'), 'number');
      }
      break;
    }
    case 'category':
    case 'collection':
    case 'brand':
      break;
    case 'boolean':
      if (raw['default'] !== undefined && typeof raw['default'] !== 'boolean') {
        issues.invalid(join(path, 'default'), 'boolean');
      }
      break;
    case 'select': {
      const options = raw['options'];
      if (!Array.isArray(options) || options.length === 0) {
        issues.add(options === undefined ? 'REQUIRED' : 'INVALID', join(path, 'options'));
        break;
      }
      if (options.length > LIMITS.selectOptions) {
        issues.add('TOO_MANY_ITEMS', join(path, 'options'), { max: LIMITS.selectOptions });
      }
      const seen = new Set<string>();
      options.forEach((option: unknown, index) => {
        const here = join(path, `options[${String(index)}]`);
        if (!isRecord(option) || typeof option['value'] !== 'string' || option['value'] === '') {
          return issues.invalid(here, 'option');
        }
        if (seen.has(option['value'])) issues.invalid(here, 'duplicate_option');
        seen.add(option['value']);
        checkLabel(option['label'], join(here, 'label'), issues);
      });
      if (
        raw['default'] !== undefined &&
        (typeof raw['default'] !== 'string' || !seen.has(raw['default']))
      ) {
        issues.invalid(join(path, 'default'), 'unknown_option');
      }
      break;
    }
    case 'date_time':
      for (const key of ['min', 'max'] as const) {
        const value = raw[key];
        if (value !== undefined && (typeof value !== 'string' || !isIsoUtc(value))) {
          issues.invalid(join(path, key), 'iso_date_time');
        }
      }
      break;
    case 'asset': {
      const kinds = raw['kinds'];
      if (kinds !== undefined) {
        if (
          !isStringList(kinds) ||
          kinds.length === 0 ||
          kinds.some((k) => !ASSET_KINDS.includes(k))
        ) {
          issues.invalid(join(path, 'kinds'), 'asset_kinds');
        }
      }
      const ratio = raw['aspect_ratio'];
      const ratios = ratio === undefined ? [] : Array.isArray(ratio) ? ratio : [ratio];
      ratios.forEach((entry, index) => {
        if (typeof entry !== 'string' || parseAspect(entry) === null) {
          issues.invalid(
            join(path, Array.isArray(ratio) ? `aspect_ratio[${String(index)}]` : 'aspect_ratio'),
            'aspect_ratio',
          );
        }
      });
      bound('min_width', 1, 20000);
      bound('min_height', 1, 20000);
      if (raw['alt'] !== undefined && raw['alt'] !== 'optional' && raw['alt'] !== 'required') {
        issues.invalid(join(path, 'alt'), 'alt');
      }
      break;
    }
    case 'link': {
      const allow = raw['allow'];
      if (allow !== undefined) {
        if (
          !isStringList(allow) ||
          allow.length === 0 ||
          allow.some((a) => !LINK_ALLOW.includes(a))
        ) {
          issues.invalid(join(path, 'allow'), 'link_allow');
        }
      }
      const types = raw['entity_types'];
      if (types !== undefined) {
        if (
          !isStringList(types) ||
          types.some((t) => !(LINK_ENTITY_TYPES as readonly string[]).includes(t))
        ) {
          issues.invalid(join(path, 'entity_types'), 'entity_types');
        }
      }
      bound('label_max', 1, 200);
      checkLabel(raw['name'], join(path, 'name'), issues);
      break;
    }
    case 'product':
      if (raw['allow_variant'] !== undefined && typeof raw['allow_variant'] !== 'boolean') {
        issues.invalid(join(path, 'allow_variant'), 'boolean');
      }
      break;
    case 'product_list': {
      const sources = raw['sources'];
      if (sources !== undefined) {
        if (
          !isStringList(sources) ||
          sources.length === 0 ||
          sources.some((s) => !(PRODUCT_LIST_SOURCES as readonly string[]).includes(s))
        ) {
          issues.invalid(join(path, 'sources'), 'sources');
        }
      }
      bound('min', 0, LIMITS.productListMax);
      bound('max', 1, LIMITS.productListMax);
      if (isInt(raw['min']) && isInt(raw['max']) && raw['min'] > raw['max']) {
        issues.invalid(join(path, 'min'), 'min_above_max');
      }
      if (raw['sorts'] !== undefined && !isStringList(raw['sorts'])) {
        issues.invalid(join(path, 'sorts'), 'string_list');
      }
      if (
        raw['exclude_out_of_stock'] !== undefined &&
        typeof raw['exclude_out_of_stock'] !== 'boolean'
      ) {
        issues.invalid(join(path, 'exclude_out_of_stock'), 'boolean');
      }
      break;
    }
    case 'page':
      if (raw['page_types'] !== undefined && !isStringList(raw['page_types'])) {
        issues.invalid(join(path, 'page_types'), 'string_list');
      }
      break;
    case 'list': {
      bound('min', 0, LIMITS.listMax);
      bound('max', 1, LIMITS.listMax);
      if (isInt(raw['min']) && isInt(raw['max']) && raw['min'] > raw['max']) {
        issues.invalid(join(path, 'min'), 'min_above_max');
      }
      const item = raw['item'];
      if (!isRecord(item)) {
        issues.add(item === undefined ? 'REQUIRED' : 'INVALID', join(path, 'item'));
      } else if (nested) {
        issues.invalid(path, 'list_nested');
      } else {
        checkFieldSpecs(item, join(path, 'item'), issues, true);
      }
      break;
    }
    default:
      break;
  }
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
function isIsoUtc(value: string): boolean {
  return ISO_UTC.test(value) && !Number.isNaN(Date.parse(value));
}

// ---------------------------------------------------------------------------------------------
// Field values (§8.2 stored value, BR-F27-10, BR-F27-15)
// ---------------------------------------------------------------------------------------------

export type EntityKind = (typeof LINK_ENTITY_TYPES)[number];
/** What a value points at; the caller looks the facts up and calls `checkReferences`. */
export type Reference =
  | {
      kind: 'asset';
      path: string;
      asset_id: string;
      kinds: string[];
      aspect_ratio: string[];
      min_width?: number;
      min_height?: number;
    }
  | { kind: 'entity'; path: string; entity_type: EntityKind | 'variant'; id: string };

export type ValueContext = {
  phase: 'write' | 'publish';
  issues: Issues;
  warnings: Issue[];
  references: Reference[];
  /** Ids that exist in the previous document: list items keep them, new ones get fresh ids (BR-F27-13). */
  previousIds: ReadonlySet<string>;
  newId: () => string;
};

const BASE62_22 = /^[0-9A-Za-z]{22}$/;
const isPublicId = (prefix: string, value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith(`${prefix}_`) &&
  BASE62_22.test(value.slice(prefix.length + 1));
export const ENTITY_PREFIX: Record<EntityKind | 'variant', string> = {
  product: 'prd',
  variant: 'var',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};

function exactKeys(value: Json, allowed: readonly string[], path: string, ctx: ValueContext): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) ctx.issues.invalid(join(path, key), 'unknown_key');
  }
}

/** The fields of one node. Unknown fields are rejected, not stripped (BR-F27-10). */
export function validateFields(
  specs: Record<string, FieldSpec> | undefined,
  values: unknown,
  path: string,
  ctx: ValueContext,
): Json {
  const out: Json = {};
  if (values === undefined) values = {};
  if (!isRecord(values)) {
    ctx.issues.invalid(path, 'object');
    return out;
  }
  const defined = specs ?? {};
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(defined, key)) ctx.issues.invalid(join(path, key), 'field_unknown');
  }
  for (const [key, spec] of Object.entries(defined)) {
    const here = join(path, key);
    const value = values[key];
    if (value === undefined || value === null) {
      if (ctx.phase === 'publish' && spec['required'] === true) ctx.issues.add('REQUIRED', here);
      continue;
    }
    const normalized = validateValue(spec, value, here, ctx);
    if (normalized !== undefined) out[key] = normalized;
    if (ctx.phase === 'publish') checkPublishRules(spec, normalized ?? value, here, ctx);
  }
  return out;
}

/** Rules that only apply when publishing: minimums and required parts of a value. */
function checkPublishRules(spec: FieldSpec, value: unknown, path: string, ctx: ValueContext): void {
  if (spec.type === 'list' && Array.isArray(value)) {
    const min = typeof spec['min'] === 'number' ? spec['min'] : 0;
    if (value.length < min) ctx.issues.add('REQUIRED', path, { min });
  }
  if (spec.type === 'product_list' && isRecord(value) && value['source'] === 'manual') {
    // A required list needs a product: an empty choice would show nothing.
    const least = spec['required'] === true ? 1 : 0;
    const min = typeof spec['min'] === 'number' ? spec['min'] : least;
    const count = Array.isArray(value['product_ids']) ? value['product_ids'].length : 0;
    if (count < min) ctx.issues.add('REQUIRED', path, { min });
  }
  if (spec.type === 'link' && isRecord(value) && spec['label'] === 'required') {
    if (typeof value['label'] !== 'string' || value['label'] === '') {
      ctx.issues.add('REQUIRED', join(path, 'label'));
    }
  }
  if (spec.type === 'asset' && spec['alt'] === 'required' && isRecord(value)) {
    if (typeof value['alt_override'] !== 'string' || value['alt_override'] === '') {
      ctx.issues.add('REQUIRED', join(path, 'alt_override'));
    }
  }
}

function validateValue(spec: FieldSpec, value: unknown, path: string, ctx: ValueContext): unknown {
  const { issues } = ctx;
  switch (spec.type) {
    case 'text': {
      if (typeof value !== 'string') return issues.invalid(path, 'string');
      const max = typeof spec['max'] === 'number' ? spec['max'] : LIMITS.textMax;
      if (charLength(value) > max) return issues.invalid(path, 'max_length', { max });
      if (spec['multiline'] !== true && /[\r\n]/.test(value)) {
        return issues.invalid(path, 'multiline_not_allowed');
      }
      if (typeof spec['pattern'] === 'string' && !new RegExp(spec['pattern'], 'u').test(value)) {
        return issues.invalid(path, 'pattern');
      }
      return value;
    }
    case 'rich_text':
      return validateRichText(spec, value, path, ctx);
    case 'number': {
      if (!isNum(value)) return issues.invalid(path, 'number');
      if (spec['integer'] === true && !Number.isInteger(value)) {
        return issues.invalid(path, 'integer');
      }
      if (isNum(spec['min']) && value < spec['min']) {
        return issues.invalid(path, 'min', { min: spec['min'] });
      }
      if (isNum(spec['max']) && value > spec['max']) {
        return issues.invalid(path, 'max', { max: spec['max'] });
      }
      if (isNum(spec['step'])) {
        const base = isNum(spec['min']) ? spec['min'] : 0;
        const steps = (value - base) / spec['step'];
        if (Math.abs(steps - Math.round(steps)) > 1e-9) {
          return issues.invalid(path, 'step', { step: spec['step'] });
        }
      }
      return value;
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : void issues.invalid(path, 'boolean');
    case 'select': {
      const options = Array.isArray(spec['options']) ? (spec['options'] as Json[]) : [];
      if (typeof value !== 'string' || !options.some((option) => option['value'] === value)) {
        return issues.invalid(path, 'unknown_option');
      }
      return value;
    }
    case 'date_time': {
      if (typeof value !== 'string' || !isIsoUtc(value))
        return issues.invalid(path, 'iso_date_time');
      const time = Date.parse(value);
      if (typeof spec['min'] === 'string' && time < Date.parse(spec['min'])) {
        return issues.invalid(path, 'min', { min: spec['min'] });
      }
      if (typeof spec['max'] === 'string' && time > Date.parse(spec['max'])) {
        return issues.invalid(path, 'max', { max: spec['max'] });
      }
      return value;
    }
    case 'asset': {
      if (!isRecord(value)) return issues.invalid(path, 'object');
      exactKeys(value, ['asset_id', 'alt_override'], path, ctx);
      if (!isPublicId('ast', value['asset_id'])) {
        return issues.invalid(join(path, 'asset_id'), 'asset_id');
      }
      if (
        value['alt_override'] !== undefined &&
        (typeof value['alt_override'] !== 'string' || value['alt_override'].length > 512)
      ) {
        issues.invalid(join(path, 'alt_override'), 'alt_override');
      }
      const ratio = spec['aspect_ratio'];
      ctx.references.push({
        kind: 'asset',
        path,
        asset_id: value['asset_id'],
        kinds: Array.isArray(spec['kinds']) ? (spec['kinds'] as string[]) : [],
        aspect_ratio:
          ratio === undefined
            ? []
            : Array.isArray(ratio)
              ? (ratio as string[])
              : typeof ratio === 'string'
                ? [ratio]
                : [],
        ...(typeof spec['min_width'] === 'number' ? { min_width: spec['min_width'] } : {}),
        ...(typeof spec['min_height'] === 'number' ? { min_height: spec['min_height'] } : {}),
      });
      return value;
    }
    case 'link':
      return validateLink(spec, value, path, ctx);
    case 'product': {
      if (!isRecord(value)) return issues.invalid(path, 'object');
      exactKeys(value, ['product_id', 'variant_id'], path, ctx);
      if (!isPublicId('prd', value['product_id'])) {
        return issues.invalid(join(path, 'product_id'), 'product_id');
      }
      ctx.references.push({
        kind: 'entity',
        path,
        entity_type: 'product',
        id: value['product_id'],
      });
      if (value['variant_id'] !== undefined) {
        if (spec['allow_variant'] !== true)
          return issues.invalid(join(path, 'variant_id'), 'variant_not_allowed');
        if (!isPublicId('var', value['variant_id'])) {
          return issues.invalid(join(path, 'variant_id'), 'variant_id');
        }
        ctx.references.push({
          kind: 'entity',
          path: join(path, 'variant_id'),
          entity_type: 'variant',
          id: value['variant_id'],
        });
      }
      return value;
    }
    case 'product_list':
      return validateProductList(spec, value, path, ctx);
    case 'category':
    case 'collection':
    case 'brand':
    case 'page': {
      if (!isRecord(value)) return issues.invalid(path, 'object');
      exactKeys(value, ['id'], path, ctx);
      if (!isPublicId(ENTITY_PREFIX[spec.type], value['id'])) {
        return issues.invalid(join(path, 'id'), 'entity_id');
      }
      ctx.references.push({ kind: 'entity', path, entity_type: spec.type, id: value['id'] });
      return value;
    }
    case 'list':
      return validateList(spec, value, path, ctx);
    default:
      return issues.invalid(path, 'field_type_unknown');
  }
}

function validateRichText(
  spec: FieldSpec,
  value: unknown,
  path: string,
  ctx: ValueContext,
): unknown {
  if (!isRecord(value) || !Array.isArray(value['blocks'])) {
    return ctx.issues.invalid(path, 'rich_text_document');
  }
  const maxBytes = typeof spec['max_bytes'] === 'number' ? spec['max_bytes'] : LIMITS.richTextBytes;
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) {
    return ctx.issues.add('PAYLOAD_TOO_LARGE', path, { max_bytes: maxBytes });
  }
  const allowed = (
    Array.isArray(spec['blocks']) ? (spec['blocks'] as string[]) : RICH_TEXT_ALLOWED
  ).filter((type) => RICH_TEXT_ALLOWED.includes(type));
  try {
    const result = normalizeDocument(value, {
      policy: { allowed: allowed as never, custom: false },
      canWriteHtml: false,
    });
    for (const warning of result.warnings) {
      ctx.warnings.push({ ...warning, path: join(path, warning.path) });
    }
    for (const ref of result.asset_refs) {
      ctx.references.push({
        kind: 'asset',
        path: join(path, ref.path),
        asset_id: ref.asset_id,
        kinds: ref.kinds,
        aspect_ratio: [],
      });
    }
    for (const ref of result.entity_refs) {
      ctx.references.push({
        kind: 'entity',
        path: join(path, ref.path),
        entity_type: ref.entity_type,
        id: ref.id,
      });
    }
    return result.document;
  } catch (error) {
    if (!(error instanceof RichTextError)) throw error;
    for (const issue of error.issues) {
      ctx.issues.add(issue.code, join(path, issue.path), issue.details);
    }
    return undefined;
  }
}

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_SCHEMES = ['https', 'http', 'mailto', 'tel'];

function validateLink(spec: FieldSpec, value: unknown, path: string, ctx: ValueContext): unknown {
  const { issues } = ctx;
  if (!isRecord(value)) return issues.invalid(path, 'object');
  exactKeys(value, ['href', 'label', 'open_in_new_tab'], path, ctx);
  const href = value['href'];
  if (typeof href !== 'string' || href.length === 0 || href.length > 2048) {
    return issues.invalid(join(path, 'href'), 'href');
  }
  const allow = Array.isArray(spec['allow']) ? (spec['allow'] as string[]) : LINK_ALLOW;
  const hrefPath = join(path, 'href');
  const scheme = SCHEME.exec(href)?.[1]?.toLowerCase();
  if (scheme === 'entity') {
    const match = /^entity:([a-z]+)\/(.+)$/.exec(href);
    const type = match?.[1] as EntityKind | undefined;
    if (
      !match ||
      !type ||
      !(LINK_ENTITY_TYPES as readonly string[]).includes(type) ||
      !isPublicId(ENTITY_PREFIX[type], match[2])
    ) {
      return issues.invalid(hrefPath, 'entity_link');
    }
    if (!allow.includes('entity'))
      return issues.invalid(hrefPath, 'link_kind_not_allowed', { kind: 'entity' });
    const types = Array.isArray(spec['entity_types']) ? (spec['entity_types'] as string[]) : null;
    if (types && !types.includes(type))
      return issues.invalid(hrefPath, 'entity_type_not_allowed', { type });
    ctx.references.push({
      kind: 'entity',
      path: hrefPath,
      entity_type: type,
      id: match[2],
    });
  } else if (scheme !== undefined) {
    if (!SAFE_SCHEMES.includes(scheme))
      return issues.add('LINK_SCHEME_FORBIDDEN', hrefPath, { scheme });
    if (!allow.includes('url'))
      return issues.invalid(hrefPath, 'link_kind_not_allowed', { kind: 'url' });
    if (scheme === 'http' || scheme === 'https') {
      try {
        const url = new URL(href);
        if (url.hostname === '') throw new TypeError('host');
      } catch {
        return issues.invalid(hrefPath, 'url');
      }
    } else if (href.length === scheme.length + 1 || /\s/.test(href)) {
      return issues.invalid(hrefPath, 'url');
    }
  } else if (href.startsWith('/') && !href.startsWith('//') && !/[\s\\]/.test(href)) {
    if (!allow.includes('path'))
      return issues.invalid(hrefPath, 'link_kind_not_allowed', { kind: 'path' });
  } else {
    return issues.invalid(hrefPath, 'href');
  }

  const mode = typeof spec['label'] === 'string' ? spec['label'] : 'optional';
  const label = value['label'];
  if (label !== undefined) {
    const max = typeof spec['label_max'] === 'number' ? spec['label_max'] : 64;
    if (mode === 'none') return issues.invalid(join(path, 'label'), 'label_not_allowed');
    if (typeof label !== 'string' || charLength(label) > max) {
      return issues.invalid(join(path, 'label'), 'max_length', { max });
    }
  }
  if (value['open_in_new_tab'] !== undefined && typeof value['open_in_new_tab'] !== 'boolean') {
    return issues.invalid(join(path, 'open_in_new_tab'), 'boolean');
  }
  return value;
}

function validateProductList(
  spec: FieldSpec,
  value: unknown,
  path: string,
  ctx: ValueContext,
): unknown {
  const { issues } = ctx;
  if (!isRecord(value)) return issues.invalid(path, 'object');
  exactKeys(
    value,
    ['source', 'product_ids', 'collection_id', 'category_id', 'limit', 'sort'],
    path,
    ctx,
  );
  const sources = Array.isArray(spec['sources'])
    ? (spec['sources'] as string[])
    : [...PRODUCT_LIST_SOURCES];
  const source = value['source'];
  if (typeof source !== 'string' || !sources.includes(source)) {
    return issues.invalid(join(path, 'source'), 'source_not_allowed');
  }
  const max = typeof spec['max'] === 'number' ? spec['max'] : LIMITS.productListMax;
  const limit = value['limit'];
  if (!isInt(limit) || limit < 1 || limit > max) {
    return issues.invalid(join(path, 'limit'), 'range', { min: 1, max });
  }
  if (value['sort'] !== undefined) {
    const sorts = Array.isArray(spec['sorts']) ? (spec['sorts'] as string[]) : [];
    if (typeof value['sort'] !== 'string' || !sorts.includes(value['sort'])) {
      return issues.invalid(join(path, 'sort'), 'sort_not_allowed');
    }
  }
  if (source === 'manual') {
    const ids = value['product_ids'];
    if (!Array.isArray(ids)) return issues.add('REQUIRED', join(path, 'product_ids'));
    if (ids.length > max) return issues.add('TOO_MANY_ITEMS', join(path, 'product_ids'), { max });
    ids.forEach((id, index) => {
      const here = join(path, `product_ids[${String(index)}]`);
      if (!isPublicId('prd', id)) return issues.invalid(here, 'product_id');
      ctx.references.push({ kind: 'entity', path: here, entity_type: 'product', id });
    });
    if (value['collection_id'] !== undefined || value['category_id'] !== undefined) {
      return issues.invalid(path, 'source_mismatch');
    }
  } else {
    const key = source === 'collection' ? 'collection_id' : 'category_id';
    const type = source === 'collection' ? 'collection' : 'category';
    const id = value[key];
    if (id === undefined) return issues.add('REQUIRED', join(path, key));
    if (!isPublicId(ENTITY_PREFIX[type], id)) return issues.invalid(join(path, key), 'entity_id');
    if (
      value['product_ids'] !== undefined ||
      value[source === 'collection' ? 'category_id' : 'collection_id'] !== undefined
    ) {
      return issues.invalid(path, 'source_mismatch');
    }
    ctx.references.push({ kind: 'entity', path: join(path, key), entity_type: type, id });
  }
  return value;
}

function validateList(spec: FieldSpec, value: unknown, path: string, ctx: ValueContext): unknown {
  const { issues } = ctx;
  if (!Array.isArray(value)) return issues.invalid(path, 'array');
  const max = typeof spec['max'] === 'number' ? spec['max'] : LIMITS.listMax;
  if (value.length > max) return issues.add('TOO_MANY_ITEMS', path, { max });
  const item = isRecord(spec['item']) ? (spec['item'] as Record<string, FieldSpec>) : {};
  const out: Json[] = [];
  const seen = new Set<string>();
  value.forEach((entry: unknown, index) => {
    const here = `${path}[${String(index)}]`;
    if (!isRecord(entry)) return issues.invalid(here, 'object');
    const { id: clientId, ...rest } = entry;
    let id =
      typeof clientId === 'string' && ctx.previousIds.has(clientId) && !seen.has(clientId)
        ? clientId
        : undefined;
    id ??= ctx.newId();
    seen.add(id);
    out.push({ id, ...validateFields(item, rest, here, ctx) });
  });
  return out;
}

export { newNodeId };
export function emptyReferences(): Reference[] {
  return [];
}
