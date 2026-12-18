import type {
  DiscountConfig,
  EngineContext,
  EngineLine,
  PromotionConfig,
  RuleConfig,
  VoucherConfig,
} from '../../src/discounts/engine/types.js';
import type { VariantFacts } from '../../src/discounts/facts.js';

// Builders of engine inputs for the pure engine tests (F13.5). Type-only imports, so Node can load
// this file without a TypeScript toolchain (the cross-process determinism check runs it).

export const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
export const NOW = new Date('2026-11-28T09:12:00.000Z');
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function facts(variant: string, product: string, categories: string[] = []): VariantFacts {
  return {
    variant_id: variant,
    product_id: product,
    sku: null,
    product_type_id: id(900),
    product_kind: 'standard',
    brand_id: null,
    tag_ids: [],
    category_ids: categories,
    category_tree_ids: categories,
    primary_category_id: categories[0] ?? null,
    primary_tree_ids: categories,
    collection_ids: [],
    attributes: [],
    channels: { [CHANNEL]: { currency: 'PLN', price: null, compare_at: null, is_published: true } },
  };
}

export function rule(extra: Partial<RuleConfig> & { value?: string | null }): RuleConfig {
  const { value = null, ...rest } = extra;
  return {
    id: id(500),
    sort_order: 0,
    catalogue_predicate: null,
    order_predicate: null,
    reward_type: 'item_discount',
    reward_value_type: 'percentage',
    reward_value: null,
    tier_basis: null,
    gift_variant_ids: [],
    gift_quantity: 1,
    gift_selection: 'first_available',
    shipping_method_ids: [],
    shipping_country_codes: [],
    channels: {
      [CHANNEL]: {
        currency: 'PLN',
        reward_value: value,
        max_discount_amount: null,
        tiers: null,
        bundle_price_amount: null,
      },
    },
    groups: [],
    ...rest,
  };
}

export function promotion(extra: Partial<PromotionConfig>): PromotionConfig {
  return {
    id: id(100),
    name: 'Promotion',
    names: {},
    type: 'catalogue',
    storefront_label: null,
    show_on_storefront: true,
    status: 'active',
    starts_at: null,
    ends_at: null,
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
    version: 1,
    priority: 0,
    is_code_gated: false,
    is_exclusive: false,
    combines_with_catalogue: true,
    combines_with_line: true,
    combines_with_order: true,
    combines_with_voucher: true,
    combines_with_shipping: true,
    eligible_customer_group_ids: [],
    excluded_customer_group_ids: [],
    eligible_segment_ids: [],
    eligible_loyalty_tier_ids: [],
    first_order_only: false,
    requires_login: false,
    max_redemptions: null,
    max_redemptions_per_customer: null,
    budget_amounts: {},
    budget_overflow: 'cap',
    discount_totals: {},
    exclude_discounted_items: false,
    exclude_price_list_items: true,
    exclude_predicate: null,
    rules: [],
    near_miss_enabled: true,
    near_miss_template: null,
    near_miss_templates: {},
    ...extra,
  };
}

export function voucher(extra: Partial<VoucherConfig>): VoucherConfig {
  return {
    id: id(700),
    code_id: id(701),
    code: 'WELCOME5',
    name: 'Welcome',
    type: 'entire_order',
    version: 1,
    updated_at: new Date('2026-01-01T00:00:00Z'),
    priority: 0,
    reward_value_type: 'percentage',
    reward_value: '5',
    max_discount_amount: null,
    min_spent_amount: null,
    min_quantity: null,
    item_application: 'each_unit',
    max_discounted_units: null,
    applicability: null,
    combines_with_catalogue: true,
    combines_with_line: true,
    combines_with_order_promotions: true,
    combines_with_other_vouchers: false,
    combines_with_shipping: true,
    exclude_discounted_items: false,
    exclude_price_list_items: true,
    shipping_country_codes: [],
    shipping_method_ids: [],
    gift_variant_ids: [],
    gift_quantity: 1,
    promotion_id: null,
    budget_amounts: {},
    budget_overflow: 'cap',
    discount_totals: {},
    ...extra,
  };
}

export function line(n: number, price: string, quantity = 1): EngineLine {
  return {
    line_id: `chl_${String(n)}`,
    variant_id: id(n),
    product_id: id(n + 1000),
    quantity,
    base_unit_price: price,
    price_source: 'listing',
    compare_at_unit_price: null,
    is_gift: false,
    bundle_parent_line_id: null,
    sort_index: n,
  };
}

export function context(lines: EngineLine[], extra: Partial<EngineContext> = {}): EngineContext {
  return {
    now: NOW,
    checkout_id: null,
    surface: 'storefront',
    locale: null,
    channel: { id: CHANNEL, currency: 'PLN', decimals: 2, timezone: 'Europe/Warsaw' },
    customer: null,
    lines,
    shipping: null,
    voucher_codes: [],
    loyalty_discounts: [],
    manual_discounts: [],
    declined_gift_rule_ids: [],
    selected_gift_variants: {},
    checkout_metadata: {},
    options: { trace: true },
    ...extra,
  };
}

export function config(
  ctx: EngineContext,
  promotions: PromotionConfig[],
  vouchers: VoucherConfig[] = [],
  categories: Record<string, string[]> = {},
): DiscountConfig {
  return {
    environment_id: id(1),
    channel_id: CHANNEL,
    currency: 'PLN',
    decimals: 2,
    version: 'dcv_test',
    settings: {
      gift_cards_discountable: false,
      exclusive_scenario_limit: 5,
      near_miss_max_gap_percent: 50,
      near_miss_max_hints: 3,
    },
    usage: {},
    promotions,
    vouchers: vouchers.map((v) => ({ code: v.code, voucher: v, error: null })),
    gifts: {},
    facts: Object.fromEntries(
      ctx.lines.map((entry) => [
        entry.variant_id,
        facts(entry.variant_id, entry.product_id, categories[entry.line_id] ?? []),
      ]),
    ),
  };
}

export function scenario() {
  const ctx = context([line(1, '1299.00'), line(2, '149.00', 2), line(3, '79.99', 3)], {
    voucher_codes: ['WELCOME5'],
  });
  const catalogue = promotion({
    id: id(106),
    rules: [rule({ id: id(506), value: '20' })],
  });
  const order = promotion({
    id: id(107),
    type: 'order',
    priority: 5,
    rules: [rule({ id: id(507), reward_type: 'subtotal_discount', value: '7.5' })],
  });
  return { ctx, config: config(ctx, [order, catalogue], [voucher({})]) };
}
