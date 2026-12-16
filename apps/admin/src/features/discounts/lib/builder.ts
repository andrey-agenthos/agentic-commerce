// The promotion builder's form model (F13 §12.2): templates of the type picker (§3.2), the draft
// the form edits, its conversion to and from the API, and the readiness checks that mirror
// activation (BR-F13-05/-06/-07) so the summary panel can list problems before the server does.
import type { Promotion, PROMOTION_TEMPLATE_KEYS, PROMOTION_TYPES } from '@commerce/contracts';
import { ALL_PRODUCTS, asGroup, asPredicate, simplify, type Json } from './predicate';

export type PromotionType = (typeof PROMOTION_TYPES)[number];
export type TemplateKey = (typeof PROMOTION_TEMPLATE_KEYS)[number];
export type RewardType = 'item_discount' | 'subtotal_discount' | 'shipping_discount' | 'gift';
export type RewardValueType = 'percentage' | 'fixed' | 'fixed_price';
export type BundleMode = 'per_item' | 'fixed_off_instance' | 'fixed_instance_price';
export type GroupRole = 'qualifier' | 'reward' | 'both';
export type Picked = { id: string; label: string };

export type TierDraft = { threshold: string; value: string };
export type ChannelDraft = {
  reward_value: string;
  max_discount_amount: string;
  tiers: TierDraft[];
  bundle_price_amount: string;
};
export type GroupDraft = {
  id?: string | undefined;
  label: string;
  role: GroupRole;
  selector: Json;
  quantity: number;
  reward_value_override: string;
};
export type RuleDraft = {
  id?: string | undefined;
  name: string;
  catalogue_predicate: Json;
  order_predicate: Json;
  reward_type: RewardType;
  reward_value_type: RewardValueType;
  /** The shared percentage when `same_value`. */
  reward_value: string;
  same_value: boolean;
  tier_basis: 'quantity' | 'subtotal';
  tier_mode: 'all_units' | 'incremental';
  bundle_reward_mode: BundleMode;
  repeat: boolean;
  unit_selection: 'most_expensive_first' | 'cheapest_first';
  reward_unit_selection: 'cheapest_first' | 'most_expensive_first';
  gift_variants: Picked[];
  gift_quantity: number;
  gift_selection: 'first_available' | 'customer_choice';
  /** Comma separated ISO alpha-2 codes (shipping rewards). */
  shipping_country_codes: string;
  /** Values per channel id; only the promotion's selected channels are sent. */
  channels: Record<string, ChannelDraft>;
  groups: GroupDraft[];
};

export type PromotionDraft = {
  name: string;
  type: PromotionType;
  template_key: TemplateKey | null;
  description: Json;
  storefront_label: string;
  near_miss_template: string;
  external_reference: string;
  priority: number;
  starts_at: string;
  ends_at: string;
  channel_ids: string[];
  rules: RuleDraft[];
  eligibility: 'everyone' | 'specific';
  eligible_groups: Picked[];
  excluded_groups: Picked[];
  first_order_only: boolean;
  requires_login: boolean;
  is_code_gated: boolean;
  max_redemptions: string;
  max_redemptions_per_customer: string;
  max_applications_per_order: string;
  budget_amounts: Record<string, string>;
  budget_overflow: 'cap' | 'skip';
  is_exclusive: boolean;
  combines_with_catalogue: boolean;
  combines_with_line: boolean;
  combines_with_order: boolean;
  combines_with_voucher: boolean;
  combines_with_shipping: boolean;
  exclude_discounted_items: boolean;
  exclude_price_list_items: boolean;
  exclude_predicate: Json;
  show_on_storefront: boolean;
  near_miss_enabled: boolean;
};

export const emptyChannel = (): ChannelDraft => ({
  reward_value: '',
  max_discount_amount: '',
  tiers: [],
  bundle_price_amount: '',
});

export const newGroup = (role: GroupRole, label: string): GroupDraft => ({
  label,
  role,
  selector: ALL_PRODUCTS,
  quantity: 1,
  reward_value_override: '',
});

/** The reward kinds a rule of `type` may use (BR-F13-05). */
export function rewardTypesOf(type: PromotionType, tierBasis: 'quantity' | 'subtotal') {
  switch (type) {
    case 'catalogue':
    case 'buy_x_get_y':
    case 'bundle':
      return ['item_discount'] as const;
    case 'order':
      return ['subtotal_discount', 'gift'] as const;
    case 'shipping':
      return ['shipping_discount'] as const;
    case 'tiered':
      return tierBasis === 'subtotal'
        ? (['subtotal_discount', 'gift', 'shipping_discount'] as const)
        : (['item_discount'] as const);
  }
}

export function newRule(type: PromotionType, patch: Partial<RuleDraft> = {}): RuleDraft {
  const tierBasis = patch.tier_basis ?? 'subtotal';
  return {
    name: '',
    catalogue_predicate: type === 'catalogue' ? ALL_PRODUCTS : null,
    order_predicate: null,
    reward_type: rewardTypesOf(type, tierBasis)[0],
    reward_value_type: 'percentage',
    reward_value: type === 'shipping' ? '100' : '',
    same_value: true,
    tier_basis: tierBasis,
    tier_mode: 'all_units',
    bundle_reward_mode: 'per_item',
    repeat: false,
    unit_selection: 'most_expensive_first',
    reward_unit_selection: 'cheapest_first',
    gift_variants: [],
    gift_quantity: 1,
    gift_selection: 'first_available',
    shipping_country_codes: '',
    channels: {},
    groups:
      type === 'buy_x_get_y'
        ? [newGroup('qualifier', 'Buy'), newGroup('reward', 'Get')]
        : type === 'bundle'
          ? [newGroup('both', 'Item')]
          : [],
    ...patch,
  };
}

export type Template = {
  id: string;
  key: TemplateKey | null;
  type: PromotionType;
  category: 'products' | 'orders' | 'shipping' | 'gifts' | 'multi_buy';
  rule: Partial<RuleDraft>;
  draft?: Partial<PromotionDraft>;
};

/** The "New promotion" picker (F13 §3.2); `id` names the card, `key` is stored as `template_key`. */
export const TEMPLATES: readonly Template[] = [
  {
    id: 'percent_off_products',
    key: 'percent_off_products',
    type: 'catalogue',
    category: 'products',
    rule: {},
  },
  {
    id: 'fixed_off_products',
    key: 'fixed_off_products',
    type: 'catalogue',
    category: 'products',
    rule: { reward_value_type: 'fixed' },
  },
  {
    id: 'fixed_price_products',
    key: 'fixed_price_products',
    type: 'catalogue',
    category: 'products',
    rule: { reward_value_type: 'fixed_price' },
  },
  {
    id: 'vip_sale',
    key: 'percent_off_products',
    type: 'catalogue',
    category: 'products',
    rule: {},
    draft: { eligibility: 'specific', requires_login: true },
  },
  { id: 'order_percent', key: 'order_percent', type: 'order', category: 'orders', rule: {} },
  {
    id: 'order_fixed',
    key: 'order_fixed',
    type: 'order',
    category: 'orders',
    rule: { reward_value_type: 'fixed' },
  },
  {
    id: 'first_order',
    key: 'first_order',
    type: 'order',
    category: 'orders',
    rule: {},
    draft: { first_order_only: true },
  },
  {
    id: 'spend_tiers',
    key: 'spend_tiers',
    type: 'tiered',
    category: 'orders',
    rule: { tier_basis: 'subtotal', reward_type: 'subtotal_discount', reward_value_type: 'fixed' },
  },
  {
    id: 'free_shipping',
    key: 'free_shipping',
    type: 'shipping',
    category: 'shipping',
    rule: { reward_value: '100' },
  },
  {
    id: 'free_gift',
    key: 'free_gift',
    type: 'order',
    category: 'gifts',
    rule: { reward_type: 'gift' },
  },
  {
    id: 'bogo',
    key: 'buy_x_get_y',
    type: 'buy_x_get_y',
    category: 'multi_buy',
    rule: { reward_value: '100' },
  },
  {
    id: 'cheapest_free',
    key: 'buy_x_get_y',
    type: 'buy_x_get_y',
    category: 'multi_buy',
    rule: {
      reward_value: '100',
      repeat: true,
      groups: [{ ...newGroup('qualifier', 'Buy'), quantity: 2 }, newGroup('reward', 'Get')],
    },
  },
  { id: 'buy_x_get_y', key: 'buy_x_get_y', type: 'buy_x_get_y', category: 'multi_buy', rule: {} },
  {
    id: 'quantity_tiers',
    key: 'quantity_tiers',
    type: 'tiered',
    category: 'multi_buy',
    rule: {
      tier_basis: 'quantity',
      reward_type: 'item_discount',
      catalogue_predicate: ALL_PRODUCTS,
    },
  },
  { id: 'bundle_percent', key: 'bundle_percent', type: 'bundle', category: 'multi_buy', rule: {} },
  {
    id: 'bundle_fixed_price',
    key: 'bundle_fixed_price',
    type: 'bundle',
    category: 'multi_buy',
    rule: { bundle_reward_mode: 'fixed_instance_price' },
  },
];

export function emptyDraft(type: PromotionType, channelIds: string[]): PromotionDraft {
  return {
    name: '',
    type,
    template_key: null,
    description: null,
    storefront_label: '',
    near_miss_template: '',
    external_reference: '',
    priority: 0,
    starts_at: '',
    ends_at: '',
    channel_ids: channelIds,
    rules: [newRule(type)],
    eligibility: 'everyone',
    eligible_groups: [],
    excluded_groups: [],
    first_order_only: false,
    requires_login: false,
    is_code_gated: false,
    max_redemptions: '',
    max_redemptions_per_customer: '',
    max_applications_per_order: '',
    budget_amounts: {},
    budget_overflow: 'cap',
    is_exclusive: false,
    combines_with_catalogue: true,
    combines_with_line: true,
    combines_with_order: true,
    combines_with_voucher: true,
    combines_with_shipping: true,
    exclude_discounted_items: false,
    exclude_price_list_items: false,
    exclude_predicate: null,
    show_on_storefront: true,
    near_miss_enabled: true,
  };
}

export function draftFromTemplate(template: Template, channelIds: string[]): PromotionDraft {
  const draft = emptyDraft(template.type, channelIds);
  return {
    ...draft,
    ...template.draft,
    template_key: template.key,
    rules: [newRule(template.type, template.rule)],
  };
}

const text = (value: string | null | undefined) => value ?? '';
const num = (value: string) => (value.trim() === '' ? null : Number(value.trim()));
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const picked = (ids: readonly string[]): Picked[] => ids.map((id) => ({ id, label: id }));

type ApiRule = Promotion['rules'][number];

function ruleFromApi(rule: ApiRule): RuleDraft {
  const shared = rule.reward_value_type === 'percentage' && rule.reward_value !== null;
  return {
    id: rule.id,
    name: text(rule.name),
    catalogue_predicate: rule.catalogue_predicate,
    order_predicate: rule.order_predicate,
    reward_type: rule.reward_type,
    reward_value_type: rule.reward_value_type ?? 'percentage',
    reward_value: rule.reward_value === null ? '' : String(rule.reward_value),
    same_value: shared || rule.channels.every((channel) => channel.reward_value === null),
    tier_basis: rule.tier_basis ?? 'subtotal',
    tier_mode: rule.tier_mode ?? 'all_units',
    bundle_reward_mode: rule.bundle_reward_mode ?? 'per_item',
    repeat: rule.repeat,
    unit_selection: rule.unit_selection,
    reward_unit_selection: rule.reward_unit_selection,
    gift_variants: picked(rule.gift_variant_ids),
    gift_quantity: rule.gift_quantity,
    gift_selection: rule.gift_selection,
    shipping_country_codes: rule.shipping_country_codes.join(', '),
    channels: Object.fromEntries(
      rule.channels.map((channel) => [
        channel.channel_id,
        {
          reward_value: text(channel.reward_value),
          max_discount_amount: text(channel.max_discount_amount),
          tiers: (channel.tiers ?? []).map((tier) => ({
            threshold: tier.threshold,
            value: tier.value,
          })),
          bundle_price_amount: text(channel.bundle_price_amount),
        },
      ]),
    ),
    groups: rule.groups.map((group) => ({
      id: group.id,
      label: group.label,
      role: group.role,
      selector: group.selector,
      quantity: group.quantity,
      reward_value_override:
        group.reward_value_override === null ? '' : String(group.reward_value_override),
    })),
  };
}

export function draftFromPromotion(promotion: Promotion): PromotionDraft {
  const specific =
    promotion.eligible_customer_group_ids.length > 0 ||
    promotion.excluded_customer_group_ids.length > 0 ||
    promotion.first_order_only ||
    promotion.requires_login;
  return {
    name: promotion.name,
    type: promotion.type,
    template_key: (promotion.template_key as TemplateKey | null) ?? null,
    description: promotion.description,
    storefront_label: text(promotion.storefront_label),
    near_miss_template: text(promotion.near_miss_template),
    external_reference: text(promotion.external_reference),
    priority: promotion.priority,
    starts_at: text(promotion.starts_at),
    ends_at: text(promotion.ends_at),
    channel_ids: [...promotion.channel_ids],
    rules: promotion.rules.map(ruleFromApi),
    eligibility: specific ? 'specific' : 'everyone',
    eligible_groups: picked(promotion.eligible_customer_group_ids),
    excluded_groups: picked(promotion.excluded_customer_group_ids),
    first_order_only: promotion.first_order_only,
    requires_login: promotion.requires_login,
    is_code_gated: promotion.is_code_gated,
    max_redemptions: promotion.max_redemptions === null ? '' : String(promotion.max_redemptions),
    max_redemptions_per_customer:
      promotion.max_redemptions_per_customer === null
        ? ''
        : String(promotion.max_redemptions_per_customer),
    max_applications_per_order:
      promotion.max_applications_per_order === null
        ? ''
        : String(promotion.max_applications_per_order),
    budget_amounts: { ...promotion.budget_amounts },
    budget_overflow: promotion.budget_overflow,
    is_exclusive: promotion.is_exclusive,
    combines_with_catalogue: promotion.combines_with_catalogue,
    combines_with_line: promotion.combines_with_line,
    combines_with_order: promotion.combines_with_order,
    combines_with_voucher: promotion.combines_with_voucher,
    combines_with_shipping: promotion.combines_with_shipping,
    exclude_discounted_items: promotion.exclude_discounted_items,
    exclude_price_list_items: promotion.exclude_price_list_items,
    exclude_predicate: promotion.exclude_predicate,
    show_on_storefront: promotion.show_on_storefront,
    near_miss_enabled: promotion.near_miss_enabled,
  };
}

/** What a rule's reward is, after the type and the bundle mode decide it. */
export function effectiveValueType(type: PromotionType, rule: RuleDraft): RewardValueType | null {
  if (rule.reward_type === 'gift') return null;
  if (type === 'bundle') {
    if (rule.bundle_reward_mode === 'fixed_off_instance') return 'fixed';
    if (rule.bundle_reward_mode === 'fixed_instance_price') return 'fixed_price';
    return 'percentage';
  }
  return rule.reward_value_type;
}

export const usesGroups = (type: PromotionType) => type === 'buy_x_get_y' || type === 'bundle';
export const usesCataloguePredicate = (type: PromotionType, rule: RuleDraft) =>
  type === 'catalogue' ||
  type === 'order' ||
  type === 'shipping' ||
  (type === 'tiered' && rule.tier_basis === 'quantity') ||
  (type === 'tiered' && rule.tier_basis === 'subtotal');
export const usesOrderPredicate = (type: PromotionType, rule: RuleDraft) =>
  type === 'order' || type === 'shipping' || (type === 'tiered' && rule.tier_basis === 'subtotal');

function ruleToApi(type: PromotionType, rule: RuleDraft, channelIds: readonly string[]) {
  const valueType = effectiveValueType(type, rule);
  const percentage = valueType === 'percentage';
  const shared = percentage && rule.same_value;
  const bundleFixed = type === 'bundle' && rule.bundle_reward_mode !== 'per_item';
  return {
    ...(rule.id ? { id: rule.id } : {}),
    name: orNull(rule.name),
    catalogue_predicate: usesCataloguePredicate(type, rule)
      ? (asPredicate(simplify(rule.catalogue_predicate)) ??
        (type === 'catalogue' || (type === 'tiered' && rule.tier_basis === 'quantity')
          ? ALL_PRODUCTS
          : null))
      : null,
    order_predicate: usesOrderPredicate(type, rule)
      ? asPredicate(simplify(rule.order_predicate))
      : null,
    reward_type: rule.reward_type,
    reward_value_type: valueType,
    reward_value: shared ? num(rule.reward_value) : null,
    tier_basis: type === 'tiered' ? rule.tier_basis : null,
    tier_mode: type === 'tiered' && rule.tier_basis === 'quantity' ? rule.tier_mode : null,
    bundle_reward_mode: type === 'bundle' ? rule.bundle_reward_mode : null,
    repeat: rule.repeat,
    unit_selection: rule.unit_selection,
    reward_unit_selection: rule.reward_unit_selection,
    gift_variant_ids: rule.reward_type === 'gift' ? rule.gift_variants.map((v) => v.id) : [],
    gift_quantity: rule.gift_quantity,
    gift_selection: rule.gift_selection,
    shipping_country_codes:
      rule.reward_type === 'shipping_discount'
        ? rule.shipping_country_codes
            .split(',')
            .map((code) => code.trim().toUpperCase())
            .filter((code) => code.length === 2)
        : [],
    channels: channelIds.map((channelId) => {
      const values = rule.channels[channelId] ?? emptyChannel();
      return {
        channel_id: channelId,
        reward_value:
          shared || type === 'tiered' || bundleFixed || valueType === null
            ? null
            : orNull(values.reward_value),
        max_discount_amount: percentage ? orNull(values.max_discount_amount) : null,
        tiers:
          type === 'tiered'
            ? values.tiers
                .filter((tier) => tier.threshold.trim() !== '' && tier.value.trim() !== '')
                .map((tier) => ({ threshold: tier.threshold.trim(), value: tier.value.trim() }))
            : null,
        bundle_price_amount: bundleFixed ? orNull(values.bundle_price_amount) : null,
      };
    }),
    groups: usesGroups(type)
      ? rule.groups.map((group, index) => ({
          ...(group.id ? { id: group.id } : {}),
          label: group.label.trim() === '' ? String(index + 1) : group.label.trim(),
          role: group.role,
          selector: asPredicate(simplify(group.selector)) ?? ALL_PRODUCTS,
          quantity: group.quantity,
          reward_value_override:
            type === 'bundle' && rule.bundle_reward_mode === 'per_item'
              ? num(group.reward_value_override)
              : null,
          sort_order: index,
        }))
      : [],
  };
}

/** The body of `promotion.create` / `promotion.update` (rules replaced whole). */
export function draftToPayload(draft: PromotionDraft) {
  const specific = draft.eligibility === 'specific';
  const tiers = draft.rules.map((rule) => ruleToApi(draft.type, rule, draft.channel_ids));
  for (const rule of tiers) {
    for (const channel of rule.channels) {
      if (channel.tiers !== null && channel.tiers.length === 0) channel.tiers = null;
    }
  }
  return {
    name: draft.name.trim(),
    type: draft.type,
    template_key: draft.template_key,
    description: asPredicate(draft.description),
    storefront_label: orNull(draft.storefront_label),
    near_miss_template: orNull(draft.near_miss_template),
    external_reference: orNull(draft.external_reference),
    priority: draft.priority,
    starts_at: orNull(draft.starts_at),
    ends_at: orNull(draft.ends_at),
    is_code_gated: draft.is_code_gated,
    is_exclusive: draft.is_exclusive,
    combines_with_catalogue: draft.combines_with_catalogue,
    combines_with_line: draft.combines_with_line,
    combines_with_order: draft.combines_with_order,
    combines_with_voucher: draft.combines_with_voucher,
    combines_with_shipping: draft.combines_with_shipping,
    eligible_customer_group_ids: specific ? draft.eligible_groups.map((g) => g.id) : [],
    excluded_customer_group_ids: specific ? draft.excluded_groups.map((g) => g.id) : [],
    first_order_only: specific && draft.first_order_only,
    requires_login: specific && draft.requires_login,
    max_redemptions: num(draft.max_redemptions),
    max_redemptions_per_customer: num(draft.max_redemptions_per_customer),
    max_applications_per_order: num(draft.max_applications_per_order),
    budget_amounts: Object.fromEntries(
      draft.channel_ids
        .map((id) => [id, (draft.budget_amounts[id] ?? '').trim()] as const)
        .filter(([, amount]) => amount !== ''),
    ),
    budget_overflow: draft.budget_overflow,
    exclude_discounted_items: draft.exclude_discounted_items,
    exclude_price_list_items: draft.exclude_price_list_items,
    exclude_predicate: asPredicate(simplify(draft.exclude_predicate)),
    show_on_storefront: draft.show_on_storefront,
    near_miss_enabled: draft.near_miss_enabled,
    rules: tiers,
  };
}

export type ReadinessIssue = {
  code:
    | 'name'
    | 'channels'
    | 'value'
    | 'percentage_range'
    | 'tiers'
    | 'tiers_increasing'
    | 'bundle_price'
    | 'gift'
    | 'qualifier_group'
    | 'reward_group'
    | 'group'
    | 'schedule';
  rule?: number | undefined;
  channel?: string | undefined;
};

const positive = (value: string) => value.trim() !== '' && Number(value) > 0;

/** What activation would refuse (BR-F13-06/-07), computed live for the summary panel. */
export function readinessIssues(draft: PromotionDraft): ReadinessIssue[] {
  const issues: ReadinessIssue[] = [];
  if (draft.name.trim() === '') issues.push({ code: 'name' });
  if (draft.channel_ids.length === 0) issues.push({ code: 'channels' });
  if (draft.starts_at !== '' && draft.ends_at !== '' && draft.ends_at <= draft.starts_at) {
    issues.push({ code: 'schedule' });
  }
  draft.rules.forEach((rule, index) => {
    const valueType = effectiveValueType(draft.type, rule);
    const roles = rule.groups.map((group) => group.role);
    if (draft.type === 'buy_x_get_y') {
      if (!roles.includes('qualifier')) issues.push({ code: 'qualifier_group', rule: index });
      if (!roles.includes('reward')) issues.push({ code: 'reward_group', rule: index });
    }
    if (draft.type === 'bundle' && rule.groups.length === 0) {
      issues.push({ code: 'group', rule: index });
    }
    if (rule.reward_type === 'gift') {
      if (rule.gift_variants.length === 0) issues.push({ code: 'gift', rule: index });
      return;
    }
    const sharedPercent = valueType === 'percentage' && rule.same_value;
    if (sharedPercent && draft.type !== 'tiered') {
      const value = Number(rule.reward_value);
      if (rule.reward_value.trim() === '') issues.push({ code: 'value', rule: index });
      else if (!(value > 0 && value <= 100)) {
        issues.push({ code: 'percentage_range', rule: index });
      }
    }
    for (const channel of draft.channel_ids) {
      const values = rule.channels[channel] ?? emptyChannel();
      if (draft.type === 'tiered') {
        const tiers = values.tiers.filter((tier) => tier.threshold.trim() !== '');
        if (tiers.length === 0) issues.push({ code: 'tiers', rule: index, channel });
        else if (
          tiers.some(
            (tier, i) => i > 0 && Number(tier.threshold) <= Number(tiers[i - 1]?.threshold),
          )
        ) {
          issues.push({ code: 'tiers_increasing', rule: index, channel });
        }
        continue;
      }
      if (draft.type === 'bundle' && rule.bundle_reward_mode !== 'per_item') {
        if (!positive(values.bundle_price_amount)) {
          issues.push({ code: 'bundle_price', rule: index, channel });
        }
        continue;
      }
      if (sharedPercent) continue;
      if (valueType === 'percentage') {
        const value = Number(values.reward_value);
        if (values.reward_value.trim() === '') issues.push({ code: 'value', rule: index, channel });
        else if (!(value > 0 && value <= 100)) {
          issues.push({ code: 'percentage_range', rule: index, channel });
        }
      } else if (
        valueType === 'fixed' ? !positive(values.reward_value) : values.reward_value.trim() === ''
      ) {
        issues.push({ code: 'value', rule: index, channel });
      }
    }
  });
  return issues;
}

/** The root a predicate builder edits: always a group (or nothing). */
export const editable = (node: Json) => asGroup(node ?? null);
