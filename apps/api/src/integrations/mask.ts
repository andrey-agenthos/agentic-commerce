// F24 BR-F24-60 / AC-F24-22: personal data in a stored (already secret-redacted) log payload is
// masked when it is read by someone without `integrations:read_payloads` and `customers:read`.

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const PII_KEYS =
  /^(e?-?mail|phone|mobile|first_?name|last_?name|full_?name|name|street|street_address_\d|address(_\d)?|postal_code|city|vat_id|company_name|date_of_birth)$/i;
const MASK = '***';

export function maskPii(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(EMAIL, `$1${MASK}@$2`);
  if (value === null || typeof value !== 'object' || depth > 12) return value;
  if (Array.isArray(value)) return value.map((item) => maskPii(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] =
      PII_KEYS.test(key) && (typeof item === 'string' || typeof item === 'number')
        ? MASK
        : maskPii(item, depth + 1);
  }
  return out;
}
