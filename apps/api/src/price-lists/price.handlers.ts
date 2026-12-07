// F12 §8.6, §9.4–9.5: `price.resolve` (pipeline step 1, internal service exposed read-only) and
// `price.explain`.
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type PriceResolution,
  type priceExplain,
  type priceResolve,
} from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { formatDecimal } from './engine.js';
import type { PriceListDependencies } from './ports.js';
import type { PriceResolver, ResolveRequest } from './resolver.js';
import { channelGate, listPublicId } from './support.js';

const decode = (prefix: string, ref: string, field: string): string => {
  const id = decodePublicId(prefix, ref);
  if (id === undefined)
    throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_id', prefix } });
  return id;
};

/** The API form of a resolution: public ids. */
export function publicResolution(resolution: PriceResolution): PriceResolution {
  return {
    ...resolution,
    variant_id: encodePublicId('var', resolution.variant_id),
    price_list_id:
      resolution.price_list_id === null ? null : listPublicId(resolution.price_list_id),
  };
}

export function priceHandlers(deps: PriceListDependencies, resolver: PriceResolver) {
  async function request(
    input: {
      channel_id: string;
      customer_id?: string | undefined;
      quantity?: number | undefined;
      cart_lines?: { variant_id: string; quantity: number }[] | undefined;
      at?: string | undefined;
    },
    variantIds: string[],
    context: OperationContext,
  ): Promise<ResolveRequest> {
    const environment = environmentOf(context);
    const channel = await resolver.channel(input.channel_id, 'channel_id');
    await channelGate(deps, context).assertChannel(channel.id, 'channel_id');
    return {
      environmentId: environment.id,
      channel,
      variantIds,
      customerId: input.customer_id ? decode('cus', input.customer_id, 'customer_id') : null,
      quantity: input.quantity ?? 1,
      cartLines: (input.cart_lines ?? []).map((line, index) => ({
        variant_id: decode('var', line.variant_id, `cart_lines.${String(index)}.variant_id`),
        quantity: line.quantity,
      })),
      at: input.at ? new Date(input.at) : deps.now(),
    };
  }

  const resolve: OperationHandler<typeof priceResolve> = async (input, context) => {
    const ids = input.variant_ids.map((ref, index) =>
      decode('var', ref, `variant_ids.${String(index)}`),
    );
    const resolutions = await resolver.resolve(await request(input, ids, context));
    return { items: resolutions.map(publicResolution) };
  };

  const explain: OperationHandler<typeof priceExplain> = async (input, context) => {
    const id = decode('var', input.variant_id, 'variant_id');
    const req = await request(input, [id], context);
    const { outcome, considered } = await resolver.explain(req);
    const decimals = req.channel.decimals;
    const result = outcome.resolution;
    const policy = result.source === 'price_list' ? result.promotion_policy : null;
    return {
      result: publicResolution(result),
      considered: considered.map((item) => ({
        price_list: {
          id: listPublicId(item.list.id),
          name: item.list.name,
          code: item.list.code,
          priority: item.list.priority,
          effective_state: item.state,
        },
        matched_by: item.matched_by,
        entry: item.candidate?.price.entry
          ? {
              id: item.candidate.price.entry.id,
              min_quantity: item.candidate.price.entry.min_quantity,
              price_amount: item.candidate.price.entry.price_amount,
              adjust_percent: item.candidate.price.entry.adjust_percent,
              level: item.candidate.price.level ?? 'variant',
            }
          : null,
        computed: item.candidate ? formatDecimal(item.candidate.price.amount, decimals) : null,
        capped: item.candidate?.capped ?? false,
        winner: outcome.winner?.list.id === item.list.id,
        excluded_reason: item.excluded_reason,
      })),
      // §8.6.3: what F13/F15 do with the winning list's flags in steps 2–4.
      promotion_interplay: {
        policy,
        catalogue_promotions:
          policy === null
            ? 'applied'
            : policy === 'exclusive'
              ? 'not_applied'
              : policy === 'stack'
                ? 'stacked'
                : 'best_of',
        order_discounts: result.allow_order_discounts,
      },
    };
  };

  return { resolve, explain };
}
