import type { UrlRedirect } from '@commerce/contracts';

// F21.14 part 1: the redirect CSV export of the dashboard (§12.7); the reader lives in contracts.

export type { RedirectCsv, RedirectCsvItem, RedirectCsvProblem } from '@commerce/contracts';
export { parseRedirectCsv } from '@commerce/contracts';

const quote = (value: string) =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/**
 * The export file in the import's columns; an entity target is written as `entity:type:id` and is
 * not read back by the import (its target changes with the entity's URL).
 */
export function redirectsToCsv(redirects: readonly UrlRedirect[]): string {
  const lines = redirects.map((redirect) => {
    const target =
      redirect.target_path ??
      redirect.target_url ??
      (redirect.target_entity
        ? `entity:${redirect.target_entity.type}:${redirect.target_entity.id ?? ''}`
        : '');
    return [redirect.source_path, target, String(redirect.status_code), redirect.match_type]
      .map(quote)
      .join(',');
  });
  return ['source,target,status,match', ...lines].join('\r\n') + '\r\n';
}
