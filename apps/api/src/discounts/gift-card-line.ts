import { ApiError } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { money, units } from './money.js';
import { loadSettings } from './settings.js';

// F13 §8.11.5 `validate_gift_card_line`: the line properties of a gift card bought in the cart,
// checked by F15 on line add and update. A fixed denomination's face value is the variant price, so
// `amount` is refused there; an open-amount variant (F07 `is_open_amount`) needs `amount`, within
// the channel listing's `open_amount_min`/`open_amount_max` and the store's
// `gift_card_open_amount_limits[currency]`; F15 prices the line at that amount.

const FIELDS: Record<string, number> = {
  amount: 40,
  recipient_name: 200,
  recipient_email: 320,
  sender_name: 200,
  message: 500,
  send_at: 40,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AMOUNT = /^\d{1,15}(?:\.(\d{1,4}))?$/;
const YEAR_MS = 366 * 86_400_000;

const invalid = (field: string, reason: string, extra: Record<string, unknown> = {}) =>
  new ApiError({ code: 'INVALID', field, details: { reason, ...extra } });

/** The variant and checkout a gift card line is checked against. */
export type GiftCardLineTarget = {
  variant: { isOpenAmount: boolean; openAmountMin: string | null; openAmountMax: string | null };
  environmentId: string;
  currency: string;
};

/** The shopper's amount of an open-amount gift card line (`metadata.gift_card.amount`), if any. */
export function openAmountOf(metadata: unknown): string | null {
  const card = (metadata as Record<string, unknown> | null)?.['gift_card'];
  if (card === null || typeof card !== 'object' || Array.isArray(card)) return null;
  const amount = (card as Record<string, unknown>)['amount'];
  return typeof amount === 'string' && AMOUNT.test(amount) ? amount : null;
}

async function currencyDecimals(code: string): Promise<number> {
  const [row] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, code))
    .limit(1);
  return row?.decimals ?? 2;
}

/** The tighter of two bounds (`higher` picks the larger); either may be missing. */
function tighter(a: string | null | undefined, b: string | null | undefined, higher: boolean) {
  const ua = units(a);
  const ub = units(b);
  if (ua === null || ub === null) return ua ?? ub;
  return (higher ? ub > ua : ub < ua) ? ub : ua;
}

/** `amount` of an open-amount line: a positive decimal in the currency's places, within bounds. */
async function checkAmount(
  amount: string | null | undefined,
  field: string,
  target: GiftCardLineTarget,
): Promise<void> {
  if (amount === undefined || amount === null || amount === '') throw invalid(field, 'required');
  const match = AMOUNT.exec(amount);
  const value = match ? units(amount) : null;
  if (!match || value === null || value <= 0n) throw invalid(field, 'invalid_amount');
  const decimals = await currencyDecimals(target.currency);
  if ((match[1] ?? '').replace(/0+$/, '').length > decimals) {
    throw invalid(field, 'too_many_decimals');
  }
  const limits = (await loadSettings(target.environmentId)).gift_card_open_amount_limits[
    target.currency
  ];
  const min = tighter(target.variant.openAmountMin, limits?.min, true);
  const max = tighter(target.variant.openAmountMax, limits?.max, false);
  const bounds = {
    min: min === null ? null : money(min, decimals),
    max: max === null ? null : money(max, decimals),
    currency: target.currency,
  };
  if (min !== null && value < min) throw invalid(field, 'below_minimum', bounds);
  if (max !== null && value > max) throw invalid(field, 'above_maximum', bounds);
}

/**
 * Throws INVALID when `metadata.gift_card` is malformed; other metadata is left alone. `amount` is
 * required for an open-amount variant (`target.variant`) and refused for any other.
 */
export async function validateGiftCardLine(
  metadata: Record<string, unknown>,
  field: string,
  now: Date,
  target?: GiftCardLineTarget,
): Promise<void> {
  const card = metadata['gift_card'];
  const at = `${field}.gift_card`;
  const open = target?.variant.isOpenAmount === true;
  if (card === undefined) {
    if (open) throw invalid(`${at}.amount`, 'required');
    return;
  }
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
  if (target && open) await checkAmount(fields.amount, `${at}.amount`, target);
  else if (fields.amount !== undefined && fields.amount !== null) {
    throw invalid(`${at}.amount`, 'not_open_amount');
  }
}
