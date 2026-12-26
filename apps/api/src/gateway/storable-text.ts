import { ApiError } from '@commerce/contracts';

/**
 * Refuses text Postgres cannot store: the null character and halves of a surrogate pair. They reach
 * the API from broken clients and scanners, in any field, so one check stands before every schema.
 */
export function assertStorableText(input: unknown): void {
  const field = unstorable(input, '');
  if (field === undefined) return;
  throw new ApiError({
    code: 'INVALID',
    ...(field === '' ? {} : { field }),
    details: { reason: 'unsupported_characters' },
  });
}

/** The path of the first bad text, or undefined. Keys count too: JSON columns store them. */
function unstorable(value: unknown, path: string): string | undefined {
  if (typeof value === 'string') return isStorable(value) ? undefined : path;
  if (typeof value !== 'object' || value === null) return undefined;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = unstorable(item, `${path}[${index}]`);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const [key, item] of Object.entries(value)) {
    if (!isStorable(key)) return path;
    const found = unstorable(item, path === '' ? key : `${path}.${key}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

function isStorable(text: string): boolean {
  return !text.includes('\u0000') && text.isWellFormed();
}

/** The same value with the characters `assertStorableText` refuses replaced, for a log. */
export function storableCopy(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll('\u0000', '\uFFFD').toWellFormed();
  if (Array.isArray(value)) return value.map(storableCopy);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [storableCopy(key), storableCopy(item)]),
  );
}
