import {
  ApiError,
  DISCOUNT_ERRORS,
  DISCOUNT_EXPLAIN_MESSAGES,
  decodePublicId,
  discountEvaluate,
  encodePublicId,
  fillHint,
  type DiscountSimulation,
  type discountExplainCheckout,
  type discountSimulate,
  type discountSimulateCheckout,
} from '@commerce/contracts';
import { formatMoney } from '@commerce/messages/runtime';
import type { z } from 'zod';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import { evaluator, type Evaluation } from './evaluate.handlers.js';
import { formatDecimal, parseDecimal, roundMinor, sum } from './money.js';
import type { DiscountDependencies } from './ports.js';

// F13.11 simulator (§9.x): `discount.simulate` on a hypothetical cart, `discount.simulate_checkout`
// on a real one and the support composite `discount.explain_checkout`. The engine run of
// `discount.evaluate` with the trace and the hints, plus before-tax totals. Nothing is written.

type EvaluateInput = z.input<(typeof discountEvaluate)['input']>;

/** Before-tax totals of an evaluation (`shipping` is the shipping price evaluated, if any). */
function totals({ result, ctx }: Evaluation, shipping: string | null) {
  const money = (value: bigint) =>
    formatDecimal(roundMinor(value, result.decimals), result.decimals);
  const subtotal = sum(
    ctx.lines.map((line) => parseDecimal(line.base_unit_price) * BigInt(line.quantity)),
  );
  const lineTotal = sum(result.lines.map((line) => line.total));
  const ship = shipping === null ? 0n : parseDecimal(shipping);
  const shipDiscount = result.shipping_discount?.amount ?? 0n;
  return {
    subtotal: money(subtotal),
    discounts: money(subtotal - lineTotal + shipDiscount),
    shipping: money(ship - shipDiscount),
    discounted_total: money(lineTotal + ship - shipDiscount),
  };
}

export function simulateHandlers(deps: DiscountDependencies) {
  const run = evaluator(deps);

  async function simulateInput(
    input: EvaluateInput,
    context: OperationContext,
    options: {
      at?: string | undefined;
      includeDrafts: boolean;
      promotionIds?: string[];
      ignoreLimits?: boolean;
    },
    shippingPrice: string | null,
  ): Promise<DiscountSimulation> {
    const evaluation = await run(
      parseInput(discountEvaluate.input, {
        ...input,
        trace: true,
        hints: true,
        ...(options.at ? { now: new Date(options.at).toISOString() } : {}),
      }),
      context,
      {
        includeDrafts: options.includeDrafts,
        ignoreLimits: options.ignoreLimits ?? false,
        ...(options.promotionIds ? { promotionIds: options.promotionIds } : {}),
      },
    );
    return { ...evaluation.presented, totals: totals(evaluation, shippingPrice) };
  }

  const simulate: OperationHandler<typeof discountSimulate> = async (input, context) => {
    const promotionIds = input.promotion_ids_only.map((id, index) => {
      const raw = decodePublicId('prm', id);
      if (!raw)
        throw new ApiError({ code: 'INVALID', field: `promotion_ids_only[${String(index)}]` });
      return raw;
    });
    const price = input.shipping?.price_override ?? null;
    return simulateInput(
      {
        channel: input.channel,
        surface: 'storefront',
        ...(input.locale ? { locale: input.locale } : {}),
        customer: {
          id: input.customer_id ?? null,
          email: input.customer_email ?? null,
          is_authenticated: Boolean(input.customer_id),
          // Hypothetical groups; without them the customer's own groups are resolved.
          ...(input.customer_group_ids.length > 0 ? { group_ids: input.customer_group_ids } : {}),
        },
        lines: input.lines.map((line, index) => ({
          line_id: `l${String(index + 1)}`,
          variant_id: line.variant_id,
          quantity: line.quantity,
          ...(line.base_unit_price_override
            ? { base_unit_price: line.base_unit_price_override }
            : {}),
        })),
        ...(input.shipping
          ? {
              shipping: {
                country: input.shipping.country ?? null,
                method_id: input.shipping.method_id ?? null,
                ...(price === null ? {} : { price }),
              },
            }
          : {}),
        voucher_codes: input.voucher_codes,
      },
      context,
      {
        at: input.at,
        includeDrafts: input.include_drafts,
        promotionIds,
        ignoreLimits: input.ignore_limits,
      },
      price,
    );
  };

  async function checkoutSimulation(
    checkoutId: string,
    context: OperationContext,
    options: { at?: string | undefined; includeDrafts: boolean },
  ): Promise<DiscountSimulation> {
    const raw = decodePublicId('chk', checkoutId);
    const snapshot = raw === undefined ? null : await deps.checkouts.snapshot(raw);
    if (!snapshot) throw new ApiError({ code: 'NOT_FOUND', field: 'checkout_id' });
    const shipping = snapshot.shipping;
    const price = shipping?.methodId && shipping.price !== null ? shipping.price : null;
    return simulateInput(
      {
        channel: encodePublicId('chn', snapshot.channelId),
        surface: 'storefront',
        ...(snapshot.locale ? { locale: snapshot.locale } : {}),
        customer: {
          id: snapshot.customer.id ? encodePublicId('cus', snapshot.customer.id) : null,
          email: snapshot.customer.email,
          is_authenticated: snapshot.customer.id !== null,
        },
        lines: snapshot.lines.map((line) => ({
          line_id: line.lineId,
          variant_id: encodePublicId('var', line.variantId),
          quantity: line.quantity,
          base_unit_price: line.baseUnitAmount,
          price_source: line.priceSource,
          compare_at_unit_price: line.compareAtUnitAmount,
          is_gift: line.isGift,
        })),
        ...(shipping
          ? {
              shipping: {
                country: shipping.country,
                country_area: shipping.countryArea,
                ...(shipping.methodId && price !== null
                  ? { method_id: encodePublicId('shm', shipping.methodId), price }
                  : {}),
              },
            }
          : {}),
        voucher_codes: snapshot.promoCodes,
        checkout_id: encodePublicId('chk', snapshot.id),
        declined_gift_rule_ids: snapshot.declinedGiftRuleIds.map((id) => encodePublicId('prr', id)),
        selected_gift_variants: Object.fromEntries(
          Object.entries(snapshot.selectedGiftVariants).map(([rule, variant]) => [
            encodePublicId('prr', rule),
            encodePublicId('var', variant),
          ]),
        ),
        checkout_metadata: snapshot.metadata,
      },
      context,
      options,
      price,
    );
  }

  const simulateCheckout: OperationHandler<typeof discountSimulateCheckout> = (input, context) =>
    checkoutSimulation(input.checkout_id, context, {
      at: input.at,
      includeDrafts: input.include_drafts,
    });

  const explainCheckout: OperationHandler<typeof discountExplainCheckout> = async (
    input,
    context,
  ) => {
    const simulation = await checkoutSimulation(input.checkout_id, context, {
      includeDrafts: false,
    });
    const shown = (amount: string) => formatMoney(amount, simulation.currency, { locale: 'en' });
    const explanation: string[] = [];
    for (const entry of simulation.trace ?? []) {
      explanation.push(
        entry.status === 'applied'
          ? fillHint(DISCOUNT_EXPLAIN_MESSAGES.applied.source, {
              name: entry.source.name,
              amount: shown(entry.amount ?? '0'),
            })
          : fillHint(DISCOUNT_EXPLAIN_MESSAGES.not_applied.source, {
              name: entry.source.name,
              reasons: [...new Set(entry.reasons.map((reason) => reason.code))].join(', '),
            }),
      );
    }
    for (const state of simulation.voucher_code_states) {
      if (state.status === 'applied' || state.error_code === null) continue;
      const known = (
        DISCOUNT_ERRORS as Record<string, { message: { source: string } } | undefined>
      )[state.error_code];
      const params = Object.entries(state.params)
        .map(([key, value]) => `${key} ${value}`)
        .join(', ');
      const message = known
        ? fillHint(known.message.source, state.params)
        : params.length > 0
          ? `${state.error_code} (${params})`
          : state.error_code;
      explanation.push(
        fillHint(DISCOUNT_EXPLAIN_MESSAGES.code.source, { code: state.code, message }),
      );
    }
    for (const hint of simulation.hints) explanation.push(hint.message);
    return { explanation, simulation };
  };

  return { simulate, simulateCheckout, explainCheckout };
}
