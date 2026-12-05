/**
 * Output safety for tool results. Whatever a tool returns is merchant or customer data (product
 * descriptions, notes, messages), written by people who may be trying to steer the agent that
 * reads it. This removes the characters that hide text from the human reviewing the transcript:
 * Unicode tag characters (ASCII smuggling), bidirectional overrides, zero-width spaces and C0
 * controls other than tab and line breaks. Visible text is left as it is.
 */
const HIDDEN =
  // eslint-disable-next-line no-control-regex -- the control characters are what this removes
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​‌⁠﻿‪-‮⁦-⁩\u{E0000}-\u{E007F}]/gu;

export function stripHidden(text: string): string {
  return text.replace(HIDDEN, '');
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
