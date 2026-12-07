// F17 §8.2 postal patterns: the one engine zones (F17.1), method rules and rate tables (F17.2)
// share, and the dashboard validates with. Pure and dependency free.

export const MAX_POSTAL_PATTERN_LENGTH = 200;
export const MAX_POSTAL_REGEX_LENGTH = 200;

/** `normalize_postal`: uppercase, trim, no spaces or hyphens (`"02-495"` → `"02495"`). */
export function normalizePostal(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replaceAll(/[\s-]+/g, '');
}

export type PostalPattern =
  | { kind: 'exact'; value: string }
  | { kind: 'prefix'; value: string }
  | { kind: 'range'; from: string; to: string }
  | { kind: 'regex'; source: string };

export type PostalPatternProblem =
  | 'empty'
  | 'too_long'
  | 'wildcard_position'
  | 'empty_prefix'
  | 'range_length_mismatch'
  | 'range_order'
  | 'range_empty_end'
  | 'regex_invalid'
  | 'regex_unsupported'
  | 'regex_too_long';

export type ParsedPostalPattern =
  | { ok: true; pattern: PostalPattern; canonical: string }
  | { ok: false; problem: PostalPatternProblem };

/** RE2 is a subset of what JS accepts: no look-around, no back-references, no nested repetition. */
function regexProblem(source: string): PostalPatternProblem | undefined {
  if (source.length > MAX_POSTAL_REGEX_LENGTH) return 'regex_too_long';
  if (/\(\?(?:=|!|<=|<!)/.test(source)) return 'regex_unsupported';
  if (/\\[1-9]|\\k</.test(source)) return 'regex_unsupported';
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/.test(source)) return 'regex_unsupported';
  try {
    new RegExp(source, 'u');
  } catch {
    return 'regex_invalid';
  }
  return undefined;
}

/** Parses and validates one pattern (`INVALID_POSTAL_PATTERN` when `ok` is false). */
export function parsePostalPattern(text: string): ParsedPostalPattern {
  const raw = text.trim();
  if (raw === '') return { ok: false, problem: 'empty' };
  if (raw.length > MAX_POSTAL_PATTERN_LENGTH) return { ok: false, problem: 'too_long' };
  if (raw.startsWith('re:')) {
    const source = raw.slice(3);
    if (source === '') return { ok: false, problem: 'empty' };
    const problem = regexProblem(source);
    if (problem !== undefined) return { ok: false, problem };
    return { ok: true, pattern: { kind: 'regex', source }, canonical: `re:${source}` };
  }
  if (raw.includes('..')) {
    const [from, to, ...rest] = raw.split('..');
    if (rest.length > 0 || from === undefined || to === undefined) {
      return { ok: false, problem: 'range_length_mismatch' };
    }
    const start = normalizePostal(from);
    const end = normalizePostal(to);
    if (start === '' || end === '') return { ok: false, problem: 'range_empty_end' };
    if (raw.includes('*')) return { ok: false, problem: 'wildcard_position' };
    if (start.length !== end.length) return { ok: false, problem: 'range_length_mismatch' };
    if (start > end) return { ok: false, problem: 'range_order' };
    return {
      ok: true,
      pattern: { kind: 'range', from: start, to: end },
      canonical: `${start}..${end}`,
    };
  }
  const star = raw.indexOf('*');
  if (star !== -1) {
    if (star !== raw.length - 1) return { ok: false, problem: 'wildcard_position' };
    const prefix = normalizePostal(raw.slice(0, -1));
    if (prefix === '') return { ok: false, problem: 'empty_prefix' };
    return { ok: true, pattern: { kind: 'prefix', value: prefix }, canonical: `${prefix}*` };
  }
  const value = normalizePostal(raw);
  if (value === '') return { ok: false, problem: 'empty' };
  return { ok: true, pattern: { kind: 'exact', value }, canonical: value };
}

/** Does the already normalized postal code match the pattern? */
export function matchesPostal(pattern: PostalPattern, normalized: string): boolean {
  switch (pattern.kind) {
    case 'exact':
      return normalized === pattern.value;
    case 'prefix':
      return normalized.startsWith(pattern.value);
    case 'range':
      return (
        normalized.length === pattern.from.length &&
        normalized >= pattern.from &&
        normalized <= pattern.to
      );
    case 'regex':
      return new RegExp(pattern.source, 'u').test(normalized);
  }
}

const compiled = new Map<string, PostalPattern | null>();

function compile(text: string): PostalPattern | null {
  let found = compiled.get(text);
  if (found === undefined) {
    const parsed = parsePostalPattern(text);
    found = parsed.ok ? parsed.pattern : null;
    if (compiled.size > 5000) compiled.clear();
    compiled.set(text, found);
  }
  return found;
}

/** Does `code` (any spelling) match at least one of the stored pattern strings? */
export function matchesAnyPostal(patterns: readonly string[], code: string): boolean {
  const normalized = normalizePostal(code);
  return patterns.some((text) => {
    const pattern = compile(text);
    return pattern !== null && matchesPostal(pattern, normalized);
  });
}

/** The canonical string of a valid pattern, for identity comparisons (BR-F17-04). */
export function canonicalPostalPattern(text: string): string | undefined {
  const parsed = parsePostalPattern(text);
  return parsed.ok ? parsed.canonical : undefined;
}
