import type { ManualSettings } from '@commerce/contracts';
import { invalid } from '../attributes/support.js';

// F16 §5.1.3 `manual_settings` of offline gateways: IBAN (mod-97) and BIC checks, the payment
// reference template and its placeholders, defaults per method type (BR-F16-05).

/** §5.1.3 placeholders of `payment_reference_template`, with their longest rendered length. */
export const REFERENCE_PLACEHOLDERS: Readonly<Record<string, number>> = {
  order_number: 12,
  order_id_short: 8,
  checkout_id_short: 8,
  customer_id_short: 8,
  yyyy: 4,
  random6: 6,
};

/** SEPA remittance limits: at most 35 characters from this set (§5.1.3). */
export const REFERENCE_MAX_LENGTH = 35;
const REFERENCE_CHARS = /^[A-Za-z0-9/\-?:().,'+ ]*$/;

/** ISO 13616 mod-97 check of an IBAN (spaces ignored, case-insensitive). */
export function isValidIban(value: string): boolean {
  const iban = value.replaceAll(' ', '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** ISO 9362 BIC: bank (4 letters), country (2 letters), location (2), optional branch (3). */
export function isValidBic(value: string): boolean {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value.toUpperCase());
}

/**
 * Checks a reference template: only known placeholders, allowed characters, and the longest
 * rendering fits 35 characters. Returns the problem, or null.
 */
export function referenceTemplateProblem(template: string): string | null {
  let length = 0;
  const literal = template.replaceAll(/\{([a-z0-9_]+)\}/g, (_match, name: string) => {
    const max = REFERENCE_PLACEHOLDERS[name];
    if (max === undefined) {
      length = Number.NaN;
      return '';
    }
    length += max;
    return '';
  });
  if (Number.isNaN(length)) return 'unknown_placeholder';
  if (/[{}]/.test(literal)) return 'unknown_placeholder';
  if (!REFERENCE_CHARS.test(literal)) return 'invalid_characters';
  if (literal.length + length > REFERENCE_MAX_LENGTH) return 'too_long';
  return null;
}

/** Validates and normalizes `manual_settings` (§5.1.3); throws INVALID with the field. */
export function cleanManualSettings(
  input: ManualSettings,
  field = 'manual_settings',
): Record<string, unknown> {
  const out: Record<string, unknown> = { method_type: input.method_type };
  if (input.instructions_markdown !== undefined && input.instructions_markdown !== null) {
    const text = input.instructions_markdown.trim();
    if (text !== '') out['instructions_markdown'] = text;
  }
  if (input.bank_account) {
    const account = input.bank_account;
    const iban = account.iban.replaceAll(' ', '').toUpperCase();
    if (!isValidIban(iban)) throw invalid(`${field}.bank_account.iban`, 'iban_checksum');
    const bic = account.bic ? account.bic.toUpperCase() : null;
    if (bic !== null && !isValidBic(bic)) throw invalid(`${field}.bank_account.bic`, 'bic_format');
    out['bank_account'] = {
      account_holder: account.account_holder.trim(),
      iban,
      bic,
      bank_name: account.bank_name?.trim() || null,
      currency: account.currency ? account.currency.toUpperCase() : null,
    };
  }
  if (input.payment_reference_template) {
    const problem = referenceTemplateProblem(input.payment_reference_template);
    if (problem !== null) {
      throw invalid(`${field}.payment_reference_template`, problem, {
        max_length: REFERENCE_MAX_LENGTH,
        placeholders: Object.keys(REFERENCE_PLACEHOLDERS),
      });
    }
    out['payment_reference_template'] = input.payment_reference_template;
  }
  const transfer = input.method_type === 'bank_transfer' || input.method_type === 'invoice';
  if (input.due_days !== undefined && input.due_days !== null) out['due_days'] = input.due_days;
  else if (input.method_type === 'bank_transfer') out['due_days'] = 7;
  else if (input.method_type === 'invoice') out['due_days'] = 30;
  if (input.method_type === 'bank_transfer') {
    out['payment_reference_template'] ??= 'ORDER-{order_number}';
  }
  // Offline methods complete checkouts before the money arrives (§5.1.3: "locked on").
  out['allows_unpaid_completion'] = input.allows_unpaid_completion ?? true;
  out['auto_cancel_unpaid'] = input.auto_cancel_unpaid ?? transfer;
  if (input.reminder_days_before_due !== undefined) {
    out['reminder_days_before_due'] = [...new Set(input.reminder_days_before_due)].sort(
      (a, b) => b - a,
    );
  } else if (transfer) out['reminder_days_before_due'] = [3, 1];
  return out;
}

/** BR-F16-05: a manual gateway records charges and refunds and never authorizes. */
export const MANUAL_CAPABILITIES: Readonly<Record<string, unknown>> = {
  authorize: false,
  charge: true,
  refund: true,
  partial_refund: true,
  multiple_refunds: true,
  void: false,
  partial_capture: false,
  multiple_captures: false,
  tokenization: false,
  off_session: false,
  webhooks: false,
  status_polling: false,
};
