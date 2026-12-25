import type { PredicateNode } from '../predicate.js';
import type { VariantFacts } from '../facts.js';

// F13 §8.1: the inputs of the discount engine. The engine is pure: the loader (loader.ts) reads the
// rule cache, catalogue facts, vouchers and gift availability; `engine.ts` computes from them alone.
// Ids inside the engine are raw uuids; the operation presents public ids.

export type RewardValueType = 'percentage' | 'fixed' | 'fixed_price';
export type DiscountClass = 'catalogue' | 'line' | 'order' | 'shipping' | 'voucher';

export type Tier = {
  threshold: string;
  value_type?: RewardValueType | undefined;
  value: string;
  gift_variant_ids?: string[] | undefined;
  label?: string | undefined;
};

export type RuleChannelConfig = {
  currency: string;
  reward_value: string | null;
  max_discount_amount: string | null;
  tiers: Tier[] | null;
  bundle_price_amount: string | null;
};

export type GroupConfig = {
  id: string;
  label: string;
  role: 'qualifier' | 'reward' | 'both';
  selector: PredicateNode;
  quantity: number;
  reward_value_override: string | null;
  sort_order: number;
};

export type RuleConfig = {
  id: string;
  sort_order: number;
  catalogue_predicate: PredicateNode | null;
  order_predicate: PredicateNode | null;
  reward_type: 'item_discount' | 'subtotal_discount' | 'shipping_discount' | 'gift';
  reward_value_type: RewardValueType | null;
  /** Default percentage of every channel (4-decimal text), or null. */
  reward_value: string | null;
  tier_basis: 'quantity' | 'subtotal' | null;
  gift_variant_ids: string[];
  gift_quantity: number;
  gift_selection: 'first_available' | 'customer_choice';
  shipping_method_ids: string[];
  shipping_country_codes: string[];
  /** Channel id → channel values; a rule applies in a channel iff present (BR-F13-02). */
  channels: Record<string, RuleChannelConfig>;
  groups: GroupConfig[];
  // Line offers (§8.5, F13.6). Optional so hand-built configurations keep their defaults:
  // `all_units`, `per_item`, `repeat`, `most_expensive_first` qualifiers, `cheapest_first` rewards.
  tier_mode?: 'all_units' | 'incremental' | null;
  bundle_reward_mode?: 'per_item' | 'fixed_off_instance' | 'fixed_instance_price' | null;
  repeat?: boolean;
  unit_selection?: 'most_expensive_first' | 'cheapest_first';
  reward_unit_selection?: 'cheapest_first' | 'most_expensive_first';
};

export type PromotionType =
  'catalogue' | 'order' | 'shipping' | 'buy_x_get_y' | 'tiered' | 'bundle';

export type PromotionConfig = {
  id: string;
  name: string;
  /** Locale → translated name (published translations). */
  names: Record<string, string>;
  type: PromotionType;
  storefront_label: string | null;
  show_on_storefront: boolean;
  status: 'draft' | 'scheduled' | 'active' | 'paused' | 'ended' | 'archived';
  starts_at: Date | null;
  ends_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: number;
  priority: number;
  is_code_gated: boolean;
  is_exclusive: boolean;
  combines_with_catalogue: boolean;
  combines_with_line: boolean;
  combines_with_order: boolean;
  combines_with_voucher: boolean;
  combines_with_shipping: boolean;
  eligible_customer_group_ids: string[];
  excluded_customer_group_ids: string[];
  eligible_segment_ids: string[];
  eligible_loyalty_tier_ids: string[];
  first_order_only: boolean;
  requires_login: boolean;
  max_redemptions: number | null;
  max_redemptions_per_customer: number | null;
  /** Line offers (§8.5.2): the most instances one cart gets; null or absent = no limit. */
  max_applications_per_order?: number | null;
  /** Channel id → budget (4-decimal text). */
  budget_amounts: Record<string, string>;
  budget_overflow: 'cap' | 'skip';
  /** Channel id → discount granted so far. */
  discount_totals: Record<string, string>;
  exclude_discounted_items: boolean;
  exclude_price_list_items: boolean;
  exclude_predicate: PredicateNode | null;
  rules: RuleConfig[];
  /** §8.13: the promotion may show near-miss hints. */
  near_miss_enabled: boolean;
  /** The hint template (`{{missing_amount}}`, `{{missing_quantity}}`, `{{reward}}`) and its translations. */
  near_miss_template: string | null;
  near_miss_templates: Record<string, string>;
  /** F13.11 simulator: the real status of a draft or scheduled promotion evaluated as if live. */
  simulated_status?: 'draft' | 'scheduled' | null;
};

export type VoucherConfig = {
  id: string;
  code_id: string;
  code: string;
  name: string;
  type: 'entire_order' | 'specific_items' | 'shipping' | 'free_gift' | 'promotion';
  version: number;
  updated_at: Date;
  priority: number;
  reward_value_type: RewardValueType | null;
  /** Channel value, else the voucher's default percentage. */
  reward_value: string | null;
  max_discount_amount: string | null;
  min_spent_amount: string | null;
  min_quantity: number | null;
  item_application: 'each_unit' | 'eligible_subtotal' | 'cheapest_unit';
  max_discounted_units: number | null;
  /** Catalogue predicate of the eligible items (applicability rows folded in); null = all. */
  applicability: PredicateNode | null;
  combines_with_catalogue: boolean;
  combines_with_line: boolean;
  combines_with_order_promotions: boolean;
  combines_with_other_vouchers: boolean;
  combines_with_shipping: boolean;
  exclude_discounted_items: boolean;
  exclude_price_list_items: boolean;
  shipping_country_codes: string[];
  shipping_method_ids: string[];
  gift_variant_ids: string[];
  gift_quantity: number;
  promotion_id: string | null;
  budget_amounts: Record<string, string>;
  budget_overflow: 'cap' | 'skip';
  discount_totals: Record<string, string>;
};

/** A code as attached, with the voucher it resolved to or the reason it was refused (static). */
export type VoucherLookup = {
  code: string;
  voucher: VoucherConfig | null;
  error: string | null;
};

/** What the engine needs to know about a candidate gift variant (F13.7, F10 availability). */
export type GiftCandidate = {
  variant_id: string;
  product_id: string;
  /** Listing price in the channel; null when not listed. */
  price: string | null;
  /** Published and purchasable in the channel. */
  purchasable: boolean;
  /** Units available to sell; null = not tracked (unlimited). */
  available: number | null;
};

/**
 * Live usage of a promotion, voucher or code (BR-F13-18): redeemed rows plus reservations whose
 * `reserved_until` has not passed, without the reservations of the checkout being evaluated.
 */
export type Usage = {
  /** Every channel. */
  count: number;
  /** Of the customer's identity (§8.10); null when the context has no identity. */
  customer_count: number | null;
  /** Channel id → amount held by live reservations (4-decimal text), for budget capping (§8.6.6). */
  reserved: Record<string, string>;
};

export type DiscountConfig = {
  environment_id: string;
  channel_id: string;
  currency: string;
  decimals: number;
  /** `config_version` (§8.1.4). */
  version: string;
  settings: {
    gift_cards_discountable: boolean;
    exclusive_scenario_limit: number;
    /** §8.13: a threshold hint shows while missing / threshold ≤ this percentage. */
    near_miss_max_gap_percent: number;
    near_miss_max_hints: number;
  };
  /**
   * Usage of promotions with limits or budgets (`p:<id>`) and of attached vouchers (`v:<id>`) and
   * codes (`c:<id>`). Missing entries count as unused.
   */
  usage: Record<string, Usage>;
  /** Live and upcoming promotions with a rule in the channel. */
  promotions: PromotionConfig[];
  /** Attached codes in attach order. */
  vouchers: VoucherLookup[];
  /** Variant id → gift facts. */
  gifts: Record<string, GiftCandidate>;
  /** Variant id → catalogue facts of the cart's variants. */
  facts: Record<string, VariantFacts>;
};

/**
 * F12 §8.6.3–8.6.4: what pipeline step 1 says about a line priced from a price list. The engine
 * applies the list's `promotion_policy` in step 2, its `allow_order_discounts` in steps 3–4 and
 * records the reduction as a `source = price_list` discount when `report_as_discount`.
 */
export type PriceListProvenance = {
  price_list_id: string;
  /** `storefront_label ?? name`: the name of the reported discount. */
  name: string;
  promotion_policy: 'exclusive' | 'stack' | 'best_of';
  allow_order_discounts: boolean;
  report_as_discount: boolean;
  /** The list unit price (below `base_unit_price` when the reduction is reported). */
  list_unit_price: string;
  /** The F07 channel listing price, which `best_of` promotes for the comparison. */
  listing_unit_price: string;
};

export type EngineLine = {
  line_id: string;
  variant_id: string;
  product_id: string;
  quantity: number;
  base_unit_price: string;
  price_source: string;
  /** Set when `price_source = price_list` (F12.9); without it a list price behaves as `stack`. */
  price_list?: PriceListProvenance | null | undefined;
  compare_at_unit_price: string | null;
  is_gift: boolean;
  bundle_parent_line_id: string | null;
  sort_index: number;
};

export type EngineCustomer = {
  id: string | null;
  email: string | null;
  is_authenticated: boolean;
  group_ids: string[];
  segment_ids: string[];
  loyalty_tier_id: string | null;
  prior_orders_count: number | null;
};

export type EngineContext = {
  now: Date;
  /** The checkout being priced; its own reservations do not count against limits (§8.16). */
  checkout_id: string | null;
  surface: string;
  locale: string | null;
  channel: { id: string; currency: string; decimals: number; timezone: string };
  customer: EngineCustomer | null;
  lines: EngineLine[];
  shipping: {
    country: string | null;
    country_area: string | null;
    method_id: string | null;
  } | null;
  voucher_codes: string[];
  loyalty_discounts: {
    loyalty_redemption_id: string;
    value_type: 'fixed' | 'percentage';
    value: string;
    name: string;
    combines_with_vouchers: boolean;
  }[];
  /** F18 staff discounts (§8.6.4). */
  manual_discounts?: {
    scope: 'line' | 'order';
    line_id: string | null;
    value_type: 'fixed' | 'percentage';
    value: string;
    reason: string;
  }[];
  declined_gift_rule_ids: string[];
  /** Rule id → chosen variant id. */
  selected_gift_variants: Record<string, string>;
  checkout_metadata: Record<string, unknown>;
  /** `hints`: collect the §8.13 near-miss gaps (F13.11). */
  options: { trace: boolean; hints?: boolean };
};

export type ReasonCode =
  | 'NOT_LIVE'
  | 'NOT_IN_CHANNEL'
  | 'CUSTOMER_NOT_ELIGIBLE'
  | 'CODE_REQUIRED'
  | 'PREDICATE_FALSE'
  | 'PREDICATE_PENDING'
  | 'NO_ELIGIBLE_ITEMS'
  | 'EXCLUDED_ITEM'
  | 'LOST_TO_BETTER_CATALOGUE'
  | 'LOST_TO_PRICE_LIST'
  | 'NOT_COMBINABLE'
  | 'BUDGET_EXHAUSTED'
  | 'BUDGET_INSUFFICIENT'
  | 'NO_PRICE_IMPROVEMENT'
  | 'ZERO_DISCOUNT'
  | 'GIFT_UNAVAILABLE'
  | 'GIFT_DECLINED'
  | 'CAPPED'
  | 'NOT_IMPLEMENTED_STAGE'
  | 'SHIPPING_METHOD_MISMATCH'
  | 'SHIPPING_COUNTRY_MISMATCH'
  | 'LOST_TO_BETTER_SHIPPING'
  | 'NO_SHIPPING'
  | 'REDEMPTION_LIMIT_REACHED'
  | 'CUSTOMER_LIMIT_REACHED'
  | 'REPLACED_BY_VOUCHER'
  | 'REPLACED_BY_EXCLUSIVE'
  | 'EXCLUSIVE_SCENARIO_LOST'
  | 'UNITS_ALREADY_CONSUMED'
  | 'EVALUATION_LIMIT';

export type TraceReason = {
  code: ReasonCode;
  detail?: string;
  with?: string;
  line_id?: string;
};

export type AppliedDiscount = {
  id: string;
  scope: 'line' | 'order' | 'shipping';
  line_id: string | null;
  source: 'promotion' | 'voucher' | 'bundle_offer' | 'loyalty' | 'manual' | 'price_list';
  /** Raw id of the promotion or voucher; the loyalty redemption id as given. */
  source_id: string | null;
  promotion_rule_id: string | null;
  voucher_code: string | null;
  voucher_code_id: string | null;
  name: string;
  reason: string;
  value_type: RewardValueType;
  value: string;
  amount: bigint;
  currency: string;
  allocations: { line_id: string; amount: bigint }[];
  discount_class: Exclude<DiscountClass, 'voucher'>;
  promotion_type: PromotionType | null;
  quantity_affected: number | null;
  application_count: number | null;
  is_gift_reward: boolean;
  unit_amounts: { line_id: string; units: number; unit_discount: bigint }[];
};

export type LineResult = {
  line_id: string;
  /** `price_list`, or `listing` when `best_of` let a promotion of the listing price win. */
  price_source: string;
  base_unit_price: bigint;
  catalogue_unit_price: bigint;
  catalogue_discount_id: string | null;
  line_offer_amount: bigint;
  order_discount_amount: bigint;
  subtotal_before_order: bigint;
  total: bigint;
  units_consumed_by: { discount_id: string; units: number; role: string }[];
};

export type CodeState = {
  code: string;
  /** The code row the code resolved to; null when it did not resolve. Internal (F13.10 redemptions). */
  voucher_code_id: string | null;
  status: 'applied' | 'inactive' | 'invalid';
  error_code: string | null;
  params: Record<string, string>;
};

export type TraceCandidate = {
  source: {
    type: 'promotion' | 'voucher' | 'loyalty';
    id: string;
    name: string;
    type_of: string;
    /** `discount.simulate` with `include_drafts`: the real status of a promotion evaluated as live. */
    simulated_status?: 'draft' | 'scheduled';
  };
  status: 'applied' | 'not_applied';
  amount: bigint | null;
  reasons: TraceReason[];
};

export type GiftLine = {
  discount_id: string;
  source: 'promotion' | 'voucher';
  source_id: string;
  promotion_rule_id: string | null;
  variant_id: string;
  quantity: number;
  /** The gifts the shopper may choose among now (`customer_choice`); absent otherwise. */
  choices?: string[];
};

/** §8.7 rule 4: one scenario compared when exclusive promotions are candidates. */
export type Scenario = {
  /** The exclusive promotion of `S_E`; null for `S0` (every exclusive promotion removed). */
  promotion_id: string | null;
  benefit: bigint;
  chosen: boolean;
};

export type EngineResult = {
  config_version: string;
  input_hash: string;
  currency: string;
  decimals: number;
  lines: LineResult[];
  applied_discounts: AppliedDiscount[];
  gift_lines: GiftLine[];
  discounted_subtotal: bigint;
  shipping_discount: AppliedDiscount | null;
  voucher_code_states: CodeState[];
  reservations_required: { kind: 'promotion' | 'voucher_code'; id: string; amount: bigint }[];
  trace: TraceCandidate[] | null;
  /** The scenarios compared (§8.7 rule 4); null when no exclusive promotion was a candidate. */
  scenarios: Scenario[] | null;
  /** §8.13 near-miss gaps when `options.hints`; `hints.ts` turns them into NearMissHints. */
  gaps: Gap[];
};

/**
 * One §8.13 near-miss gap found by the engine. Amounts are 4-decimal units for
 * `subtotal_threshold`, plain unit counts for `quantity_threshold` and `bundle_incomplete`.
 */
export type Gap = {
  kind: 'subtotal_threshold' | 'quantity_threshold' | 'bundle_incomplete';
  source: {
    type: 'promotion' | 'voucher';
    /** Raw promotion or voucher id. */
    id: string;
    rule_id: string | null;
    voucher_code: string | null;
  };
  /** The promotion or voucher name at the evaluation locale. */
  name: string;
  /** The template at the evaluation locale, else null (the default message of the kind). */
  template: string | null;
  threshold: bigint;
  current: bigint;
  missing: bigint;
  reward: { value_type: RewardValueType; value: string; estimated: bigint | null } | null;
  /** `bundle_incomplete`: the groups the next instance still needs (raw group ids). */
  missing_groups?: { group_id: string; label: string; quantity: number }[];
};
