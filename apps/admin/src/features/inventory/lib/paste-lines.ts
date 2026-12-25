export type PastedLine = { sku: string; quantity: number };

/** `SKU,qty` per line (comma, semicolon or tab); a repeated SKU adds up. */
export function parsePastedLines(text: string): { lines: PastedLine[]; invalid: string[] } {
  const found = new Map<string, number>();
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const row = raw.trim();
    if (row === '') continue;
    const match = /^(.+?)\s*[,;\t]\s*(\d+)$/.exec(row);
    const sku = match?.[1]?.trim() ?? '';
    const quantity = Number(match?.[2]);
    if (sku === '' || !Number.isSafeInteger(quantity) || quantity < 1) invalid.push(row);
    else found.set(sku, (found.get(sku) ?? 0) + quantity);
  }
  return { lines: [...found].map(([sku, quantity]) => ({ sku, quantity })), invalid };
}

/** A whole number of at least `min`, else undefined. */
export function wholeNumber(text: string, min = 0): number | undefined {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  return Number.isSafeInteger(value) && value >= min ? value : undefined;
}
