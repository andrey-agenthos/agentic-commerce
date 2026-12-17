import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_ESTIMATE_LINES,
  type deliveryListOptions,
  type deliveryQuote,
  type deliveryValidateSelection,
  type shippingEstimate,
  type shippingFreeShippingThreshold,
} from '@commerce/contracts';
import { notFound } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { refId } from '../inventory/stock-locks.js';
import { channelTag, resolveStorefrontChannel } from '../storefront/channel.js';
import { deliveryOptionsService, type DeliveryContext } from './delivery-options.js';
import { amount, currencyDecimals, findChannelRef } from './method-data.js';
import type { ShippingDependencies } from './ports.js';

// F17 §9.5 Admin `delivery.list_options`, `delivery.quote`, `delivery.validate_selection` and §9.7
// Storefront `shipping.estimate`, `shipping.free_shipping_threshold` (slice F17.3): public ids in,
// the in-process resolver (delivery-options.ts) does the work.

type ContextInput = Parameters<OperationHandler<typeof deliveryListOptions>>[0];

/** The §8.4 context from the Admin input (F15 builds it from the checkout instead). */
async function adminContext(
  input: ContextInput,
  eventContext: DeliveryContext['eventContext'],
): Promise<DeliveryContext> {
  const channel = await findChannelRef(input.channel_id, 'channel_id');
  const decimals = await currencyDecimals(channel.currency);
  const destination = input.destination
    ? {
        country: input.destination.country.toUpperCase(),
        country_area: input.destination.country_area ?? null,
        postal_code: input.destination.postal_code ?? null,
      }
    : null;
  return {
    channelId: channel.id,
    currency: channel.currency,
    decimals,
    destination,
    lines: input.lines.map((line, index) => {
      const id = decodePublicId('var', line.variant_id);
      if (id === undefined) throw notFound(`lines[${String(index)}].variant_id`);
      return { variantId: id, quantity: line.quantity };
    }),
    subtotal: amount(input.subtotal ?? '0', decimals, 'subtotal'),
    checkoutId: input.checkout_id ? refId('chk', input.checkout_id, 'checkout_id') : undefined,
    locale: input.locale ?? null,
    now: input.at ? new Date(input.at) : new Date(),
    eventContext,
  };
}

/** `var_…:2,var_…:1` → lines (at most 50). */
function parseLines(text: string): { variantId: string; quantity: number }[] {
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_ESTIMATE_LINES) {
    throw new ApiError({ code: 'INVALID', field: 'lines', details: { max: MAX_ESTIMATE_LINES } });
  }
  return parts.map((part, index) => {
    const [ref = '', count = '1'] = part.split(':');
    const id = decodePublicId('var', ref);
    const quantity = Number(count);
    if (id === undefined) throw notFound(`lines[${String(index)}].variant_id`);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) {
      throw new ApiError({ code: 'INVALID', field: `lines[${String(index)}].quantity` });
    }
    return { variantId: id, quantity };
  });
}

export function deliveryOptionHandlers(deps: ShippingDependencies) {
  const service = deliveryOptionsService(deps);
  return {
    listOptions: (async (input, context) =>
      service.list(await adminContext(input, context))) satisfies OperationHandler<
      typeof deliveryListOptions
    >,

    quote: (async (input, context) => ({
      option: await service.quote(input.option_id, await adminContext(input, context)),
    })) satisfies OperationHandler<typeof deliveryQuote>,

    validateSelection: (async (input, context) =>
      service.validateSelection(
        { optionId: input.option_id, pickupPointId: input.pickup_point_id, phone: input.phone },
        await adminContext(input, context),
      )) satisfies OperationHandler<typeof deliveryValidateSelection>,

    estimate: (async (input, context) => {
      const channel = await resolveStorefrontChannel(context, {
        channel: input.channel,
        locale: input.locale,
      });
      const lines = parseLines(input.lines);
      const listed = await service.list({
        channelId: channel.id,
        currency: channel.currency,
        decimals: channel.decimals,
        destination: {
          country: input.country,
          country_area: input.country_area ?? null,
          postal_code: input.postal_code ?? null,
        },
        lines,
        subtotal: amount(input.subtotal ?? '0', channel.decimals, 'subtotal'),
        locale: channel.locale,
        now: new Date(),
        collectionPoints: false,
        // The cached estimator leaves app methods and filters to the checkout (F17.6).
        appMethods: false,
        eventContext: context,
      });
      context.cache
        ?.tag(channelTag(channel.id), ...lines.map((line) => encodePublicId('var', line.variantId)))
        .maxAge(300);
      return {
        requires_shipping: listed.requires_shipping,
        currency: listed.currency,
        // Unavailable options and explanations are never shown to shoppers (§9.7).
        options: listed.options
          .filter((option) => option.is_available)
          .map((option) => ({ ...option, metadata: {} })),
        free_shipping: listed.free_shipping,
      };
    }) satisfies OperationHandler<typeof shippingEstimate>,

    freeShippingThreshold: (async (input, context) => {
      const channel = await resolveStorefrontChannel(context, {
        channel: input.channel,
        locale: input.locale,
      });
      const freeShipping = await service.freeShippingProgress({
        channelId: channel.id,
        currency: channel.currency,
        decimals: channel.decimals,
        destination: input.country ? { country: input.country } : null,
        lines: [],
        subtotal: amount(input.subtotal ?? '0', channel.decimals, 'subtotal'),
        locale: channel.locale,
        now: new Date(),
      });
      context.cache?.tag(channelTag(channel.id)).maxAge(300);
      return { free_shipping: freeShipping };
    }) satisfies OperationHandler<typeof shippingFreeShippingThreshold>,
  };
}
