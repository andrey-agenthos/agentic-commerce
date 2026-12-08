// F12 §9.7 (slice F12.9): `storefront_price.for_variants` and `storefront_price.tiers`, the
// shopper's price on the Storefront API: step 1 (price lists for the signed-in customer, or lists
// open to everyone), step 2 (catalogue promotions as the list's `promotion_policy` allows, through
// the F13 engine), Omnibus prior prices (F07 for channel prices, per audience for consumer-facing
// lists) and display amounts in the channel's tax basis (§8.10, estimates).
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type StorefrontPriceAmount,
  type storefrontPriceForVariants,
  type storefrontPriceTiers,
} from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { estimateDisplayPrices, type DisplayPrice } from '../taxes/calculation.js';
import { divRoundHalfUp } from '../taxes/engine/money.js';
import { discountProvenance, formatDecimal, parseDecimal } from './engine.js';
import type { PriceListDependencies } from './ports.js';
import type { PriceChannel, PriceResolver } from './resolver.js';

/** The amounts one response needs, priced for display in one batch. */
class DisplayBatch {
  readonly #items: { amount: bigint; tax_class_id: string | null; gift_card: boolean }[] = [];
  #out: DisplayPrice[] = [];

  add(amount: bigint, taxClass: string | null, giftCard: boolean): number {
    this.#items.push({ amount, tax_class_id: taxClass, gift_card: giftCard });
    return this.#items.length - 1;
  }

  async run(channelId: string, country: string | undefined): Promise<void> {
    this.#out = await estimateDisplayPrices(channelId, country, this.#items);
  }

  at(index: number, currency: string): StorefrontPriceAmount {
    const price = this.#out[index] as DisplayPrice;
    return { gross: price.gross, net: price.net, display: price.display, currency };
  }

  rate(index: number): { tax_rate: string; is_estimate: boolean } {
    const price = this.#out[index] as DisplayPrice;
    return { tax_rate: price.tax_rate, is_estimate: price.is_estimate };
  }
}

export function storefrontPriceHandlers(deps: PriceListDependencies, resolver: PriceResolver) {
  async function setup(
    context: OperationContext,
    channelRef: string | undefined,
  ): Promise<{
    environmentId: string;
    channel: PriceChannel;
    locale: string;
    customerId: string | null;
  }> {
    const environment = environmentOf(context);
    const sf = await resolveStorefrontChannel(context, { channel: channelRef });
    // Prices depend on the shopper: never shared-cached.
    context.cache?.private();
    const channel = await resolver.channel(encodePublicId('chn', sf.id), 'channel');
    return {
      environmentId: environment.id,
      channel,
      locale: sf.locale,
      customerId: context.customer?.customerId ?? null,
    };
  }

  const forVariants: OperationHandler<typeof storefrontPriceForVariants> = async (
    input,
    context,
  ) => {
    const { environmentId, channel, locale, customerId } = await setup(context, input.channel);
    const now = deps.now();
    const asked = [
      ...new Set(input.variant_ids.flatMap((ref) => decodePublicId('var', ref) ?? [])),
    ];
    const facts = await deps.catalog.storefrontFacts(channel.id, asked, now);
    const ids = asked.filter((id) => facts.has(id));
    if (ids.length === 0) return { items: [] };
    const quantity = input.quantity ?? 1;
    const resolutions = await resolver.resolve({
      environmentId,
      channel,
      variantIds: ids,
      customerId,
      quantity,
      cartLines: [],
      at: now,
    });
    const groups = customerId === null ? [] : await deps.customers.groupsOf(customerId);
    const promoted = await deps.promotions.apply({
      environmentId,
      channel: { id: channel.id, currency: channel.currency, decimals: channel.decimals },
      shopper: { customer_id: customerId, group_ids: groups },
      lines: resolutions.flatMap((resolution) =>
        resolution.available && resolution.base_unit_price !== null
          ? [
              {
                variant_id: resolution.variant_id,
                quantity,
                base_unit_price: resolution.base_unit_price,
                price_source:
                  resolution.source === 'price_list'
                    ? ('price_list' as const)
                    : ('listing' as const),
                price_list: discountProvenance(resolution),
              },
            ]
          : [],
      ),
      locale,
      now,
    });
    // Labels and the Omnibus audience of the lists that won (never their names).
    const lists = new Map(
      (await resolver.candidateLists(environmentId, channel)).map(({ list }) => [list.id, list]),
    );
    const audiencePriors = new Map<string, Map<string, string>>();
    for (const listId of new Set(resolutions.flatMap((r) => r.price_list_id ?? []))) {
      if (!lists.get(listId)?.is_consumer_facing) continue;
      audiencePriors.set(
        listId,
        await deps.audienceHistory.priorPrices(
          listId,
          channel.id,
          resolutions.filter((r) => r.price_list_id === listId).map((r) => r.variant_id),
        ),
      );
    }
    const classes = await deps.taxClasses.forVariants(ids);
    const variants = await deps.catalog.variants(ids);
    const batch = new DisplayBatch();
    const rows = resolutions.flatMap((resolution) => {
      const id = resolution.variant_id;
      const step2 = promoted.get(id);
      if (!resolution.available || !step2) return [];
      const taxClass = classes.get(id) ?? null;
      const giftCard = variants.get(id)?.is_gift_card ?? false;
      const add = (amount: bigint) => batch.add(amount, taxClass, giftCard);
      const unit = parseDecimal(step2.unit_price);
      const base = parseDecimal(step2.base_unit_price);
      const fromList = step2.price_source === 'price_list';
      const list =
        fromList && resolution.price_list_id ? lists.get(resolution.price_list_id) : null;
      // A list that lost `best_of` no longer decides the struck-through price.
      const lostBestOf = resolution.source === 'price_list' && !fromList;
      let compare =
        lostBestOf || resolution.compare_at === null ? null : parseDecimal(resolution.compare_at);
      if (unit < base && (compare === null || compare < base)) compare = base;
      const prior = fromList
        ? list?.is_consumer_facing
          ? (audiencePriors.get(list.id)?.get(id) ?? null)
          : null
        : (facts.get(id)?.prior_price ?? null);
      const next = fromList ? resolution.next_tier : null;
      return [
        {
          id,
          price: add(unit),
          base: add(base),
          compare: compare !== null && compare > unit ? add(compare) : null,
          prior: prior === null ? null : add(parseDecimal(prior)),
          next: next
            ? { min_quantity: next.min_quantity, at: add(parseDecimal(next.unit_price)) }
            : null,
          source: fromList ? ('list' as const) : ('channel' as const),
          label: list?.storefront_label ?? null,
          promotion_name: step2.promotion_name,
          tiers_available:
            fromList && (resolution.next_tier !== null || (resolution.tier_min_quantity ?? 1) > 1),
        },
      ];
    });
    await batch.run(channel.id, input.country);
    const money = (index: number) => batch.at(index, channel.currency);
    return {
      items: rows.map((row) => ({
        variant_id: encodePublicId('var', row.id),
        price: money(row.price),
        base_price: money(row.base),
        compare_at: row.compare === null ? null : money(row.compare),
        prior_price: row.prior === null ? null : money(row.prior),
        source: row.source,
        label: row.label,
        promotion_name: row.promotion_name,
        tiers_available: row.tiers_available,
        next_tier: row.next
          ? { min_quantity: row.next.min_quantity, unit_price: money(row.next.at) }
          : null,
        ...batch.rate(row.price),
      })),
    };
  };

  const tiers: OperationHandler<typeof storefrontPriceTiers> = async (input, context) => {
    const { environmentId, channel, customerId } = await setup(context, input.channel);
    const now = deps.now();
    const id = decodePublicId('var', input.variant_id);
    const visible =
      id === undefined
        ? false
        : (await deps.catalog.storefrontFacts(channel.id, [id], now)).has(id);
    if (id === undefined || !visible)
      throw new ApiError({ code: 'NOT_FOUND', field: 'variant_id' });
    const table = await resolver.tiers({
      environmentId,
      channel,
      variantIds: [id],
      customerId,
      quantity: 1,
      cartLines: [],
      at: now,
    });
    if (table.base === null || table.tiers.length === 0) return { items: [] };
    const base = table.base;
    const taxClass = (await deps.taxClasses.forVariants([id])).get(id) ?? null;
    const batch = new DisplayBatch();
    const indexes = table.tiers.map((tier) => batch.add(tier.amount, taxClass, false));
    await batch.run(channel.id, input.country);
    return {
      items: table.tiers.map((tier, index) => ({
        min_quantity: tier.min_quantity,
        unit_price: batch.at(indexes[index] as number, channel.currency),
        // Percent with two decimals, half up: (base − unit) / base.
        savings_percent:
          base === 0n
            ? '0.00'
            : formatDecimal(divRoundHalfUp((base - tier.amount) * 10_000n, base) * 100n, 2),
      })),
    };
  };

  return { forVariants, tiers };
}
