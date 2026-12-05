/**
 * Output safety for tool results. Whatever a tool returns is merchant or customer data (product
 * descriptions, notes, messages), written by people who may be trying to steer the agent that
 * reads it. This removes the characters that hide text from the human reviewing the transcript:
 * Unicode tag characters (ASCII smuggling), bidirectional overrides, zero-width spaces and C0
 * controls other than tab and line breaks. Visible text is left as it is.
 */
const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x007f],
  [0x200b, 0x200c], // zero-width space and non-joiner (the joiner stays: emoji need it)
  [0x2060, 0x2060],
  [0xfeff, 0xfeff],
  [0x202a, 0x202e], // bidirectional embeddings and overrides
  [0x2066, 0x2069], // bidirectional isolates
  [0xe0000, 0xe007f], // tag characters
];

function isHidden(codePoint: number): boolean {
  return HIDDEN_RANGES.some(([from, to]) => codePoint >= from && codePoint <= to);
}

export function stripHidden(text: string): string {
  let out = '';
  for (const char of text) if (!isHidden(char.codePointAt(0) ?? 0)) out += char;
  return out;
}

/** The same, applied to every string (keys included) in a JSON value. */
export function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') return stripHidden(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        stripHidden(key),
        sanitizeValue(item),
      ]),
    );
  }
  return value;
}
