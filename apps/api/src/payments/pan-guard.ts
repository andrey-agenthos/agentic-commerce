import { paymentError } from '@commerce/contracts';

// F16 BR-F16-45: no API accepts card numbers. A run of 13–19 digits (single spaces or dashes
// between them allowed) that passes the Luhn check anywhere in the input is refused with
// PAN_NOT_ALLOWED. The error names the field but never carries the value.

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

/** True when the text holds something that looks like a card number. */
export function containsPan(text: string): boolean {
  for (const match of text.matchAll(DIGIT_RUN)) {
    const digits = match[0].replaceAll(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return true;
  }
  return false;
}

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
