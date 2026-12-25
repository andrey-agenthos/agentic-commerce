// F21 BR-F21-53: how the URLs of a changed `url_patterns` entry move. Shared by the settings
// handler (limit) and the redirect consumer (the rules).

const VARIABLE = /\{([a-z_.]+)\}/g;
const variables = (pattern: string) =>
  [...pattern.matchAll(VARIABLE)].map((match) => match[1] ?? '');

/** Exact redirects one pattern change may write (BR-F21-53). */
export const MAX_PATTERN_REDIRECTS = 100_000;

/**
 * One redirect rule for a changed URL pattern (`/products/{slug}` → `/p/{slug}` is
 * `/products/:slug` → `/p/:slug`), or null when the new URL needs values the old one does not
 * show: then every entity gets its own redirect.
 */
export function urlPatternRule(
  before: string,
  after: string,
): { source: string; target: string } | null {
  const both = `${before} ${after}`;
  // A value has to end where the rule's `:name` ends.
  if (/[:*$]/.test(both) || /\}[a-z0-9_{]/i.test(both)) return null;
  // Rules match without case, public ids depend on it.
  if (variables(after).includes('id')) return null;
  const known = variables(before);
  if (new Set(known).size !== known.length) return null;
  if (!variables(after).every((name) => known.includes(name))) return null;
  return {
    source: before.replace(VARIABLE, (_, name: string) => (name === 'path' ? '*' : `:${name}`)),
    target: after.replace(VARIABLE, (_, name: string) => (name === 'path' ? '$1' : `:${name}`)),
  };
}
