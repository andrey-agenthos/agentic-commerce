import type { Checkout } from '@commerce/contracts';
import type { Call } from './payment';

// F30.6 order summary rules, kept apart from the components so they can be tested.

type Line = Checkout['lines'][number];

/** Gift and bundle component lines have no quantity controls (F15 LINE_NOT_EDITABLE). */
export function isEditable(line: Pick<Line, 'is_gift' | 'bundle_parent_line_id'>): boolean {
  return !line.is_gift && line.bundle_parent_line_id === null;
}

/** −1 on the last unit removes the line; otherwise F15 `checkout.lines_update`. */
export async function changeQuantity(
  call: Call,
  checkoutId: string,
  line: Pick<Line, 'id' | 'quantity'>,
  delta: 1 | -1,
): Promise<void> {
  const base = `/checkout/${encodeURIComponent(checkoutId)}`;
  const quantity = line.quantity + delta;
  if (quantity <= 0) {
    await call('POST', `${base}/lines/delete`, { line_ids: [line.id] });
    return;
  }
  await call('POST', `${base}/lines/update`, { lines: [{ line_id: line.id, quantity }] });
}

/** F15 `checkout.gift_options`, as the page reads it. */
export type GiftOptions = {
  gifts: {
    promotion_rule_id: string;
    selected_variant_id: string;
    options: { variant_id: string; product_name: string; variant_name: string | null }[];
  }[];
  message: { enabled: boolean; max_length: number };
};

/** The other gifts a gift line can be changed to; empty when there is nothing to choose. */
export function giftChoicesOf(
  line: Pick<Line, 'is_gift' | 'gift_promotion_rule_id'>,
  options: GiftOptions | null,
): { value: string; label: string }[] {
  if (!line.is_gift || line.gift_promotion_rule_id === null) return [];
  const gift = options?.gifts.find((g) => g.promotion_rule_id === line.gift_promotion_rule_id);
  if (gift === undefined || gift.options.length < 2) return [];
  return gift.options.map((option) => ({
    value: option.variant_id,
    label: [option.product_name, option.variant_name].filter(Boolean).join(' – '),
  }));
}

const cents = (value: number) => Math.round(value * 100) / 100;

/**
 * The sums as the shop cart shows them (shop spec 01 §4.6 #7): each line before order discounts
 * (its own line offers already taken off), the subtotal before order discounts, each order
 * discount on its own row (promotions, codes, loyalty points). F15 line totals and its subtotal
 * are after order discounts, so showing them next to the discount rows would count those twice.
 * Subtotal + delivery − order discounts = total.
 */
export function totalsView(c: Pick<Checkout, 'lines' | 'discounts' | 'totals'>) {
  const lineAmounts = new Map(
    c.lines.map(
      (line) =>
        [
          line.id,
          cents(Number(line.undiscounted_total.gross) - Number(line.line_discount)),
        ] as const,
    ),
  );
  const orderDiscounts = c.discounts
    .filter((discount) => discount.scope === 'order' && Number(discount.amount) > 0)
    .map((discount) => ({ id: discount.id, name: discount.name, amount: Number(discount.amount) }));
  const subtotal = cents(
    Number(c.totals.subtotal.gross) + orderDiscounts.reduce((sum, entry) => sum + entry.amount, 0),
  );
  return { lineAmounts, subtotal, orderDiscounts };
}

/** The tender rows under the total and whether the amount due differs from it. */
export function tendersOf(
  totals: Pick<Checkout['totals'], 'gift_card_applied' | 'store_credit_applied'>,
) {
  const giftCards = Number(totals.gift_card_applied);
  const storeCredit = Number(totals.store_credit_applied);
  return { giftCards, storeCredit, showAmountDue: giftCards > 0 || storeCredit > 0 };
}

/** The fields of F20 `checkout.loyalty_quote` (F20.9, `CheckoutLoyaltyQuote`) the summary reads. */
export type LoyaltyQuote = {
  eligible: boolean;
  reason: string | null;
  min_points: number;
  max_points: number;
  step: number;
  spendable_points: number;
  applied_points: number;
  discount_amount: string;
  rewards: LoyaltyRewardOffer[];
};

/** A reward of the quote (F20 BR-F20-32), the fields the summary reads. */
export type LoyaltyRewardOffer = {
  id: string;
  name: string;
  points_cost: number;
  free_products: { variant_id: string; product_name: string; variant_name: string | null }[];
  applied: boolean;
  selected_variant_id: string | null;
  eligible: boolean;
  ineligible_reason: string | null;
  points_missing: number;
};

/** Reasons a member can do something about; the others hide the section (§8.4). */
const SHOWN_REASONS = new Set(['below_minimum_order', 'not_enough_points', 'points_debt']);

/**
 * What the summary shows for the signed-in shopper's points: points already used, the form to
 * use them, why a member cannot use them now, or nothing (not a member, no program, guest).
 */
export function loyaltyView(quote: LoyaltyQuote | null): 'hidden' | 'applied' | 'form' | 'reason' {
  if (quote === null) return 'hidden';
  if (quote.applied_points > 0) return 'applied';
  if (quote.eligible) return 'form';
  return quote.reason !== null && SHOWN_REASONS.has(quote.reason) ? 'reason' : 'hidden';
}

/**
 * The rewards the summary lists: the ones on the checkout, the ones the member can use now, and
 * the ones only points or the order amount keep away.
 */
export const shownRewards = (quote: LoyaltyQuote | null): LoyaltyRewardOffer[] =>
  (quote?.rewards ?? []).filter(
    (reward) =>
      reward.applied ||
      reward.eligible ||
      reward.ineligible_reason === 'not_enough_points' ||
      reward.ineligible_reason === 'below_minimum_order',
  );

/** The points the shopper typed when F20 would take them: in range and a multiple of the step. */
export function pointsToUse(text: string, quote: LoyaltyQuote): number | null {
  if (!/^\d{1,9}$/.test(text.trim())) return null;
  const points = Number(text.trim());
  if (points < quote.min_points || points > quote.max_points) return null;
  return quote.step > 1 && points % quote.step !== 0 ? null : points;
}
