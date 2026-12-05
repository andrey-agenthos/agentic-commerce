// Slug rules of F02 (BR-F02-03, §5.1, §5.8, §5.9): auto-generation from a name, the reserved list and
// the length limits per kind. Pure functions; uniqueness is checked by the caller's `exists` callback
// (the database unique index is the final guard).

export type SlugKind = 'organization' | 'store' | 'environment';

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SLUG_LIMITS: Record<SlugKind, { min: number; max: number }> = {
  organization: { min: 3, max: 48 },
  store: { min: 2, max: 40 },
  environment: { min: 3, max: 40 },
};

/** Reserved slugs (BR-F02-03). Slugs that contain the platform brand name are reserved too. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'billing',
  'dashboard',
  'docs',
  'help',
  'internal',
  'login',
  'logout',
  'new',
  'o',
  'org',
  'platform',
  'settings',
  'signup',
  'sign-in',
  'sign-up',
  'sso',
  'status',
  'support',
  'system',
  'www',
]);

// Serbian Cyrillic (the merchant's sr locale) and the Latin letters NFD does not decompose.
const CYRILLIC: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  ђ: 'dj',
  е: 'e',
  ж: 'z',
  з: 'z',
  и: 'i',
  ј: 'j',
  к: 'k',
  л: 'l',
  љ: 'lj',
  м: 'm',
  н: 'n',
  њ: 'nj',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  ћ: 'c',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'c',
  ч: 'c',
  џ: 'dz',
  ш: 's',
};
const LATIN: Record<string, string> = {
  đ: 'dj',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  ð: 'd',
  þ: 'th',
  ı: 'i',
};

/** Lowercase ASCII transliteration with `-` separators; may return an empty or too-short string. */
export function slugify(name: string): string {
  let out = '';
  for (const char of name.toLowerCase()) out += CYRILLIC[char] ?? LATIN[char] ?? char;
  return out
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export type SlugProblem = 'format' | 'length' | 'reserved';

export type SlugOptions = {
  /** Platform brand names; a slug containing one is reserved. */
  brandNames?: readonly string[];
};

/** The first rule a slug breaks, or `undefined` when it is acceptable for `kind`. */
export function checkSlug(
  slug: string,
  kind: SlugKind,
  options: SlugOptions = {},
): SlugProblem | undefined {
  const { min, max } = SLUG_LIMITS[kind];
  if (!SLUG_PATTERN.test(slug)) return 'format';
  if (slug.length < min || slug.length > max) return 'length';
  if (RESERVED_SLUGS.has(slug)) return 'reserved';
  for (const brand of options.brandNames ?? []) {
    const needle = slugify(brand);
    if (needle !== '' && slug.includes(needle)) return 'reserved';
  }
  return undefined;
}

const MAX_ATTEMPTS = 1000;

/**
 * A free slug for `name`: the slugified name, a `<kind>-` prefix when that is too short or empty,
 * then `-2`, `-3`, … until it is neither reserved nor taken (BR-F02-03). `exists` answers whether a
 * slug is already used in the uniqueness scope of the kind.
 */
export async function generateSlug(
  name: string,
  kind: SlugKind,
  exists: (slug: string) => Promise<boolean> | boolean,
  options: SlugOptions = {},
): Promise<string> {
  const { min, max } = SLUG_LIMITS[kind];
  let base = slugify(name);
  if (base.length < min) base = base === '' ? kind : `${kind}-${base}`;
  base = base.slice(0, max).replace(/-+$/, '');
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${String(attempt)}`;
    const candidate = `${base.slice(0, max - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (checkSlug(candidate, kind, options) === undefined && !(await exists(candidate)))
      return candidate;
  }
  throw new Error(`No free ${kind} slug for "${name}" after ${String(MAX_ATTEMPTS)} attempts`);
}
