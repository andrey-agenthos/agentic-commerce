import { domainToASCII } from 'node:url';

const LOCAL_PART = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * BR-F01-01: Unicode NFC, trimmed, lower case, the domain as punycode, at most 254 characters, and
 * RFC 5321 syntax in the practical subset (no quoted local parts). Plus-addressing is kept as it
 * is. Returns null when the address is not valid.
 */
export function normalizeEmail(raw: string): string | null {
  const text = raw.normalize('NFC').trim();
  const at = text.lastIndexOf('@');
  if (at < 1) return null;
  const local = text.slice(0, at);
  const domain = domainToASCII(text.slice(at + 1).toLowerCase());
  if (
    local.length > 64 ||
    !LOCAL_PART.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.')
  ) {
    return null;
  }
  if (local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) return null;
  const email = `${local.toLowerCase()}@${domain}`;
  return email.length <= 254 ? email : null;
}
