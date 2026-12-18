import { db, eq, schema } from '@commerce/db';
import type { CheckoutSnapshot, CheckoutSnapshots } from '../discounts/ports.js';
import { loadDelivery } from './delivery.js';

// F15's side of the F13.11 simulator port: a checkout as the discount engine reads it (lines at
// their stored step-1 base prices, attached codes, customer, delivery). Read-only.

export class DbCheckoutSnapshots implements CheckoutSnapshots {
  async snapshot(checkoutId: string): Promise<CheckoutSnapshot | null> {
    const [row] = await db
      .select()
      .from(schema.checkout)
      .where(eq(schema.checkout.id, checkoutId))
      .limit(1);
    if (!row) return null;
    const lines = await db
      .select()
      .from(schema.checkoutLine)
      .where(eq(schema.checkoutLine.checkout_id, checkoutId))
      .orderBy(schema.checkoutLine.sort_index, schema.checkoutLine.id);
    const delivery = await loadDelivery(checkoutId);
    const shipTo = row.shipping_address;
    return {
      id: row.id,
      status: row.status,
      channelId: row.channel_id,
      locale: row.locale,
      customer: { id: row.customer_id, email: row.email },
      lines: lines
        .filter(
          (line) =>
            line.variant_id !== null &&
            line.quantity > 0 &&
            !line.is_gift &&
            line.line_kind !== 'bundle_component',
        )
        .map((line) => ({
          lineId: line.id,
          variantId: line.variant_id as string,
          quantity: line.quantity,
          baseUnitAmount: line.base_unit_price_amount,
          priceSource: line.price_override_amount === null ? 'listing' : 'override',
          compareAtUnitAmount: line.compare_at_unit_price_amount,
          isGift: false,
        })),
      promoCodes: row.promo_codes.map((code) => code.code),
      declinedGiftRuleIds: row.declined_gift_rule_ids,
      selectedGiftVariants: row.selected_gift_variants,
      shipping: shipTo
        ? {
            country: shipTo.country,
            countryArea: shipTo.country_area,
            methodId: delivery?.shipping_method_id ?? null,
            price: delivery?.quoted_price_amount ?? null,
          }
        : null,
      metadata: row.metadata,
    };
  }
}
