/** F05 §5.1: `^[A-Z]{2}[A-Z0-9+*]{2,14}$`, a VAT ID with its country prefix. */
export const VAT_ID_PATTERN = /^[A-Z]{2}[A-Z0-9+*]{2,14}$/;

/** True for an IANA zone the runtime knows (`UTC` included). */
export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Shallow merge of a settings object: keys the patch leaves out (`undefined`) stay as they were. */
export function mergeObject<T extends object>(current: T, patch: object): T {
  const merged: Record<string, unknown> = { ...(current as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as T;
}
