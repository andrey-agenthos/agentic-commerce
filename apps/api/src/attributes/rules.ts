import { z } from 'zod';
import { slugify } from '@commerce/contracts';
import type { schema } from '@commerce/db';

// Pure rules of F06 §5.1 and §5.13: which input types exist, what their configuration may hold,
// which flags they allow. No database access here.

type InputType = schema.InputType;
type FacetDisplay = schema.FacetDisplay;
type SearchWeight = schema.SearchWeight;

/**
 * The input types the API accepts. F06.1 serves the predefined classes; F06.2 adds the free-value
 * types and F06.3 the reference types.
 */
export const SUPPORTED_INPUT_TYPES: ReadonlySet<InputType> = new Set([
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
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
};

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
