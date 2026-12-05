import { encodePublicId } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { money } from './listing-present.js';
import type { ProductDependencies } from './ports.js';
import { emit } from './support.js';

type VariantListingRow = schema.VariantChannelListingRow;
type PriceSource = schema.PriceSource;
type PriceKind = schema.PriceKind;

/** EU Omnibus look-back (§8.6). */
export const OMNIBUS_LOOKBACK_DAYS = 30;
const DAY_MS = 86_400_000;
/** F13 sends at most this many rows per `setDiscountedPrices` call (§8.7). */
export const MAX_DISCOUNTED_ROWS = 1000;

const SOURCE_OF_ACTOR: Record<string, PriceSource> = {
  user: 'manual',
  api_key: 'api',
  app: 'app',
  system: 'system',
};

/** The history `source` and event `cause` of a write made by this principal. */
export function sourceOfContext(context: EventContext): PriceSource {
  return SOURCE_OF_ACTOR[context.principal.actor.type] ?? 'api';
}

const same = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const left = a ?? null;
  const right = b ?? null;
  return left === right || (left !== null && right !== null && Number(left) === Number(right));
};

/** Whether the row shows a reduction: a promotion price below the base, or a higher compare-at. */
export function isReduced(row: {
  price_amount: string | null;
  discounted_price_amount: string | null;
  compare_at_amount: string | null;
}): boolean {
  const effective = row.discounted_price_amount ?? row.price_amount;
  if (effective === null) return false;
  const discounted =
    row.discounted_price_amount !== null &&
    row.price_amount !== null &&
    Number(row.discounted_price_amount) < Number(row.price_amount);
  const compared =
    row.compare_at_amount !== null && Number(row.compare_at_amount) > Number(effective);
  return discounted || compared;
}

export type DiscountedPriceRow = {
  /** Raw uuids: this is an internal operation of F13, not an API surface. */
  variant_id: string;
  channel_id: string;
  discounted_price: string | null;
  promotion_id: string | null;
};
export type DiscountedPriceResult = {
  variant_id: string;
  channel_id: string;
  outcome: 'changed' | 'unchanged' | 'not_found';
  /** True when the promotion price was refused because it was not below the base price. */
  clamped: boolean;
};

type Settled = {
  /** The listing as it is stored after the reduction fields were settled. */
  row: VariantListingRow | undefined;
  /** Whether the base or the effective price changed (an event was emitted). */
  priceChanged: boolean;
  /** `prior_price` of the reduction when it is above the entered compare-at (BR-F07-37). */
  compareAtAbovePrior: boolean;
};

/**
 * The price ledger (F07 §5.7, §8.6, §8.7): history rows, the reduction period and prior price of
 * the EU Omnibus rule, `variant.price_changed` and `catalog.pricing_dirty`. All of it runs in the
 * transaction of the listing write.
 */
export function priceLedger(
  deps: ProductDependencies,
  helpers: {
    decimalsOf: (currency: string) => Promise<number>;
    recomputePriceCache: (productId: string, channelId?: string) => Promise<void>;
  },
) {
  /** §8.6: the lowest effective price in force at any moment of [from, to). */
  async function lowestEffective(
    variantId: string,
    channelId: string,
    from: Date,
    to: Date,
  ): Promise<string | null> {
    // An effective amount holds from its row until the next row of any kind: the per-kind
    // `valid_to` of a compare-at row says nothing about how long that effective price lasted.
    const result = await db.execute<{ lowest: string | null }>(sql`
      select min(effective_amount) as lowest
        from (
          select effective_amount, valid_from,
                 lead(valid_from) over (order by valid_from, id) as until
            from variant_price_history
           where variant_id = ${variantId} and channel_id = ${channelId} and valid_from < ${to}
        ) timeline
       where effective_amount is not null and (until is null or until > ${from})`);
    return result.rows[0]?.lowest ?? null;
  }

  async function record(
    context: EventContext,
    row: VariantListingRow | undefined,
    before: VariantListingRow | undefined,
    keys: { environmentId: string; variantId: string; channelId: string; currency: string },
    options: { source: PriceSource; promotionId: string | null; now: Date },
  ): Promise<boolean> {
    const effectiveAfter = row ? (row.discounted_price_amount ?? row.price_amount) : null;
    const kinds: [PriceKind, string | null, string | null][] = [
      ['price', row?.price_amount ?? null, before?.price_amount ?? null],
      [
        'discounted_price',
        row?.discounted_price_amount ?? null,
        before?.discounted_price_amount ?? null,
      ],
      ['compare_at', row?.compare_at_amount ?? null, before?.compare_at_amount ?? null],
    ];
    let wrote = false;
    for (const [kind, amount, previous] of kinds) {
      if (same(amount, previous)) continue;
      // The previous row of the same kind ends when the new one starts (BR-F07-34).
      await db.execute(sql`
        update variant_price_history set valid_to = ${options.now}
         where variant_id = ${keys.variantId} and channel_id = ${keys.channelId}
           and price_kind = ${kind} and valid_to is null`);
      await db.insert(schema.variantPriceHistory).values({
        environment_id: keys.environmentId,
        variant_id: keys.variantId,
        channel_id: keys.channelId,
        currency: keys.currency,
        price_kind: kind,
        amount,
        previous_amount: previous,
        effective_amount: effectiveAfter,
        valid_from: options.now,
        // A promotion price that changes without a promotion is the clamp of BR-F07-36.
        source:
          kind === 'discounted_price' && options.source !== 'promotion' ? 'system' : options.source,
        promotion_id: kind === 'discounted_price' ? options.promotionId : null,
        actor_type: context.principal.actor
          .type as (typeof schema.variantPriceHistory.$inferInsert)['actor_type'],
        actor_id: context.principal.actor.id,
        correlation_id: context.requestId,
      });
      wrote = true;
    }
    return wrote;
  }

  /**
   * Settles one (variant, channel) after its listing was written (`row`) or removed (`undefined`):
   * history rows, the reduction period, and the events. `before` is the row as it was.
   */
  async function settle(
    context: EventContext,
    input: {
      product: Pick<schema.ProductRow, 'id' | 'environment_id'>;
      variant: Pick<schema.ProductVariantRow, 'id' | 'sku'>;
      channelId: string;
      currency: string;
      before: VariantListingRow | undefined;
      row: VariantListingRow | undefined;
      source?: PriceSource;
      promotionId?: string | null;
    },
  ): Promise<Settled> {
    const now = deps.now();
    const source = input.source ?? sourceOfContext(context);
    const { before } = input;
    let { row } = input;
    const keys = {
      environmentId: input.product.environment_id,
      variantId: input.variant.id,
      channelId: input.channelId,
      currency: input.currency,
    };

    const effectiveBefore = before ? (before.discounted_price_amount ?? before.price_amount) : null;
    await record(context, row, before, keys, {
      source,
      promotionId: input.promotionId ?? null,
      now,
    });

    // §8.6: start, keep or end the reduction period. The history rows are written first, so the
    // instant of the change itself is outside the look-back (`valid_from < now`).
    if (row) {
      const reduced = isReduced(row);
      if (reduced && row.reduction_started_at === null) {
        const lowest = await lowestEffective(
          input.variant.id,
          input.channelId,
          new Date(now.getTime() - OMNIBUS_LOOKBACK_DAYS * DAY_MS),
          now,
        );
        const [updated] = await db
          .update(schema.variantChannelListing)
          .set({ reduction_started_at: now, prior_price_amount: lowest })
          .where(eq(schema.variantChannelListing.id, row.id))
          .returning();
        row = updated ?? row;
      } else if (!reduced && row.reduction_started_at !== null) {
        const [updated] = await db
          .update(schema.variantChannelListing)
          .set({ reduction_started_at: null, prior_price_amount: null })
          .where(eq(schema.variantChannelListing.id, row.id))
          .returning();
        row = updated ?? row;
      }
    }

    const effectiveAfter = row ? (row.discounted_price_amount ?? row.price_amount) : null;
    const baseChanged = !same(before?.price_amount, row?.price_amount);
    const effectiveChanged = !same(effectiveBefore, effectiveAfter);
    const priceChanged = baseChanged || effectiveChanged;

    if (priceChanged) {
      const decimals = await helpers.decimalsOf(input.currency);
      const settings = await deps.settings.read(input.product.environment_id);
      const prior =
        row && row.reduction_started_at !== null && settings.omnibusMode === 'eu'
          ? (row.prior_price_override_amount ?? row.prior_price_amount)
          : null;
      const percent =
        effectiveBefore !== null && effectiveAfter !== null && Number(effectiveBefore) !== 0
          ? (
              ((Number(effectiveAfter) - Number(effectiveBefore)) / Number(effectiveBefore)) *
              100
            ).toFixed(2)
          : null;
      await emit(context, 'variant.price_changed', input.variant.id, {
        variant_id: encodePublicId('var', input.variant.id),
        product_id: encodePublicId('prd', input.product.id),
        sku: input.variant.sku,
        channel_id: encodePublicId('chn', input.channelId),
        currency: input.currency,
        old_price: money(before?.price_amount ?? null, decimals),
        new_price: money(row?.price_amount ?? null, decimals),
        old_effective_price: money(effectiveBefore, decimals),
        new_effective_price: money(effectiveAfter, decimals),
        compare_at: money(row?.compare_at_amount ?? null, decimals),
        prior_price: money(prior, decimals),
        change_percent: percent,
        cause: source,
        promotion_id:
          input.promotionId === undefined || input.promotionId === null
            ? null
            : encodePublicId('prm', input.promotionId),
        purchasable:
          row !== undefined && row.price_amount !== null && row.is_available_for_purchase,
      });
    }
    if (baseChanged && row) {
      // F13 recomputes the promotion price of this listing (§8.7); BR-F07-36 clamps until then.
      await emit(context, 'catalog.pricing_dirty', input.variant.id, {
        variant_id: encodePublicId('var', input.variant.id),
        channel_id: encodePublicId('chn', input.channelId),
      });
    }

    const prior = row?.prior_price_override_amount ?? row?.prior_price_amount ?? null;
    return {
      row,
      priceChanged,
      compareAtAbovePrior:
        row !== undefined &&
        row.reduction_started_at !== null &&
        prior !== null &&
        row.compare_at_amount !== null &&
        Number(row.compare_at_amount) > Number(prior),
    };
  }

  /**
   * §8.7, the internal operation F13 calls: writes the promotion price of up to 1 000 listings.
   * A price that is not below the base price is stored as no promotion price.
   */
  async function setDiscountedPrices(
    context: EventContext,
    rows: readonly DiscountedPriceRow[],
  ): Promise<DiscountedPriceResult[]> {
    if (rows.length > MAX_DISCOUNTED_ROWS) {
      throw new RangeError(
        `set_discounted_prices takes at most ${String(MAX_DISCOUNTED_ROWS)} rows`,
      );
    }
    const results: DiscountedPriceResult[] = [];
    const touched = new Map<string, { productId: string; channelId: string }>();
    for (const item of rows) {
      const [existing] = await db
        .select()
        .from(schema.variantChannelListing)
        .where(
          and(
            eq(schema.variantChannelListing.variant_id, item.variant_id),
            eq(schema.variantChannelListing.channel_id, item.channel_id),
          ),
        )
        .for('update')
        .limit(1);
      const [variant] = existing
        ? await db
            .select()
            .from(schema.productVariant)
            .where(eq(schema.productVariant.id, item.variant_id))
            .limit(1)
        : [];
      if (!existing || !variant) {
        results.push({ ...pick(item), outcome: 'not_found', clamped: false });
        continue;
      }
      let next = item.discounted_price;
      const clamped =
        next !== null &&
        (existing.price_amount === null || Number(next) >= Number(existing.price_amount));
      if (clamped) next = null;
      if (same(next, existing.discounted_price_amount)) {
        results.push({ ...pick(item), outcome: 'unchanged', clamped });
        continue;
      }
      const now = deps.now();
      const [written] = await db
        .update(schema.variantChannelListing)
        .set({
          discounted_price_amount: next,
          discount_promotion_id: next === null ? null : item.promotion_id,
          discounted_price_updated_at: now,
        })
        .where(eq(schema.variantChannelListing.id, existing.id))
        .returning();
      const [product] = await db
        .select({ id: schema.product.id, environment_id: schema.product.environment_id })
        .from(schema.product)
        .where(eq(schema.product.id, variant.product_id))
        .limit(1);
      if (!written || !product) continue;
      await settle(context, {
        product,
        variant,
        channelId: item.channel_id,
        currency: existing.currency,
        before: existing,
        row: written,
        source: 'promotion',
        promotionId: item.promotion_id,
      });
      touched.set(`${product.id}:${item.channel_id}`, {
        productId: product.id,
        channelId: item.channel_id,
      });
      results.push({ ...pick(item), outcome: 'changed', clamped });
    }
    for (const { productId, channelId } of touched.values()) {
      await helpers.recomputePriceCache(productId, channelId);
    }
    return results;
  }

  return { settle, setDiscountedPrices, lowestEffective };
}
export type PriceLedger = ReturnType<typeof priceLedger>;

const pick = (item: DiscountedPriceRow) => ({
  variant_id: item.variant_id,
  channel_id: item.channel_id,
});
