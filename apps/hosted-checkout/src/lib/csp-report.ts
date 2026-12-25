// F30 §14, PCI DSS 4.0.1 req. 11.6.1: what the browser blocked on a checkout page. Only the
// directive, the origin of what was blocked and the kind of page are kept: page paths hold
// checkout ids and order tokens, which are never logged.

export type CspViolation = { directive: string; blocked: string; page: string };

const MAX_LENGTH = 100;

const PAGES: Readonly<Record<string, string>> = { c: 'checkout', o: 'order', r: 'recovery' };

/** One `application/csp-report` body; null when it is not one. */
export function cspViolation(body: unknown): CspViolation | null {
  const report = field(body, 'csp-report');
  const directive = field(report, 'effective-directive') ?? field(report, 'violated-directive');
  if (typeof directive !== 'string') return null;
  const url = parsed(field(report, 'document-uri'));
  return {
    directive: directive.slice(0, MAX_LENGTH),
    blocked: blockedSource(field(report, 'blocked-uri')),
    page: PAGES[url?.pathname.split('/')[2] ?? ''] ?? 'other',
  };
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

function parsed(value: unknown): URL | null {
  return typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
}

/** The origin of a blocked URL, or the keyword the browser gives (`inline`, `eval`, `data`). */
function blockedSource(value: unknown): string {
  const url = parsed(value);
  if (url !== null) return url.origin === 'null' ? url.protocol : url.origin;
  return typeof value === 'string' && /^[a-z-]{1,30}$/.test(value) ? value : 'unknown';
}
