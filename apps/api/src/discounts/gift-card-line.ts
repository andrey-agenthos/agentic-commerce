import { ApiError } from '@commerce/contracts';

// F13 §8.11.5 `validate_gift_card_line`: the line properties of a gift card bought in the cart,
// checked by F15 on line add and update. Fixed denominations only: the face value is the variant
// price, so `amount` (open amounts) is refused until open amounts land.

const FIELDS: Record<string, number> = {
  recipient_name: 200,
  recipient_email: 320,
  sender_name: 200,
  message: 500,
  send_at: 40,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const YEAR_MS = 366 * 86_400_000;

const invalid = (field: string, reason: string) =>
  new ApiError({ code: 'INVALID', field, details: { reason } });

/** Throws INVALID when `metadata.gift_card` is present and malformed; other metadata is left alone. */
export function validateGiftCardLine(
  metadata: Record<string, unknown>,
  field: string,
  now: Date,
): void {
  const card = metadata['gift_card'];
  if (card === undefined) return;
  const at = `${field}.gift_card`;
  if (card === null || typeof card !== 'object' || Array.isArray(card)) {
    throw invalid(at, 'not_an_object');
  }
  for (const [key, value] of Object.entries(card)) {
    const max = FIELDS[key];
    if (max === undefined) throw invalid(`${at}.${key}`, 'unknown_field');
    if (value === null) continue;
    if (typeof value !== 'string' || value.length > max) throw invalid(`${at}.${key}`, 'too_long');
  }
  const fields = card as Record<string, string | null | undefined>;
  if (fields.recipient_email && !EMAIL.test(fields.recipient_email)) {
    throw invalid(`${at}.recipient_email`, 'invalid_email');
  }
  if (fields.send_at) {
    const when = Date.parse(fields.send_at);
    if (Number.isNaN(when)) throw invalid(`${at}.send_at`, 'invalid_date');
    if (when > now.getTime() + YEAR_MS) throw invalid(`${at}.send_at`, 'too_far');
  }
}
