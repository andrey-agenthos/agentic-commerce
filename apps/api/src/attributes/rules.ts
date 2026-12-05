import { z } from 'zod';
import { slugify } from '@commerce/contracts';
import type { schema } from '@commerce/db';
import { isDateBound, isDateTimeBound, regexProblem } from './validation/formats.js';
import { parseDecimal, cmp } from './validation/decimal.js';
import { hasUnit, isCatalogSystem } from './validation/units.js';

// Pure rules of F06 §5.1 and §5.13: which input types exist, what their configuration may hold,
// which flags they allow. No database access here.

type InputType = schema.InputType;
type FacetDisplay = schema.FacetDisplay;
type SearchWeight = schema.SearchWeight;

/**
 * The input types the API accepts: the predefined classes (F06.1) and the free-value types
 * (F06.2). F06.3 adds the reference types.
 */
export const SUPPORTED_INPUT_TYPES: ReadonlySet<InputType> = new Set([
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'plain_text',
  'rich_text',
  'numeric',
  'date',
  'date_time',
  'file',
  'url',
  'email',
  'reference',
  'multi_reference',
]);

export const PREDEFINED_TYPES: readonly InputType[] = ['dropdown', 'multiselect', 'swatch'];

export function isPredefined(type: InputType): boolean {
  return PREDEFINED_TYPES.includes(type);
}

/** §5.13.15 `filterable_in_storefront` column. */
export const FACETABLE_TYPES: readonly InputType[] = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'numeric',
  'date',
  'date_time',
  'reference',
  'multi_reference',
];

/** BR-F06-06. */
export const UNIQUE_ALLOWED_TYPES: readonly InputType[] = [
  'plain_text',
  'numeric',
  'url',
  'email',
  'date',
];

/** §5.13.15 "Default value allowed" column. */
export const DEFAULT_ALLOWED_TYPES: readonly InputType[] = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'plain_text',
  'rich_text',
  'numeric',
  'date',
  'url',
  'email',
];

/** §5.1 `storefront_search_weight`: the default per type (§5.13). */
export const DEFAULT_SEARCH_WEIGHT: Record<InputType, SearchWeight> = {
  dropdown: 'medium',
  multiselect: 'medium',
  swatch: 'medium',
  boolean: 'none',
  plain_text: 'low',
  rich_text: 'low',
  numeric: 'none',
  date: 'none',
  date_time: 'none',
  file: 'none',
  reference: 'low',
  multi_reference: 'low',
  url: 'none',
  email: 'none',
};

/** Widgets each type may use as a facet (§5.13, §5.1 `facet_display`). `auto` is always allowed. */
export const FACET_DISPLAYS: Record<InputType, readonly FacetDisplay[]> = {
  dropdown: ['auto', 'checkbox', 'radio', 'buttons'],
  multiselect: ['auto', 'checkbox', 'buttons'],
  swatch: ['auto', 'swatch', 'checkbox', 'buttons'],
  boolean: ['auto', 'toggle', 'checkbox'],
  plain_text: ['auto'],
  rich_text: ['auto'],
  numeric: ['auto', 'range_slider', 'range_buckets'],
  date: ['auto', 'date_range'],
  date_time: ['auto', 'date_range'],
  file: ['auto'],
  reference: ['auto', 'checkbox', 'radio'],
  multi_reference: ['auto', 'checkbox'],
  url: ['auto'],
  email: ['auto'],
};

/** E7: keys the storefront filter grammar already uses. */
export const RESERVED_ATTRIBUTE_SLUGS: ReadonlySet<string> = new Set([
  'price',
  'in_stock',
  'in-stock',
  'category',
  'collection',
  'brand',
  'rating',
  'tag',
  'sort',
  'q',
  'page',
]);

export const SLUG_FORMAT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 100;

/** The slug a name produces; never empty. */
export function slugBase(name: string, fallback: string): string {
  const slug = slugify(name).slice(0, MAX_SLUG_LENGTH).replace(/-+$/, '');
  return slug === '' ? fallback : slug;
}

/** `candidate`, then `candidate-2`, `-3`, … until `taken` says no. */
export async function freeSlug(
  base: string,
  taken: (slug: string) => Promise<boolean> | boolean,
  reserved: ReadonlySet<string> = new Set(),
): Promise<string> {
  for (let attempt = 1; attempt < 10_000; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${String(attempt)}`;
    const candidate = `${base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!reserved.has(candidate) && !(await taken(candidate))) return candidate;
  }
  throw new Error(`No free slug for "${base}".`);
}

/** Case-, accent- and whitespace-insensitive form of a value name (BR-F06-12, §5.13 bulk add). */
export function normalizeName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** `#RGB`, `#RRGGBB` or `#RRGGBBAA` as upper-case 6 or 8 digits; undefined when it is none of them. */
export function normalizeHex(hex: string): string | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  const digits = match?.[1];
  if (digits === undefined) return undefined;
  const full = digits.length === 3 ? digits.replaceAll(/./g, (d) => d + d) : digits;
  return `#${full.toUpperCase()}`;
}

// ---------------------------------------------------------------------------------------------
// input_config (§5.13)

const InlinePermission = z.enum(['attributes:write', 'products:write']);

const decimalText = z
  .string()
  .max(40)
  .refine((text) => parseDecimal(text) !== undefined, { error: 'not_a_number' });
const domainPattern = z
  .string()
  .min(1)
  .max(253)
  .regex(/^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i, {
    error: 'invalid_domain',
  });
const ALLOWED_BLOCKS = [
  'paragraph',
  'header',
  'list',
  'quote',
  'delimiter',
  'table',
  'image',
  'embed',
] as const;
const ALLOWED_INLINE = ['bold', 'italic', 'underline', 'link', 'code'] as const;
const ASSET_KINDS = ['document', 'image', 'video', 'audio', 'model_3d', 'other'] as const;
const MIME_PATTERN = /^(?:\*\/\*|[a-z0-9][a-z0-9.+-]*\/(?:\*|[a-z0-9][a-z0-9.+-]*))$/i;

const CONFIG_SCHEMAS: Partial<Record<InputType, z.ZodType<Record<string, unknown>>>> = {
  dropdown: z.strictObject({
    allow_inline_values: z.boolean().default(true),
    inline_values_require_permission: InlinePermission.default('products:write'),
  }),
  multiselect: z
    .strictObject({
      allow_inline_values: z.boolean().default(true),
      inline_values_require_permission: InlinePermission.default('products:write'),
      min_values: z.number().int().min(0).max(100).default(0),
      max_values: z.number().int().min(1).max(100).default(100),
    })
    .refine((config) => config.min_values <= config.max_values, {
      error: 'min_values must not exceed max_values',
      path: ['min_values'],
    }),
  swatch: z.strictObject({
    swatch_mode: z.enum(['color', 'image', 'color_or_image']).default('color_or_image'),
    allow_inline_values: z.literal(false).default(false),
  }),
  boolean: z.strictObject({ false_means_unset: z.boolean().default(false) }),
  plain_text: z
    .strictObject({
      min_length: z.number().int().min(0).max(10000).default(0),
      max_length: z.number().int().min(1).max(10000).default(255),
      multiline: z.boolean().default(false),
      regex: z.string().min(1).max(500).optional(),
      regex_message: z.string().max(200).optional(),
      trim: z.boolean().default(true),
      transform: z.enum(['none', 'uppercase', 'lowercase']).default('none'),
    })
    .superRefine((config, context) => {
      if (config.min_length > config.max_length) {
        context.addIssue({ code: 'custom', path: ['min_length'], message: 'exceeds_max_length' });
      }
      const problem = config.regex === undefined ? undefined : regexProblem(config.regex);
      if (problem) context.addIssue({ code: 'custom', path: ['regex'], message: problem });
    }),
  rich_text: z.strictObject({
    max_length: z.number().int().min(1).max(50000).default(10000),
    allowed_blocks: z
      .array(z.enum(ALLOWED_BLOCKS))
      .min(1)
      .default(['paragraph', 'header', 'list', 'quote', 'delimiter']),
    allowed_inline: z.array(z.enum(ALLOWED_INLINE)).default([...ALLOWED_INLINE]),
    header_levels: z.array(z.number().int().min(1).max(6)).min(1).default([2, 3, 4]),
  }),
  numeric: z
    .strictObject({
      min: decimalText.optional(),
      max: decimalText.optional(),
      decimal_places: z.number().int().min(0).max(6).default(2),
      step: decimalText.optional(),
      integer_only: z.boolean().default(false),
      display_unit_metric: z.string().min(1).max(16).optional(),
      display_unit_imperial: z.string().min(1).max(16).optional(),
    })
    .superRefine((config, context) => {
      const min = config.min === undefined ? undefined : parseDecimal(config.min);
      const max = config.max === undefined ? undefined : parseDecimal(config.max);
      if (min && max && cmp(min, max) > 0) {
        context.addIssue({ code: 'custom', path: ['min'], message: 'exceeds_max' });
      }
      const step = config.step === undefined ? undefined : parseDecimal(config.step);
      if (step && step.n <= 0n) {
        context.addIssue({ code: 'custom', path: ['step'], message: 'must_be_positive' });
      }
    })
    .transform((config) => (config.integer_only ? { ...config, decimal_places: 0 } : config)),
  date: z.strictObject({
    min_date: z.string().refine(isDateBound, { error: 'invalid_date_bound' }).optional(),
    max_date: z.string().refine(isDateBound, { error: 'invalid_date_bound' }).optional(),
  }),
  date_time: z.strictObject({
    min: z.string().refine(isDateTimeBound, { error: 'invalid_timestamp_bound' }).optional(),
    max: z.string().refine(isDateTimeBound, { error: 'invalid_timestamp_bound' }).optional(),
    precision: z.enum(['minute', 'second']).default('minute'),
  }),
  file: z.strictObject({
    allowed_mime_types: z
      .array(z.string().regex(MIME_PATTERN, { error: 'invalid_mime_type' }))
      .min(1)
      .max(50)
      .default(['*/*']),
    max_file_size_bytes: z.number().int().min(1).max(104_857_600).default(20_971_520),
    allowed_asset_kinds: z
      .array(z.enum(ASSET_KINDS))
      .min(1)
      .default([...ASSET_KINDS]),
  }),
  url: z.strictObject({
    allowed_schemes: z
      .array(z.enum(['https', 'http']))
      .min(1)
      .default(['https']),
    allowed_domains: z.array(domainPattern).min(1).max(100).optional(),
    max_length: z.number().int().min(1).max(2048).default(2048),
  }),
  email: z.strictObject({
    allowed_domains: z.array(domainPattern).min(1).max(100).optional(),
  }),
  reference: z.strictObject({ allow_self_reference: z.boolean().default(false) }),
  multi_reference: z
    .strictObject({
      min_values: z.number().int().min(0).max(100).default(0),
      max_values: z.number().int().min(1).max(100).default(100),
      allow_self_reference: z.boolean().default(false),
    })
    .refine((config) => config.min_values <= config.max_values, {
      error: 'min_values must not exceed max_values',
      path: ['min_values'],
    }),
};

export const isReferenceType = (type: InputType): boolean =>
  type === 'reference' || type === 'multi_reference';

/** The public prefix of the ids `reference_type_ids` holds for an entity type, or undefined when it holds none. */
export function typeIdPrefix(entityType: schema.EntityType): 'pty' | 'ptp' | undefined {
  if (entityType === 'product' || entityType === 'product_variant') return 'pty';
  return entityType === 'page' ? 'ptp' : undefined;
}

/**
 * The unit rules of §5.1: units belong to numeric attributes, a catalog system needs a unit of
 * that system, a custom system needs a label, and the display units of the config must exist.
 */
export function unitIssue(state: {
  input_type: InputType;
  unit_system: schema.UnitSystem;
  unit: string | null;
  unit_label: string | null;
  input_config: Record<string, unknown>;
}): ConfigIssue | undefined {
  const { unit_system: system, unit, unit_label: label } = state;
  if (state.input_type !== 'numeric') {
    return system !== 'none' || unit !== null || label !== null
      ? { field: 'unit_system', reason: 'unit_not_applicable' }
      : undefined;
  }
  if (system === 'none') {
    return unit !== null || label !== null
      ? { field: unit === null ? 'unit_label' : 'unit', reason: 'unit_not_applicable' }
      : undefined;
  }
  if (system === 'custom') {
    if (unit !== null) return { field: 'unit', reason: 'unit_not_applicable' };
    return label === null || label.trim() === '' || label.length > 32
      ? { field: 'unit_label', reason: 'unit_label_required' }
      : undefined;
  }
  if (!isCatalogSystem(system)) return { field: 'unit_system', reason: 'unknown_unit_system' };
  if (unit === null) return { field: 'unit', reason: 'unit_required' };
  if (!hasUnit(system, unit)) return { field: 'unit', reason: 'unknown_unit' };
  if (label !== null) return { field: 'unit_label', reason: 'unit_not_custom' };
  for (const key of ['display_unit_metric', 'display_unit_imperial']) {
    const display = state.input_config[key];
    if (typeof display === 'string' && !hasUnit(system, display)) {
      return { field: `input_config.${key}`, reason: 'unknown_unit' };
    }
  }
  return undefined;
}

export type ConfigIssue = { field: string; reason: string };

/** Validates `input_config` against the type's schema; returns it with defaults filled in. */
export function parseInputConfig(
  type: InputType,
  raw: Record<string, unknown>,
): { config: Record<string, unknown> } | { issues: ConfigIssue[] } {
  const schema = CONFIG_SCHEMAS[type];
  if (!schema) return { issues: [{ field: 'input_config', reason: 'input_type_not_available' }] };
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { config: parsed.data };
  const issues: ConfigIssue[] = [];
  for (const issue of parsed.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        issues.push({ field: `input_config.${key}`, reason: 'unknown_key' });
      }
    } else {
      issues.push({
        field: ['input_config', ...issue.path.map(String)].join('.'),
        reason: issue.code === 'invalid_value' ? 'invalid_value' : issue.message,
      });
    }
  }
  return { issues };
}

// ---------------------------------------------------------------------------------------------
// default_value (§5.1, §8.1 input envelope)

export type DefaultShape = { kind: 'choice'; refs: string[] } | { kind: 'boolean'; value: boolean };

/** Reads a default as the assignment-input fragment of the type, or undefined when it has the wrong shape. */
export function readDefault(
  type: InputType,
  raw: Record<string, unknown>,
): DefaultShape | undefined {
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== type) return undefined;
  const body = raw[type];
  if (type === 'boolean') {
    return typeof body === 'boolean' ? { kind: 'boolean', value: body } : undefined;
  }
  if (type === 'dropdown' || type === 'swatch') {
    const value = (body as { value?: unknown } | null)?.value;
    return typeof body === 'object' &&
      body !== null &&
      Object.keys(body).length === 1 &&
      typeof value === 'string'
      ? { kind: 'choice', refs: [value] }
      : undefined;
  }
  if (type === 'multiselect') {
    const values = (body as { values?: unknown } | null)?.values;
    return typeof body === 'object' &&
      body !== null &&
      Object.keys(body).length === 1 &&
      Array.isArray(values) &&
      values.every((v) => typeof v === 'string')
      ? { kind: 'choice', refs: values }
      : undefined;
  }
  return undefined;
}

/** Whether a group with this `applies_to` can hold attributes of the family (§5.5). */
export function groupFits(
  appliesTo: schema.AttributeGroupAppliesTo,
  family: schema.AttributeType,
): boolean {
  switch (appliesTo) {
    case 'any':
      return true;
    case 'both':
      return family !== 'customer_type';
    case 'product_type':
    case 'page_type':
    case 'customer_type':
      return appliesTo === family;
  }
}

/** The attribute families a group with this `applies_to` cannot hold. */
export const familiesOutside = (
  appliesTo: schema.AttributeGroupAppliesTo,
): schema.AttributeType[] =>
  (['product_type', 'page_type', 'customer_type'] as const).filter(
    (family) => !groupFits(appliesTo, family),
  );
