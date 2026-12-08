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

const PII_KEYS =
  /(email|phone|first_name|last_name|street_address_1|street_address_2|postal_code|vat_id|ip|birth)/i;
export const PII_MASK = '[PII]';

function maskEmail(value: string): string {
  const at = value.indexOf('@');
  if (at < 1) return PII_MASK;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${value.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
}

function maskPhone(value: string): string {
  const digits = value.replace(/[^\d+]/g, '');
  if (digits.length < 6) return PII_MASK;
  const head = digits.startsWith('+') ? digits.slice(0, 3) : digits.slice(0, 2);
  return `${head}${'*'.repeat(digits.length - head.length - 2)}${digits.slice(-2)}`;
}

/**
 * §8.19 read-time masking: values under personal-data keys are shown as `j***@e***.com`,
 * `+48*******89` or `[PII]` to a viewer who may not see them. Stored logs keep them.
 */
export function maskPersonalData(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => maskPersonalData(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!PII_KEYS.test(key) || item === null || typeof item === 'object') {
      out[key] = maskPersonalData(item, depth + 1);
    } else if (typeof item === 'string' && /email/i.test(key)) {
      out[key] = maskEmail(item);
    } else if (typeof item === 'string' && /phone/i.test(key)) {
      out[key] = maskPhone(item);
    } else {
      out[key] = PII_MASK;
    }
  }
  return out;
}
