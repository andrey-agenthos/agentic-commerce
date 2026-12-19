import { paymentError } from '@commerce/contracts';

// F16 BR-F16-45: no API accepts card numbers. A run of 13–19 digits that passes the Luhn check
// anywhere in the input is refused with PAN_NOT_ALLOWED; single spaces or dashes may split it only
// the way cards are printed (groups of 4, or 4-6-5 / 4-6-4), so UUIDs and other ids never match.
// Idempotency keys and id or token fields are not scanned. The error names the field but never
// carries the value.

const DIGIT_RUN = /\d(?:[ -]?\d)*/g;
const MAX_DEPTH = 32;

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Card grouping: one block, groups of 4 (the last may be shorter), or Amex/Diners 4-6-5 / 4-6-4. */
function cardShaped(groups: number[]): boolean {
  if (groups.length === 1) return true;
  const shape = groups.join('-');
  if (shape === '4-6-5' || shape === '4-6-4') return true;
  return groups.every((size, index) => size === 4 || (index === groups.length - 1 && size < 4));
}

/** True when the text holds something that looks like a card number. */
export function containsPan(text: string): boolean {
  for (const match of text.matchAll(DIGIT_RUN)) {
    const groups = match[0].split(/[ -]/);
    const digits = groups.join('');
    if (
      digits.length >= 13 &&
      digits.length <= 19 &&
      cardShaped(groups.map((group) => group.length)) &&
      luhnValid(digits)
    ) {
      return true;
    }
  }
  return false;
}

/** Keys whose values are identifiers, never card data: idempotency keys, ids and tokens. */
const ID_KEY = /(^|_)(id|ids|token|idempotency_key)$/;

/** The path of the first value (or key) holding a card number; undefined when clean. */
export function findPan(value: unknown, path = '', depth = 0): string | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (typeof value === 'string') return containsPan(value) ? path : undefined;
  if (typeof value === 'number' || typeof value === 'bigint') {
    return containsPan(String(value)) ? path : undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = findPan(item, `${path}[${String(index)}]`, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const at = path === '' ? key : `${path}.${key}`;
      if (containsPan(key)) return at;
      if (ID_KEY.test(key)) continue;
      const found = findPan(item, at, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Throws PAN_NOT_ALLOWED naming the first field that holds a card number. */
export function assertNoPan(input: unknown): void {
  const field = findPan(input);
  if (field !== undefined) throw paymentError('PAN_NOT_ALLOWED', field === '' ? undefined : field);
}
