/** The regional-indicator flag of an ISO 3166-1 alpha-2 code; empty for anything else. */
export function flagOf(code: string): string {
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '';
  return String.fromCodePoint(...Array.from(upper, (char) => 0x1f1a5 + char.charCodeAt(0)));
}
