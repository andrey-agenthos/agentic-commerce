import { db, newId, schema } from '@commerce/db';
import type { CatalogApp } from './catalog-app.js';

let sequence = 0;

/** A placed order with only its totals, for reports that add orders up. Answers the raw id. */
export async function placedOrder(
  app: CatalogApp,
  input: {
    channelId: string;
    customerId?: string;
    email: string;
    total: string;
    refunded?: string;
    currency: string;
    placedAt: Date;
    status?: 'fulfilled' | 'cancelled';
  },
): Promise<string> {
  const id = newId();
  await app.inEnvironment(() =>
    db.insert(schema.salesOrder).values({
      id,
      environment_id: app.env.id,
      number: String(70_000 + (sequence += 1)),
      public_token: `placed-${id}`,
      status: input.status ?? 'fulfilled',
      origin: 'checkout',
      channel_id: input.channelId,
      customer_id: input.customerId ?? null,
      customer_email: input.email,
      customer_locale: 'bs',
      billing_address: {
        first_name: 'Ana',
        street_address_1: 'Fejićeva 1',
        city: 'Mostar',
        country: 'BA',
      },
      requires_shipping: false,
      currency: input.currency,
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_gross_amount: '0',
      shipping_net_amount: '0',
      total_gross_amount: input.total,
      total_refunded_amount: input.refunded ?? '0',
      total_tax_amount: '0',
      amount_due: '0',
      placed_at: input.placedAt,
    }),
  );
  return id;
}
