import type { schema } from '@commerce/db';

// F13 §5.3 write validation, BR-F13-05/-06/-07 activation checks and the lifecycle table of §7.1.
// Pure functions: the handlers feed them rows and inputs.

export type PromotionType = schema.PromotionType;
export type DiscountStatus = schema.DiscountStatus;

export type Issue = { field: string; reason: string };

/** What a rule input looks like once ids are decoded; shared by writes and activation checks. */
export type RuleShape = {
  reward_type: schema.RewardType;
  reward_value_type: schema.RewardValueType | null;
  reward_value: number | null;
  tier_basis: 'quantity' | 'subtotal' | null;
  bundle_reward_mode: 'per_item' | 'fixed_off_instance' | 'fixed_instance_price' | null;
  has_catalogue_predicate: boolean;
  has_order_predicate: boolean;
  gift_variant_count: number;
  groups: { role: 'qualifier' | 'reward' | 'both'; reward_value_override: number | null }[];
  channels: {
    channel_id: string;
    reward_value: string | null;
    tiers: { threshold: string; value_type?: string | undefined; value: string }[] | null;
    bundle_price_amount: string | null;
  }[];
};

/** BR-F13-05: the allowed `type` × `reward_type` pairs. */
export function rewardTypesOf(
  type: PromotionType,
  tierBasis: RuleShape['tier_basis'],
): readonly string[] {
  switch (type) {
    case 'catalogue':
    case 'buy_x_get_y':
    case 'bundle':
      return ['item_discount'];
    case 'order':
      return ['subtotal_discount', 'gift'];
    case 'shipping':
      return ['shipping_discount'];
    case 'tiered':
      return tierBasis === 'subtotal'
        ? ['subtotal_discount', 'gift', 'shipping_discount']
        : ['item_discount'];
  }
}

export function maxRulesOf(type: PromotionType): number {
  return type === 'catalogue' ? 50 : 1;
}

/** §5.3 "Validation (on write)": structural problems of one rule of a promotion of `type`. */
export function validateRuleShape(type: PromotionType, rule: RuleShape, path: string): Issue[] {
  const issues: Issue[] = [];
  const add = (field: string, reason: string) => issues.push({ field: `${path}.${field}`, reason });

  if (type === 'tiered' && rule.tier_basis === null) add('tier_basis', 'required');
  if (type !== 'tiered' && rule.tier_basis !== null) add('tier_basis', 'only_for_tiered');
  const allowed = rewardTypesOf(type, rule.tier_basis);
  if (!allowed.includes(rule.reward_type)) add('reward_type', 'not_allowed_for_type');

  if ((rule.reward_type === 'gift') !== (rule.reward_value_type === null)) {
    add('reward_value_type', rule.reward_type === 'gift' ? 'must_be_empty_for_gift' : 'required');
  }
  if (rule.reward_value_type === 'percentage') {
    if (rule.reward_value !== null && (rule.reward_value <= 0 || rule.reward_value > 100)) {
      add('reward_value', 'percentage_out_of_range');
    }
  } else if (rule.reward_value !== null) add('reward_value', 'only_for_percentage');

  if (type === 'catalogue') {
    if (!rule.has_catalogue_predicate) add('catalogue_predicate', 'required');
    if (rule.has_order_predicate) add('order_predicate', 'not_allowed_for_catalogue');
  }
  if (type === 'bundle' || type === 'buy_x_get_y') {
    if (rule.bundle_reward_mode === null && rule.reward_value_type === null) {
      add('bundle_reward_mode', 'required');
    }
  } else if (rule.bundle_reward_mode !== null) add('bundle_reward_mode', 'only_for_line_offers');

  const roles = rule.groups.map((group) => group.role);
  if (type === 'buy_x_get_y') {
    if (!roles.includes('qualifier')) add('groups', 'qualifier_group_required');
    if (!roles.includes('reward')) add('groups', 'reward_group_required');
  } else if (type === 'bundle') {
    if (rule.groups.length < 1) add('groups', 'group_required');
  } else if (type === 'tiered' && rule.tier_basis === 'quantity') {
    if (rule.groups.length > 1) add('groups', 'single_group_only');
    else if (rule.groups.length === 1 && roles[0] !== 'both') add('groups', 'role_must_be_both');
    else if (rule.groups.length === 0 && !rule.has_catalogue_predicate) {
      add('groups', 'group_or_predicate_required');
    }
  } else if (rule.groups.length > 0) add('groups', 'not_allowed_for_type');
  for (const [index, group] of rule.groups.entries()) {
    if (group.reward_value_override === null) continue;
    if (rule.bundle_reward_mode !== 'per_item') {
      add(`groups[${String(index)}].reward_value_override`, 'only_for_per_item_mode');
    } else if (rule.reward_value_type !== 'percentage') {
      // §5.5: a group percentage replaces the rule's percentage (§8.5.4 `per_item`).
      add(`groups[${String(index)}].reward_value_override`, 'only_for_percentage');
    }
  }
  if (rule.reward_type === 'gift' && rule.gift_variant_count < 1)
    add('gift_variant_ids', 'required');
  const seen = new Set<string>();
  for (const [index, channel] of rule.channels.entries()) {
    if (seen.has(channel.channel_id)) add(`channels[${String(index)}].channel_id`, 'duplicate');
    seen.add(channel.channel_id);
  }
  return issues;
}

const money = (value: string | null) => (value === null ? null : Number(value));

/** BR-F13-03/-06/-07: what activation needs of one rule beyond the write checks. */
export function validateRuleForActivation(
  type: PromotionType,
  rule: RuleShape,
  path: string,
): Issue[] {
  const issues: Issue[] = [];
  const add = (field: string, reason: string) => issues.push({ field: `${path}.${field}`, reason });
  if (rule.channels.length === 0) {
    add('channels', 'at_least_one_channel');
    return issues;
  }
  for (const [index, channel] of rule.channels.entries()) {
    const at = `channels[${String(index)}]`;
    const value = money(channel.reward_value);
    if (type === 'tiered') {
      const tiers = channel.tiers;
      if (tiers === null || tiers.length === 0) {
        add(`${at}.tiers`, 'required');
        continue;
      }
      let last = -1;
      for (const [tierIndex, tier] of tiers.entries()) {
        const threshold = Number(tier.threshold);
        if (!Number.isFinite(threshold) || threshold <= last) {
          add(`${at}.tiers[${String(tierIndex)}].threshold`, 'not_increasing');
        }
        if (rule.tier_basis === 'quantity' && !Number.isInteger(threshold)) {
          add(`${at}.tiers[${String(tierIndex)}].threshold`, 'integer_expected');
        }
        last = threshold;
        const valueType = tier.value_type ?? rule.reward_value_type;
        if (valueType === 'percentage' && (Number(tier.value) <= 0 || Number(tier.value) > 100)) {
          add(`${at}.tiers[${String(tierIndex)}].value`, 'percentage_out_of_range');
        }
      }
      continue;
    }
    if (rule.reward_type === 'gift') continue;
    if (
      rule.bundle_reward_mode === 'fixed_off_instance' ||
      rule.bundle_reward_mode === 'fixed_instance_price'
    ) {
      if (channel.bundle_price_amount === null || Number(channel.bundle_price_amount) <= 0) {
        add(`${at}.bundle_price_amount`, 'required');
      }
      continue;
    }
    if (rule.reward_value_type === 'percentage') {
      const effective = value ?? rule.reward_value;
      const overridden = rule.groups.some((group) => group.reward_value_override !== null);
      if (effective === null && !overridden) add(`${at}.reward_value`, 'required');
      else if (effective !== null && (effective <= 0 || effective > 100)) {
        add(`${at}.reward_value`, 'percentage_out_of_range');
      }
    } else if (rule.reward_value_type === 'fixed') {
      if (value === null || value < 0.01) add(`${at}.reward_value`, 'required');
    } else if (rule.reward_value_type === 'fixed_price') {
      if (value === null || value < 0) add(`${at}.reward_value`, 'required');
    }
  }
  return issues;
}

/** The lifecycle of §7.1: which operation moves a promotion where. */
export type LifecycleOp =
  'activate' | 'unschedule' | 'pause' | 'resume' | 'end' | 'archive' | 'unarchive';

const TRANSITIONS: Record<LifecycleOp, readonly DiscountStatus[]> = {
  activate: ['draft'],
  unschedule: ['scheduled'],
  pause: ['active'],
  resume: ['paused', 'ended'],
  end: ['active', 'paused'],
  archive: ['draft', 'paused', 'ended'],
  unarchive: ['archived'],
};

export const canTransition = (op: LifecycleOp, from: DiscountStatus): boolean =>
  TRANSITIONS[op].includes(from);

/** BR-F13-01: live iff active and inside its window. */
export function liveStatus(
  row: { status: DiscountStatus; starts_at: Date | null; ends_at: Date | null },
  at: Date,
): 'live' | 'not_started' | 'expired' | 'inactive' {
  if (row.status === 'scheduled') return 'not_started';
  if (row.status !== 'active') return 'inactive';
  if (row.starts_at && row.starts_at.getTime() > at.getTime()) return 'not_started';
  if (row.ends_at && row.ends_at.getTime() <= at.getTime()) return 'expired';
  return 'live';
}
