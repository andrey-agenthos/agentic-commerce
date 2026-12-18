import {
  ApiError,
  decodePublicId,
  type DiscountResult,
  type discountEvaluate,
} from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { loadDiscountConfig, type Simulation } from './engine/config.js';
import { evaluateItemsAndOrder, evaluateShipping } from './engine/engine.js';
import { presentResult } from './engine/present.js';
import type { EngineContext, EngineLine, EngineResult } from './engine/types.js';
import type { DiscountDependencies } from './ports.js';

// `discount.evaluate` (§8.1, §9.x): public ids in, the pure engine, public ids and money strings
// out. Writes nothing.

/** A public id decoded, or the value as given for modules whose ids are not checked yet. */
const raw = (prefix: string, value: string): string => decodePublicId(prefix, value) ?? value;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type EvaluateInput = Parameters<OperationHandler<typeof discountEvaluate>>[0];

/** The engine context of a `discount.evaluate` input (public ids decoded, customer facts resolved). */
export async function engineContextOf(
  deps: DiscountDependencies,
  environment: { id: string },
  input: EvaluateInput,
): Promise<EngineContext> {
  const channelId = decodePublicId('chn', input.channel);
  const [channel] = await db
    .select()
    .from(schema.channel)
    .where(
      and(
        eq(schema.channel.environment_id, environment.id),
        channelId === undefined
          ? eq(schema.channel.slug, input.channel)
          : eq(schema.channel.id, channelId),
      ),
    )
    .limit(1);
  if (!channel) throw new ApiError({ code: 'NOT_FOUND', field: 'channel' });
  const [currency] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, channel.currency_code))
    .limit(1);
  const decimals = currency?.decimals ?? 2;

  const variantIds = input.lines.map((line, index) => {
    const id = decodePublicId('var', line.variant_id);
    if (!id) throw new ApiError({ code: 'INVALID', field: `lines[${String(index)}].variant_id` });
    return id;
  });
  const facts = await deps.facts.forVariants(variantIds);
  const lines: EngineLine[] = input.lines.map((line, index) => {
    const variantId = variantIds[index] as string;
    const found = facts.get(variantId);
    if (!found) {
      throw new ApiError({ code: 'NOT_FOUND', field: `lines[${String(index)}].variant_id` });
    }
    const base = line.base_unit_price ?? found.channels[channel.id]?.price ?? null;
    if (base === null) {
      throw new ApiError({ code: 'REQUIRED', field: `lines[${String(index)}].base_unit_price` });
    }
    return {
      line_id: line.line_id,
      variant_id: variantId,
      product_id: found.product_id,
      quantity: line.quantity,
      base_unit_price: base,
      price_source: line.price_source,
      price_list: line.price_list
        ? { ...line.price_list, price_list_id: raw('prl', line.price_list.price_list_id) }
        : null,
      compare_at_unit_price: line.compare_at_unit_price ?? null,
      is_gift: line.is_gift,
      bundle_parent_line_id: line.bundle_parent_line_id ?? null,
      sort_index: index,
    };
  });
  const customer = input.customer;
  const customerId = customer?.id ? raw('cus', customer.id) : null;
  const known = customerId !== null && UUID.test(customerId);
  const groupIds =
    customer?.group_ids?.map((id) => raw('cgr', id)) ??
    (known ? await deps.customers.groupsOf(customerId) : []);
  const segmentIds =
    customer?.segment_ids?.map((id) => raw('seg', id)) ??
    (known ? await deps.customers.segmentsOf(customerId) : []);
  const tierId =
    customer?.loyalty_tier_id !== undefined
      ? customer.loyalty_tier_id && raw('ltr', customer.loyalty_tier_id)
      : known
        ? await deps.customers.loyaltyTierOf(customerId)
        : null;
  const priorOrders =
    customer?.prior_orders_count !== undefined
      ? customer.prior_orders_count
      : customer && (known || customer.email)
        ? await deps.customers.priorOrders(known ? customerId : null, customer.email ?? null)
        : null;
  const checkoutId = input.checkout_id ? raw('chk', input.checkout_id) : null;
  const ctx: EngineContext = {
    now: input.now ? new Date(input.now) : deps.now(),
    checkout_id: checkoutId !== null && UUID.test(checkoutId) ? checkoutId : null,
    surface: input.surface,
    locale: input.locale ?? null,
    channel: {
      id: channel.id,
      currency: channel.currency_code,
      decimals,
      timezone: channel.timezone ?? 'UTC',
    },
    customer: customer
      ? {
          id: known ? customerId : null,
          email: customer.email ?? null,
          is_authenticated: customer.is_authenticated,
          group_ids: [...new Set(groupIds)].sort(),
          segment_ids: [...new Set(segmentIds)].sort(),
          loyalty_tier_id: tierId || null,
          prior_orders_count: priorOrders,
        }
      : null,
    lines,
    shipping: input.shipping
      ? {
          country: input.shipping.country ?? null,
          country_area: input.shipping.country_area ?? null,
          method_id: input.shipping.method_id ? raw('shm', input.shipping.method_id) : null,
        }
      : null,
    voucher_codes: input.voucher_codes,
    loyalty_discounts: input.loyalty_discounts,
    manual_discounts: (input.manual_discounts ?? []).map((entry) => ({
      scope: entry.scope,
      line_id: entry.line_id ?? null,
      value_type: entry.value_type,
      value: entry.value,
      reason: entry.reason,
    })),
    declined_gift_rule_ids: input.declined_gift_rule_ids.map((id) => raw('prr', id)),
    selected_gift_variants: Object.fromEntries(
      Object.entries(input.selected_gift_variants).map(([rule, variant]) => [
        raw('prr', rule),
        raw('var', variant),
      ]),
    ),
    checkout_metadata: input.checkout_metadata,
    options: { trace: input.trace, hints: input.hints },
  };
  return ctx;
}

export type Evaluation = { result: EngineResult; presented: DiscountResult; ctx: EngineContext };

/**
 * One engine run on `discount.evaluate` input: the result and its API shape (with the §8.13 hints
 * when `input.hints`). The simulator (F13.11) passes `simulation` to change the configuration.
 */
export function evaluator(deps: DiscountDependencies) {
  return async (
    input: EvaluateInput,
    context: Parameters<OperationHandler<typeof discountEvaluate>>[1],
    simulation?: Simulation,
  ): Promise<Evaluation> => {
    const environment = environmentOf(context);
    const ctx = await engineContextOf(deps, environment, input);
    const config = await loadDiscountConfig(
      environment.id,
      ctx,
      { facts: deps.facts, gifts: deps.gifts },
      simulation,
    );
    const r1 = evaluateItemsAndOrder(ctx, config);
    const result =
      input.shipping?.price === undefined
        ? r1
        : evaluateShipping(ctx, config, r1, input.shipping.price);
    const presented = presentResult(
      result,
      input.hints
        ? {
            locale: ctx.locale,
            maxGapPercent: config.settings.near_miss_max_gap_percent,
            maxHints: config.settings.near_miss_max_hints,
          }
        : undefined,
    );
    return { result, presented, ctx };
  };
}

export function evaluateHandlers(deps: DiscountDependencies) {
  const run = evaluator(deps);
  const evaluate: OperationHandler<typeof discountEvaluate> = async (input, context) =>
    (await run(input, context)).presented;
  return { evaluate };
}
