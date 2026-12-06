import { productError, slugify } from '@commerce/contracts';
import { randomInt } from 'node:crypto';

// F07 §8.4 SKU templates and §8.5 variant names. Pure: the generator and the duplicate operation
// call them with what they know of the product and of a combination.

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const MAX_SKU_LENGTH = 64;

/** What a template can read of a variant in the making. */
export type TemplateValues = ReadonlyMap<string, { slug: string; code: string; name: string }>;

export type TemplateContext = {
  product: { slug: string; name: string; externalReference: string | null };
  typeSlug: string;
  brandSlug: string | null;
  /** The value of each selection attribute, by attribute slug. */
  values: TemplateValues;
  /** The sequence number of this variant within the run; starts at 1. */
  seq: number;
};

type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'token'; name: string; arg: string | null; modifiers: string[]; raw: string };

const TOKEN = /\{([^{}]*)\}/g;

function parse(template: string, field: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const match of template.matchAll(TOKEN)) {
    const index = match.index;
    if (index > last) out.push({ kind: 'text', text: template.slice(last, index) });
    const [body = '', ...modifiers] = (match[1] ?? '').split('|').map((part) => part.trim());
    const colon = body.indexOf(':');
    const name = (colon < 0 ? body : body.slice(0, colon)).trim().toLowerCase();
    const arg = colon < 0 ? null : body.slice(colon + 1).trim();
    out.push({ kind: 'token', name, arg, modifiers, raw: match[0] });
    last = index + match[0].length;
  }
  if (last < template.length) out.push({ kind: 'text', text: template.slice(last) });
  // A lone brace is a typo, not text.
  for (const segment of out) {
    if (segment.kind === 'text' && /[{}]/.test(segment.text)) {
      throw productError('INVALID_TEMPLATE', field, { token: segment.text });
    }
  }
  return out;
}

const FIXED_SKU_TOKENS = new Set([
  'product_slug',
  'product_name',
  'product_extref',
  'product_code',
  'brand',
  'brand_slug',
  'type',
  'seq',
  'random',
]);

/** Throws `INVALID_TEMPLATE` for a token that is neither fixed nor one of `attributeSlugs`. */
export function validateSkuTemplate(
  template: string,
  attributeSlugs: ReadonlySet<string>,
  field = 'sku_template',
): void {
  for (const segment of parse(template, field)) {
    if (segment.kind === 'text') continue;
    const { name, arg, modifiers, raw } = segment;
    const known =
      FIXED_SKU_TOKENS.has(name) ||
      attributeSlugs.has(name) ||
      ((name === 'attr' || name === 'attr_code') && arg !== null && attributeSlugs.has(arg));
    const badArgument =
      (name === 'seq' && arg !== null && !/^[1-8]$/.test(arg)) ||
      (name === 'random' && (arg === null || !/^(?:[4-9]|1[0-2])$/.test(arg)));
    const badModifier = modifiers.some(
      (modifier) => !/^(upper|lower|trunc:\d{1,2})$/.test(modifier),
    );
    if (!known || badArgument || badModifier) {
      throw productError('INVALID_TEMPLATE', field, { token: raw });
    }
  }
}

function applyModifiers(value: string, modifiers: readonly string[]): string {
  let out = value;
  for (const modifier of modifiers) {
    if (modifier === 'upper') out = out.toUpperCase();
    else if (modifier === 'lower') out = out.toLowerCase();
    else if (modifier.startsWith('trunc:')) out = out.slice(0, Number(modifier.slice(6)));
  }
  return out;
}

function tokenValue(
  segment: Extract<Segment, { kind: 'token' }>,
  context: TemplateContext,
  field: string,
): string {
  const { name, arg } = segment;
  switch (name) {
    case 'product_slug':
      return context.product.slug;
    case 'product_name':
      return slugify(context.product.name).slice(0, 30);
    case 'product_extref':
    case 'product_code': {
      const reference = context.product.externalReference;
      if (reference !== null && reference !== '') return reference;
      if (name === 'product_extref') {
        throw productError('INVALID_TEMPLATE', field, { token: segment.raw });
      }
      return context.product.slug.slice(0, 6).toUpperCase();
    }
    case 'brand':
    case 'brand_slug':
      return context.brandSlug ?? '';
    case 'type':
      return context.typeSlug;
    case 'seq':
      return String(context.seq).padStart(arg === null ? 1 : Number(arg), '0');
    case 'random': {
      let out = '';
      for (let i = 0; i < Number(arg); i += 1) out += BASE32.charAt(randomInt(BASE32.length));
      return out;
    }
    case 'attr_code':
      return context.values.get(arg ?? '')?.code ?? '';
    case 'attr':
      return context.values.get(arg ?? '')?.slug ?? '';
    default:
      return context.values.get(name)?.slug ?? '';
  }
}

/**
 * §8.4: renders `template` for one combination. The text is cleaned to the SKU alphabet, cut at
 * 64 characters and cased; an empty result is `INVALID_TEMPLATE`.
 */
export function renderSku(
  template: string,
  context: TemplateContext,
  skuCase: 'upper' | 'lower' | 'keep',
  field = 'sku_template',
): string {
  let text = '';
  for (const segment of parse(template, field)) {
    text +=
      segment.kind === 'text'
        ? segment.text
        : applyModifiers(tokenValue(segment, context, field), segment.modifiers);
  }
  let sku = text
    .replaceAll(/\s+/g, '-')
    .replaceAll(/[^A-Za-z0-9._\-/]/g, '')
    .replaceAll(/-{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, MAX_SKU_LENGTH)
    .replace(/-+$/, '');
  if (skuCase === 'upper') sku = sku.toUpperCase();
  else if (skuCase === 'lower') sku = sku.toLowerCase();
  if (sku === '') throw productError('INVALID_TEMPLATE', field, { reason: 'empty' });
  return sku;
}

const NAME_TOKENS = new Set(['product_name', 'sku']);

/** Throws `INVALID_TEMPLATE` for a token that is no attribute slug, `{sku}` or `{product_name}`. */
export function validateNameTemplate(
  template: string,
  attributeSlugs: ReadonlySet<string>,
  field = 'name_template',
): void {
  for (const segment of parse(template, field)) {
    if (segment.kind === 'text') continue;
    if (!NAME_TOKENS.has(segment.name) && !attributeSlugs.has(segment.name)) {
      throw productError('INVALID_TEMPLATE', field, { token: segment.raw });
    }
  }
}

/**
 * §8.5 / F06 §8.13: `{<attribute_slug>}` becomes the value name; repeated separators collapse.
 * With no template the names of the values join with " / ".
 */
export function renderName(
  template: string | null,
  context: { productName: string; sku: string | null; values: TemplateValues; order: string[] },
): string {
  if (template === null || template.trim() === '') {
    return context.order
      .map((slug) => context.values.get(slug)?.name ?? '')
      .filter((name) => name !== '')
      .join(' / ');
  }
  let text = '';
  for (const segment of parse(template, 'name_template')) {
    if (segment.kind === 'text') text += segment.text;
    else if (segment.name === 'product_name') text += context.productName;
    else if (segment.name === 'sku') text += context.sku ?? '';
    else text += context.values.get(segment.name)?.name ?? '';
  }
  return text
    .replaceAll(/\s{2,}/g, ' ')
    .replaceAll(/(\s*\/\s*){2,}/g, ' / ')
    .replaceAll(/^[\s/,-]+|[\s/,-]+$/g, '')
    .trim();
}
