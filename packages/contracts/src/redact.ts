/**
 * Redaction of logged payloads (F04 §8.19: API request logs, MCP arguments, integration logs).
 * `redactSecrets` is what is stored: values under secret-like keys never reach the log. Masking of
 * personal data happens when a log is read, by a viewer who may see it, and is not here.
 */
const REDACT_KEYS =
  /(pass(word)?|secret|token|api[_-]?key|authorization|cookie|card(_number)?|pan|cvc|cvv|iban|account_number|routing|ssn|pesel|private_key|client_secret|refresh)/i;

export const REDACTED = '[REDACTED]';
const MAX_STRING_BYTES = 2048;
const MAX_DEPTH = 12;

function truncate(text: string): string {
  const bytes = Buffer.byteLength(text);
  if (bytes <= MAX_STRING_BYTES) return text;
  return `${Buffer.from(text).subarray(0, MAX_STRING_BYTES).toString('utf8')}…[truncated ${bytes - MAX_STRING_BYTES} bytes]`;
}

/** A copy of `value` with secret-keyed values replaced and long strings cut at 2 KB. */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return truncate(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[TOO DEEP]';
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = REDACT_KEYS.test(key) ? REDACTED : redactSecrets(item, depth + 1);
  }
  return out;
}
