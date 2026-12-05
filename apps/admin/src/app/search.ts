/**
 * List state lives in the URL as plain strings (F25 8.2: `?view=…&filter=…&sort=…&q=…&channel=…`).
 * The router's default JSON handling would turn `q=1042` into a number and re-quote strings, so
 * every value stays the text the user or a shared link wrote.
 */
export function parseSearch(searchStr: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(searchStr));
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}
