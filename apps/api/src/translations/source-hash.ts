import { createHash } from 'node:crypto';

/** F05 §8.6.2: `plain` values are NFC, trimmed; empty means no value. */
export function normalizeValue(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.normalize('NFC').trim();
  return text === '' ? null : text;
}

/** sha256 over the canonical JSON of the registered fields, sorted by name. */
export function sourceHash(values: Record<string, string | null | undefined>): string {
  const canon: Record<string, string | null> = {};
  for (const name of Object.keys(values).sort()) canon[name] = normalizeValue(values[name]);
  return createHash('sha256').update(JSON.stringify(canon)).digest('hex');
}
