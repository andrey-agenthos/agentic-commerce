import type { UrlRedirect } from '@commerce/contracts';

// F21.14 part 1: the redirect CSV of the dashboard import and export (§12.7), read and written in
// the browser until F23 import and export jobs exist. Columns: source, target, status, match.

export type RedirectCsvItem = {
  source_path: string;
  match_type: 'exact' | 'prefix' | 'pattern';
  target_type: 'path' | 'url' | 'none';
  target_path?: string;
  target_url?: string;
  status_code: 301 | 302 | 307 | 308 | 410;
};
export type RedirectCsvProblem = {
  line: number;
  reason: 'columns' | 'source' | 'target' | 'status' | 'match';
};
export type RedirectCsv = {
  rows: { line: number; item: RedirectCsvItem }[];
  problems: RedirectCsvProblem[];
};

const STATUSES = [301, 302, 307, 308, 410] as const;
const MATCHES = ['exact', 'prefix', 'pattern'] as const;

/** Splits CSV text into records: quoted fields, doubled quotes, CRLF, the given delimiter. */
export function csvRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** Reads the import file; every data row is a redirect or a problem with its line number. */
export function parseRedirectCsv(raw: string): RedirectCsv {
  const text = raw.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
  const [header = [], ...records] = csvRecords(text, delimiter);
  const column = (name: string) => header.findIndex((cell) => cell.trim().toLowerCase() === name);
  const at = { source: column('source'), target: column('target') };
  const status = column('status');
  const match = column('match');
  if (at.source < 0 || at.target < 0)
    return { rows: [], problems: [{ line: 1, reason: 'columns' }] };
  const out: RedirectCsv = { rows: [], problems: [] };
  records.forEach((record, index) => {
    const line = index + 2;
    const cell = (i: number) => (i < 0 ? '' : (record[i] ?? '').trim());
    if (record.every((value) => value.trim() === '')) return;
    const source = cell(at.source);
    const target = cell(at.target);
    const statusText = cell(status);
    const statusCode = statusText === '' ? (target === '' ? 410 : 301) : Number(statusText);
    const matchType = (cell(match).toLowerCase() || 'exact') as RedirectCsvItem['match_type'];
    if (!source.startsWith('/')) out.problems.push({ line, reason: 'source' });
    else if (!(STATUSES as readonly number[]).includes(statusCode)) {
      out.problems.push({ line, reason: 'status' });
    } else if (!MATCHES.includes(matchType)) out.problems.push({ line, reason: 'match' });
    else if (statusCode === 410) {
      if (target !== '') out.problems.push({ line, reason: 'target' });
      else {
        out.rows.push({
          line,
          item: {
            source_path: source,
            match_type: matchType,
            target_type: 'none',
            status_code: 410,
          },
        });
      }
    } else if (target.startsWith('/')) {
      out.rows.push({
        line,
        item: {
          source_path: source,
          match_type: matchType,
          target_type: 'path',
          target_path: target,
          status_code: statusCode as RedirectCsvItem['status_code'],
        },
      });
    } else if (/^https?:\/\/\S+$/i.test(target)) {
      out.rows.push({
        line,
        item: {
          source_path: source,
          match_type: matchType,
          target_type: 'url',
          target_url: target,
          status_code: statusCode as RedirectCsvItem['status_code'],
        },
      });
    } else out.problems.push({ line, reason: 'target' });
  });
  return out;
}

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
