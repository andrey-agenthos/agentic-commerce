// F25 12.10: the metadata editor's model and limits (01 §5: public and private `metadata` jsonb).

export const METADATA_LIMITS = {
  keys: 100,
  keyLength: 128,
  valueBytes: 4 * 1024,
  totalBytes: 64 * 1024,
} as const;

/** One row of the editor; `json` rows hold JSON text, the others plain text. */
export type MetadataEntry = { key: string; value: string; json: boolean };

export type RowProblem =
  'key_empty' | 'key_too_long' | 'duplicate' | 'value_too_large' | 'invalid_json';

const encoder = new TextEncoder();

export function entriesFromObject(object: Readonly<Record<string, unknown>>): MetadataEntry[] {
  return Object.entries(object).map(([key, value]) =>
    typeof value === 'string'
      ? { key, value, json: false }
      : { key, value: JSON.stringify(value), json: true },
  );
}

function jsonIsValid(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export type MetadataCheck = {
  rows: (RowProblem | null)[];
  keyCount: number;
  totalBytes: number;
  tooManyKeys: boolean;
  tooLarge: boolean;
  ok: boolean;
};

/** Live validation: the limits of 12.10 and the duplicate-key rule, row by row. */
export function checkEntries(entries: readonly MetadataEntry[]): MetadataCheck {
  const seen = new Set<string>();
  let totalBytes = 0;
  const rows = entries.map((entry): RowProblem | null => {
    const valueBytes = encoder.encode(entry.value).length;
    totalBytes += encoder.encode(entry.key).length + valueBytes;
    if (entry.key.trim() === '') return 'key_empty';
    if (entry.key.length > METADATA_LIMITS.keyLength) return 'key_too_long';
    if (seen.has(entry.key)) return 'duplicate';
    seen.add(entry.key);
    if (valueBytes > METADATA_LIMITS.valueBytes) return 'value_too_large';
    if (entry.json && !jsonIsValid(entry.value)) return 'invalid_json';
    return null;
  });
  const tooManyKeys = entries.length > METADATA_LIMITS.keys;
  const tooLarge = totalBytes > METADATA_LIMITS.totalBytes;
  return {
    rows,
    keyCount: entries.length,
    totalBytes,
    tooManyKeys,
    tooLarge,
    ok: !tooManyKeys && !tooLarge && rows.every((row) => row === null),
  };
}

/** The payload object; call only when `checkEntries(...).ok`. */
export function entriesToObject(entries: readonly MetadataEntry[]): Record<string, unknown> {
  return Object.fromEntries(
    entries.map((entry) => [
      entry.key,
      entry.json ? (JSON.parse(entry.value) as unknown) : entry.value,
    ]),
  );
}

/** `app.<id>.…` keys belong to an app: read-only here unless editing as that app. */
export function appNamespaceOf(key: string): string | null {
  return /^app\.([A-Za-z0-9_-]+)\./.exec(key)?.[1] ?? null;
}
