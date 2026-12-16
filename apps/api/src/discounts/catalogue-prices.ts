import { db, eq, schema } from '@commerce/db';
import type {
  CataloguePromotionPrices,
  PromotedPrice,
  PromotionInputLine,
} from '../price-lists/ports.js';
import { loadDiscountConfig, type GiftCatalog } from './engine/config.js';
import { evaluateItemsAndOrder } from './engine/engine.js';
import type { EngineContext } from './engine/types.js';
import { DbCatalogueFacts, type CatalogueFactsSource } from './facts.js';
import { money } from './money.js';

// F13's side of the F12 storefront price (F12 §8.6.3, §9.7, slice F12.9): step 2 of single units
// with the same engine checkout runs, so a price list's `promotion_policy` decides the storefront
// price exactly as it decides the checkout line. Steps 3–4 (offers, order promotions, vouchers)
// depend on the cart and are not part of a unit price.

/** Step 2 needs no gift candidates. */
const NO_GIFTS: GiftCatalog = { candidates: () => Promise.resolve({}) };

export class EngineCataloguePrices implements CataloguePromotionPrices {
  readonly facts: CatalogueFactsSource;

  constructor(facts: CatalogueFactsSource = new DbCatalogueFacts()) {
    this.facts = facts;
  }

  async apply(input: {
    environmentId: string;
    channel: { id: string; currency: string; decimals: number };
    shopper: { customer_id: string | null; group_ids: readonly string[] };
    lines: readonly PromotionInputLine[];
    locale: string | null;
    now: Date;
  }): Promise<Map<string, PromotedPrice>> {
    const out = new Map<string, PromotedPrice>();
    if (input.lines.length === 0) return out;
    const facts = await this.facts.forVariants(input.lines.map((line) => line.variant_id));
    const [channel] = await db
      .select({ timezone: schema.channel.timezone })
      .from(schema.channel)
      .where(eq(schema.channel.id, input.channel.id))
      .limit(1);
    const lines = input.lines.flatMap((line, index) => {
      const product = facts.get(line.variant_id)?.product_id;
      if (!product) return [];
      return [
        {
          line_id: line.variant_id,
          variant_id: line.variant_id,
          product_id: product,
          quantity: line.quantity,
          base_unit_price: line.base_unit_price,
          price_source: line.price_source,
          price_list: line.price_list,
          compare_at_unit_price: null,
          is_gift: false,
          bundle_parent_line_id: null,
          sort_index: index,
        },
      ];
    });
    const authenticated = input.shopper.customer_id !== null;
    const ctx: EngineContext = {
      now: input.now,
      checkout_id: null,
      surface: 'storefront',
      locale: input.locale,
      channel: {
        id: input.channel.id,
        currency: input.channel.currency,
        decimals: input.channel.decimals,
        timezone: channel?.timezone ?? 'UTC',
      },
      customer: authenticated
        ? {
            id: input.shopper.customer_id,
            email: null,
            is_authenticated: true,
            group_ids: [...input.shopper.group_ids].sort(),
            segment_ids: [],
            loyalty_tier_id: null,
            prior_orders_count: null,
          }
        : null,
      lines,
      shipping: null,
      voucher_codes: [],
      loyalty_discounts: [],
      declined_gift_rule_ids: [],
      selected_gift_variants: {},
      checkout_metadata: {},
      options: { trace: false },
    };
    const config = await loadDiscountConfig(input.environmentId, ctx, {
      facts: this.facts,
      gifts: NO_GIFTS,
    });
    const result = evaluateItemsAndOrder(ctx, config);
    const places = input.channel.decimals;
    for (const line of result.lines) {
      const catalogue = result.applied_discounts.find(
        (applied) => applied.id === line.catalogue_discount_id,
      );
      out.set(line.line_id, {
        unit_price: money(line.catalogue_unit_price, places),
        base_unit_price: money(line.base_unit_price, places),
        price_source: line.price_source === 'price_list' ? 'price_list' : 'listing',
        promotion_name: catalogue?.name ?? null,
      });
    }
    return out;
  }
}
