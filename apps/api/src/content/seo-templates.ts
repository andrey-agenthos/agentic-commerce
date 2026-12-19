import { contentError } from '@commerce/contracts';
import { invalid as invalidError } from '../attributes/support.js';

// F21 §8.3.1 URL patterns and §8.5 title/description templates (slice F21.4): validation and
// rendering. Pure functions; the settings handler and `seo.meta` use them.

export type PatternKind = 'product' | 'category' | 'collection' | 'brand';
export const PATTERN_KINDS: readonly PatternKind[] = ['product', 'category', 'collection', 'brand'];

/** MVP variables of each entity pattern (spec "F21.4 as built"). */
const PATTERN_VARIABLES: Record<PatternKind, readonly string[]> = {
  product: ['slug', 'id'],
  category: ['slug', 'path', 'id'],
  collection: ['slug', 'id'],
  brand: ['slug', 'id'],
};

const COMMON_TEMPLATE_VARIABLES = ['store_name', 'channel_name'];
const TEMPLATE_VARIABLES: Record<string, readonly string[]> = {
  product: ['name', 'brand', 'category', 'price', 'sku', 'attribute:*'],
  category: ['name', 'parent'],
  collection: ['name'],
  brand: ['name'],
  page: ['title', 'page_type', 'parent', 'attribute:*'],
  home: ['tagline'],
};

const VARIABLE = /\{([a-z_.]+(?::[a-z0-9_-]+)?)\}/g;
const variablesOf = (text: string) => [...text.matchAll(VARIABLE)].map((match) => match[1] ?? '');

/** The literal part of a pattern before its first variable. */
export const literalPrefix = (pattern: string) => pattern.split('{')[0] ?? '';

/** Validates the entity patterns as they will be stored (§8.3.1, spec "F21.4 as built"). */
export function validatePatterns(
  patterns: Record<string, string>,
  defaults: Record<string, string>,
): void {
  for (const key of ['home', 'page'] as const) {
    if (patterns[key] !== undefined && patterns[key] !== defaults[key]) {
      throw invalidError(`url_patterns.${key}`, 'not_configurable');
    }
  }
  const search = patterns['search'];
  if (search !== undefined && !/^\/[a-z0-9/_-]*$/.test(search)) {
    throw invalidError('url_patterns.search', 'invalid_format');
  }
  const variantParam = patterns['variant_param'];
  if (variantParam !== undefined && !/^[a-z][a-z0-9_]{0,31}$/.test(variantParam)) {
    throw invalidError('url_patterns.variant_param', 'invalid_format');
  }
  const prefixes = new Map<string, PatternKind>();
  for (const kind of PATTERN_KINDS) {
    const pattern = patterns[kind];
    if (pattern === undefined) continue;
    const field = `url_patterns.${kind}`;
    if (!pattern.startsWith('/') || /\s|\/\/|[?#]/.test(pattern)) {
      throw invalidError(field, 'invalid_format');
    }
    const variables = variablesOf(pattern);
    if (variables.length === 0) throw invalidError(field, 'variable_required');
    for (const variable of variables) {
      if (!PATTERN_VARIABLES[kind].includes(variable)) {
        throw contentError('TEMPLATE_VARIABLE_UNKNOWN', field, { variable });
      }
    }
    const prefix = literalPrefix(pattern);
    const other = prefixes.get(prefix);
    if (prefix === '/' || other !== undefined) {
      throw contentError('URL_PATTERN_AMBIGUOUS', field, {
        ...(other === undefined ? {} : { conflicts_with: other }),
      });
    }
    prefixes.set(prefix, kind);
  }
}

/** Renders a URL pattern with URL-safe values (`{path}` keeps its slashes). */
export function renderPattern(pattern: string, values: Record<string, string | undefined>): string {
  return pattern.replace(VARIABLE, (_, name: string) => {
    const value = values[name] ?? '';
    return name === 'path'
      ? value.split('/').map(encodeURIComponent).join('/')
      : encodeURIComponent(value);
  });
}

function templateKind(key: string): string {
  return key.startsWith('page_type:') ? 'page' : key;
}

/** Validates title or description templates: variables per key (§8.5). */
export function validateTemplates(
  field: string,
  templates: Record<string, Record<string, string>>,
) {
  for (const [key, locales] of Object.entries(templates)) {
    const allowed = [
      ...COMMON_TEMPLATE_VARIABLES,
      ...(TEMPLATE_VARIABLES[templateKind(key)] ?? []),
    ];
    for (const text of Object.values(locales)) {
      for (const variable of variablesOf(text)) {
        const ok = variable.startsWith('attribute:')
          ? allowed.includes('attribute:*')
          : allowed.includes(variable);
        if (!ok) throw contentError('TEMPLATE_VARIABLE_UNKNOWN', `${field}.${key}`, { variable });
      }
    }
  }
}

/** The template of a key in a locale: the locale, its language, then `default`. */
export function templateFor(
  templates: Record<string, Record<string, string>>,
  keys: readonly string[],
  locale: string,
): string | null {
  const language = locale.split('-')[0] ?? locale;
  for (const key of keys) {
    const entry = templates[key];
    if (!entry) continue;
    const text = entry[locale] ?? entry[language] ?? entry['default'];
    if (text !== undefined) return text;
  }
  return null;
}

/** Renders a template; unknown variables render empty, then dangling separators go (§8.5). */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template
    .replace(VARIABLE, (_, name: string) => values[name] ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^(\s*[|–—-]\s*)+/, '')
    .replace(/(\s*[|–—-]\s*)+$/, '')
    .replace(/\s*[|–—-]\s*(?=[|–—-])/g, '')
    .trim();
}

/** Plain text cut at a word boundary to `max` characters. */
export function truncateWords(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
