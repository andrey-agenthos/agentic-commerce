import {
  encodePublicId,
  type AppliedDiscount as AppliedDiscountOut,
  type DiscountResult,
} from '@commerce/contracts';
import { money } from '../money.js';
import { presentHints, type HintOptions } from './hints.js';
import type { AppliedDiscount, EngineResult } from './types.js';

// The engine result as operations return it: public ids and amounts in the currency's decimals.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A raw id as a public id; other values (an unknown code, an id given by the caller) as they are. */
const pub = (prefix: string, value: string): string =>
  UUID.test(value) ? encodePublicId(prefix, value) : value;

const sourcePrefix: Record<string, string> = {
  promotion: 'prm',
  bundle_offer: 'prm',
  voucher: 'vch',
  price_list: 'prl',
};

/** The engine result with public ids and amounts in the currency's decimals. */
export function presentResult(
  result: EngineResult,
  hints?: Omit<HintOptions, 'currency' | 'decimals'>,
): DiscountResult {
  const amount = (value: bigint) => money(value, result.decimals);
  const sourceId = (source: string, id: string | null) => {
    if (id === null) return null;
    const prefix = sourcePrefix[source];
    return prefix ? pub(prefix, id) : id;
  };
  const applied = (entry: AppliedDiscount): AppliedDiscountOut => ({
    id: entry.id,
    scope: entry.scope,
    line_id: entry.line_id,
    source: entry.source,
    source_id: sourceId(entry.source, entry.source_id),
    promotion_rule_id: entry.promotion_rule_id ? pub('prr', entry.promotion_rule_id) : null,
    voucher_code: entry.voucher_code,
    voucher_code_id: entry.voucher_code_id ? pub('vcc', entry.voucher_code_id) : null,
    name: entry.name,
    reason: entry.reason,
    value_type: entry.value_type,
    value: entry.value,
    amount: amount(entry.amount),
    currency: entry.currency,
    allocations: entry.allocations.map((allocation) => ({
      line_id: allocation.line_id,
      amount: amount(allocation.amount),
    })),
    discount_class: entry.discount_class,
    promotion_type: entry.promotion_type,
    quantity_affected: entry.quantity_affected,
    application_count: entry.application_count,
    is_gift_reward: entry.is_gift_reward,
    unit_amounts: entry.unit_amounts.map((unit) => ({
      line_id: unit.line_id,
      units: unit.units,
      unit_discount: amount(unit.unit_discount),
    })),
  });
  return {
    config_version: result.config_version,
    input_hash: result.input_hash,
    currency: result.currency,
    lines: result.lines.map((line) => ({
      line_id: line.line_id,
      price_source: line.price_source,
      base_unit_price: amount(line.base_unit_price),
      catalogue_unit_price: amount(line.catalogue_unit_price),
      catalogue_discount_id: line.catalogue_discount_id,
      line_offer_amount: amount(line.line_offer_amount),
      order_discount_amount: amount(line.order_discount_amount),
      subtotal_before_order: amount(line.subtotal_before_order),
      total: amount(line.total),
      units_consumed_by: line.units_consumed_by,
    })),
    applied_discounts: result.applied_discounts.map(applied),
    gift_lines: result.gift_lines.map((gift) => ({
      discount_id: gift.discount_id,
      source: gift.source,
      source_id: pub(gift.source === 'promotion' ? 'prm' : 'vch', gift.source_id),
      promotion_rule_id: gift.promotion_rule_id ? pub('prr', gift.promotion_rule_id) : null,
      variant_id: pub('var', gift.variant_id),
      quantity: gift.quantity,
    })),
    discounted_subtotal: amount(result.discounted_subtotal),
    shipping_discount: result.shipping_discount ? applied(result.shipping_discount) : null,
    // `voucher_code_id` is internal (redemptions); the API shows the code.
    voucher_code_states: result.voucher_code_states.map((state) => ({
      code: state.code,
      status: state.status,
      error_code: state.error_code,
      params: state.params,
    })),
    reservations_required: result.reservations_required.map((entry) => ({
      kind: entry.kind,
      id: pub(entry.kind === 'promotion' ? 'prm' : 'vcc', entry.id),
      amount: amount(entry.amount),
    })),
    scenarios:
      result.scenarios?.map((scenario) => ({
        promotion_id: scenario.promotion_id === null ? null : pub('prm', scenario.promotion_id),
        benefit: amount(scenario.benefit),
        chosen: scenario.chosen,
      })) ?? null,
    trace:
      result.trace?.map((entry) => ({
        source: {
          ...entry.source,
          id:
            entry.source.type === 'loyalty'
              ? entry.source.id
              : pub(entry.source.type === 'promotion' ? 'prm' : 'vch', entry.source.id),
        },
        status: entry.status,
        amount: entry.amount === null ? null : amount(entry.amount),
        reasons: entry.reasons,
      })) ?? null,
    hints: hints
      ? presentHints(result.gaps, {
          ...hints,
          currency: result.currency,
          decimals: result.decimals,
        })
      : [],
  };
}
