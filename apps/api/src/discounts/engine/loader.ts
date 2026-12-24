import { and, db, eq, inArray, schema, type SQL } from '@commerce/db';
import type { PromotionConfig, RuleChannelConfig, RuleConfig, Tier } from './types.js';

// The rule cache of §8.1.4: promotions with their rules, channel values and bundle groups, read
// from the discount tables in one pass. The engine, materialization and the price cache read
// promotions only through here.

const text = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined ? null : String(value);

/** Statuses whose promotions can be live now or later (materialized, cached, evaluated). */
export const CANDIDATE_STATUSES = ['scheduled', 'active', 'paused'] as const;

/**
 * Promotions of the environment in scope, filtered by `where` (over `schema.promotion`).
 * With `channelId`, only rules with values in that channel are kept and promotions without such a
 * rule are dropped.
 */
export async function loadPromotions(
  where: SQL | undefined,
  options: { channelId?: string } = {},
): Promise<PromotionConfig[]> {
  const rows = await db.select().from(schema.promotion).where(where).orderBy(schema.promotion.id);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const rules = await db
    .select()
    .from(schema.promotionRule)
    .where(inArray(schema.promotionRule.promotion_id, ids))
    .orderBy(schema.promotionRule.sort_order, schema.promotionRule.id);
  const ruleIds = rules.map((rule) => rule.id);
  const channels =
    ruleIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotionRuleChannel)
          .where(
            options.channelId
              ? and(
                  inArray(schema.promotionRuleChannel.promotion_rule_id, ruleIds),
                  eq(schema.promotionRuleChannel.channel_id, options.channelId),
                )
              : inArray(schema.promotionRuleChannel.promotion_rule_id, ruleIds),
          )
          .orderBy(schema.promotionRuleChannel.channel_id);
  const groups =
    ruleIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotionBundleGroup)
          .where(inArray(schema.promotionBundleGroup.promotion_rule_id, ruleIds))
          .orderBy(schema.promotionBundleGroup.sort_order, schema.promotionBundleGroup.id);
  const names = await db
    .select({
      promotion_id: schema.promotionTranslation.promotion_id,
      locale: schema.promotionTranslation.locale,
      name: schema.promotionTranslation.name,
      near_miss_template: schema.promotionTranslation.near_miss_template,
    })
    .from(schema.promotionTranslation)
    .where(
      and(
        inArray(schema.promotionTranslation.promotion_id, ids),
        eq(schema.promotionTranslation.status, 'published'),
      ),
    )
    .orderBy(schema.promotionTranslation.locale);

  const out: PromotionConfig[] = [];
  for (const row of rows) {
    const ruleConfigs: RuleConfig[] = [];
    for (const rule of rules.filter((entry) => entry.promotion_id === row.id)) {
      const values: Record<string, RuleChannelConfig> = {};
      for (const channel of channels.filter((entry) => entry.promotion_rule_id === rule.id)) {
        values[channel.channel_id] = {
          currency: channel.currency,
          reward_value: text(channel.reward_value),
          max_discount_amount: text(channel.max_discount_amount),
          tiers: (channel.tiers as Tier[] | null) ?? null,
          bundle_price_amount: text(channel.bundle_price_amount),
        };
      }
      if (options.channelId && Object.keys(values).length === 0) continue;
      ruleConfigs.push({
        id: rule.id,
        sort_order: rule.sort_order,
        catalogue_predicate: rule.catalogue_predicate ?? null,
        order_predicate: rule.order_predicate ?? null,
        reward_type: rule.reward_type,
        reward_value_type: rule.reward_value_type ?? null,
        reward_value: text(rule.reward_value),
        tier_basis: rule.tier_basis ?? null,
        gift_variant_ids: rule.gift_variant_ids,
        gift_quantity: rule.gift_quantity,
        gift_selection: rule.gift_selection,
        shipping_method_ids: rule.shipping_method_ids,
        shipping_country_codes: rule.shipping_country_codes,
        channels: values,
        groups: groups
          .filter((group) => group.promotion_rule_id === rule.id)
          .map((group) => ({
            id: group.id,
            label: group.label,
            role: group.role,
            selector: group.selector,
            quantity: group.quantity,
            reward_value_override: text(group.reward_value_override),
            sort_order: group.sort_order,
          })),
        tier_mode: rule.tier_mode ?? null,
        bundle_reward_mode: rule.bundle_reward_mode ?? null,
        repeat: rule.repeat,
        unit_selection: rule.unit_selection,
        reward_unit_selection: rule.reward_unit_selection,
      });
    }
    if (options.channelId && ruleConfigs.length === 0) continue;
    const date = (value: Date | string | null) => (value === null ? null : new Date(value));
    out.push({
      id: row.id,
      name: row.name,
      names: Object.fromEntries(
        names
          .filter((entry) => entry.promotion_id === row.id && entry.name !== null)
          .map((entry) => [entry.locale, entry.name as string]),
      ),
      type: row.type,
      storefront_label: row.storefront_label,
      show_on_storefront: row.show_on_storefront,
      status: row.status,
      starts_at: date(row.starts_at),
      ends_at: date(row.ends_at),
      created_at: new Date(row.created_at),
      updated_at: new Date(row.updated_at),
      version: row.version,
      priority: row.priority,
      is_code_gated: row.is_code_gated,
      is_exclusive: row.is_exclusive,
      combines_with_catalogue: row.combines_with_catalogue,
      combines_with_line: row.combines_with_line,
      combines_with_order: row.combines_with_order,
      combines_with_voucher: row.combines_with_voucher,
      combines_with_shipping: row.combines_with_shipping,
      eligible_customer_group_ids: row.eligible_customer_group_ids,
      excluded_customer_group_ids: row.excluded_customer_group_ids,
      eligible_segment_ids: row.eligible_segment_ids,
      eligible_loyalty_tier_ids: row.eligible_loyalty_tier_ids,
      first_order_only: row.first_order_only,
      requires_login: row.requires_login,
      max_redemptions: row.max_redemptions,
      max_redemptions_per_customer: row.max_redemptions_per_customer,
      max_applications_per_order: row.max_applications_per_order,
      budget_amounts: row.budget_amounts,
      budget_overflow: row.budget_overflow,
      discount_totals: row.discount_totals,
      exclude_discounted_items: row.exclude_discounted_items,
      exclude_price_list_items: row.exclude_price_list_items,
      exclude_predicate: row.exclude_predicate ?? null,
      rules: ruleConfigs,
      near_miss_enabled: row.near_miss_enabled,
      near_miss_template: row.near_miss_template,
      near_miss_templates: Object.fromEntries(
        names
          .filter((entry) => entry.promotion_id === row.id && entry.near_miss_template !== null)
          .map((entry) => [entry.locale, entry.near_miss_template as string]),
      ),
      simulated_status: null,
    });
  }
  return out;
}

/** Whether a promotion reaches every shopper: no code and no customer restriction (§8.12.3). */
export function isPublic(p: PromotionConfig): boolean {
  return (
    !p.is_code_gated &&
    !p.requires_login &&
    !p.first_order_only &&
    p.eligible_customer_group_ids.length === 0 &&
    p.excluded_customer_group_ids.length === 0 &&
    p.eligible_segment_ids.length === 0 &&
    p.eligible_loyalty_tier_ids.length === 0
  );
}
