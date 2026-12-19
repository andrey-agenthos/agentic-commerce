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

/** The tender rows under the total and whether the amount due differs from it. */
export function tendersOf(
  totals: Pick<Checkout['totals'], 'gift_card_applied' | 'store_credit_applied'>,
) {
  const giftCards = Number(totals.gift_card_applied);
  const storeCredit = Number(totals.store_credit_applied);
  return { giftCards, storeCredit, showAmountDue: giftCards > 0 || storeCredit > 0 };
}
