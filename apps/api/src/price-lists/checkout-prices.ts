import { encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type {
  BasePrice,
  BasePriceLine,
  BasePrices,
  PricingContext,
} from '../checkout/pricing/steps.js';
import { unitsOf } from '../checkout/pricing/steps.js';
import {
  resolvePriceListDependencies,
  type PriceListDependencies,
  type PriceListsModuleOptions,
} from './ports.js';
import { priceResolver, type PriceResolver } from './resolver.js';

// F12 §8.6 `price.resolve` as step 1 of the F15 pricing pipeline (F15 §8.1): the customer's
// price-list price for the variant's aggregated quantity in the cart, else the F07 listing price.
// A list with `report_as_discount` prices the line at its list price here; its `source =
// price_list` AppliedDiscount (listing − list price) joins with the F13 step in F15.5.

export class PriceListCheckoutPrices implements BasePrices {
  private readonly deps: PriceListDependencies;
  private readonly resolver: PriceResolver;

  constructor(options: PriceListsModuleOptions = {}) {
    this.deps = resolvePriceListDependencies(options);
    this.resolver = priceResolver(this.deps);
  }

  async resolve(
    ctx: PricingContext,
    lines: readonly BasePriceLine[],
  ): Promise<Map<string, BasePrice>> {
    const out = new Map<string, BasePrice>();
    if (lines.length === 0) return out;
    const listing = (line: BasePriceLine): BasePrice => ({
      amount: line.listing.price === null ? null : unitsOf(line.listing.price),
      source: 'listing',
      priceListId: null,
    });
    const channel = await this.resolver.channel(encodePublicId('chn', ctx.channelId), 'channel');
    const cartLines = [...new Map(lines.map((l) => [l.variantId, l.quantity])).entries()].map(
      ([variant_id, quantity]) => ({ variant_id, quantity }),
    );
    // One resolution per aggregated quantity (quantity tiers).
    const byQuantity = new Map<number, BasePriceLine[]>();
    for (const line of lines) {
      byQuantity.set(line.quantity, [...(byQuantity.get(line.quantity) ?? []), line]);
    }
    for (const [quantity, group] of byQuantity) {
      const variantIds = [...new Set(group.map((line) => line.variantId))];
      let resolved: Awaited<ReturnType<PriceResolver['resolve']>>;
      try {
        resolved = await this.resolver.resolve({
          environmentId: ctx.environmentId,
          channel,
          variantIds,
          customerId: ctx.customerId,
          quantity,
          cartLines,
          at: ctx.now,
        });
      } catch {
        // A variant F12 cannot load (deleted meanwhile): the listing answers, problems follow.
        for (const line of group) out.set(line.lineId, listing(line));
        continue;
      }
      const byVariant = new Map(resolved.map((r) => [r.variant_id, r]));
      for (const line of group) {
        const r = byVariant.get(line.variantId);
        if (!r) {
          out.set(line.lineId, listing(line));
        } else if (!r.available) {
          out.set(line.lineId, { amount: null, source: 'listing', priceListId: null });
        } else if (r.source === 'price_list') {
          const price = r.list_unit_price ?? r.base_unit_price;
          out.set(line.lineId, {
            amount: price === null ? null : unitsOf(price),
            source: 'price_list',
            priceListId: r.price_list_id,
          });
        } else {
          out.set(line.lineId, {
            amount: r.base_unit_price === null ? null : unitsOf(r.base_unit_price),
            source: 'listing',
            priceListId: null,
          });
        }
      }
    }
    return out;
  }

  /** §8.2 hash input: the customer's groups and the last change of the channel's live lists. */
  async version(ctx: PricingContext): Promise<string> {
    const groups =
      ctx.customerId === null ? [] : (await this.deps.customers.groupsOf(ctx.customerId)).sort();
    const rows = await db.execute<{ v: string | null }>(sql`
      with lists as (
        select id, updated_at from price_list
         where status = 'active' and (channel_id is null or channel_id = ${ctx.channelId})
           and currency = ${ctx.currency})
      select greatest(
        (select max(updated_at) from lists),
        (select max(e.updated_at) from price_list_entry e where e.price_list_id in (select id from lists)),
        (select max(a.created_at) from price_list_assignment a where a.price_list_id in (select id from lists))
      )::text as v`);
    return `${groups.join(',')}|${rows.rows[0]?.v ?? 'none'}`;
  }
}
