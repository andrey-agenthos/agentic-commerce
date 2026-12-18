// F14 §8.1 on the checkout takes phones in international form (`+` or `00`). The page reads a
// local number in the address country (F30 §9 "local phone numbers"): separators removed, the
// trunk `0` dropped and the country's calling code (F05 `country.phone_prefix`) put in front, so
// `061 123 456` in BA is sent as `+38761123456`. Anything else is sent as typed and F14 judges it.

/** Whether a typed number needs the country's calling code in front. */
export function isLocalPhone(raw: string): boolean {
  const text = raw.replaceAll(/[\s.\-()/]/g, '');
  return /^\d+$/.test(text) && !text.startsWith('00');
}

/** The number in international form when it is local and the prefix is known. */
export function internationalPhone(raw: string, prefix: string | null): string {
  const text = raw.replaceAll(/[\s.\-()/]/g, '');
  if (prefix === null || !isLocalPhone(raw)) return raw;
  const code = prefix.startsWith('+') ? prefix : `+${prefix}`;
  return `${code}${text.startsWith('0') ? text.slice(1) : text}`;
}
