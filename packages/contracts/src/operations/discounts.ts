// F13 discounts: settings (§9.6, slice F13.1), promotions (§9.1, slice F13.3), the predicate
// validator (§9.1 `promotion.validate_predicate`, slice F13.2) and their events (§10.1).
// Handlers: apps/api/src/discounts. Vouchers, gift cards and store credit add theirs in later slices.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const PROMOTION_TYPES = [
  'catalogue',
  'order',
  'shipping',
  'buy_x_get_y',
  'tiered',
  'bundle',
] as const;
export const DISCOUNT_STATUSES = [
  'draft',
  'scheduled',
  'active',
  'paused',
  'ended',
  'archived',
] as const;
export const DISCOUNT_END_REASONS = [
  'schedule',
  'manual',
  'budget_exhausted',
  'redemption_limit_reached',
] as const;
export const PROMOTION_REWARD_TYPES = [
  'item_discount',
  'subtotal_discount',
  'shipping_discount',
  'gift',
] as const;
export const REWARD_VALUE_TYPES = ['percentage', 'fixed', 'fixed_price'] as const;
export const MAX_PROMOTION_BULK = 100;
export const MAX_CATALOGUE_RULES = 50;
export const MAX_BUNDLE_GROUPS = 10;
export const MAX_RULE_CHANNELS = 100;
export const MAX_PROMOTION_TIERS = 10;

/** Templates of the type picker (F13 §3.2); the key is only a UI hint stored on the promotion. */
export const PROMOTION_TEMPLATE_KEYS = [
  'percent_off_products',
  'fixed_off_products',
  'fixed_price_products',
  'order_percent',
  'order_fixed',
  'free_shipping',
  'spend_tiers',
  'quantity_tiers',
  'buy_x_get_y',
  'bundle_percent',
  'bundle_fixed_price',
  'free_gift',
  'first_order',
] as const;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `prm_…` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Ids = (max: number) => z.array(z.string().min(1).max(300)).max(max);

// ---------------------------------------------------------------------------------------------
// Settings (§5.19, §9.6)

const ExpiryPeriodUnit = z.enum(['day', 'week', 'month', 'year']);
export const DiscountSettingsSchema = z.object({
  max_codes_per_checkout: z.number().int(),
  voucher_reservation_ttl_minutes: z.number().int(),
  release_redemption_on_order_cancel: z.boolean(),
  keep_inactive_codes_attached: z.boolean(),
  near_miss_max_gap_percent: z.number().int(),
  near_miss_max_hints: z.number().int(),
  exclusive_scenario_limit: z.number().int(),
  catalogue_price_cache_enabled: z.boolean(),
  gift_cards_discountable: z.boolean(),
  gift_card_code_length: z.number().int(),
  gift_card_code_prefix: z.string().nullable(),
  gift_card_code_group_size: z.number().int(),
  gift_card_require_pin: z.boolean(),
  gift_card_expiry_type: z.enum(['never', 'period', 'fixed_date']),
  gift_card_expiry_period_value: z.number().int().nullable(),
  gift_card_expiry_period_unit: ExpiryPeriodUnit.nullable(),
  gift_card_expiry_fixed_date: z.string().nullable(),
  gift_card_min_expiry_months: z.number().int().nullable(),
  promotional_gift_card_expiry_months: z.number().int().nullable(),
  gift_card_issue_on: z.enum(['payment', 'fulfillment']),
  gift_card_open_amount_limits: z.record(z.string(), z.object({ min: Money, max: Money })),
  gift_card_max_balance: z.record(z.string(), Money),
  gift_card_expiry_reminder_days: z.array(z.number().int()),
  balance_check_rate_limit_per_ip_per_hour: z.number().int(),
  store_credit_enabled: z.boolean(),
  store_credit_default_expiry_months: z.number().int().nullable(),
  store_credit_refund_expiry_months: z.number().int().nullable(),
  store_credit_reason_codes: z.array(z.object({ code: z.string(), label: z.string() })),
  store_credit_adjust_approval_threshold: z.record(z.string(), Money),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type DiscountSettings = z.infer<typeof DiscountSettingsSchema>;

/** Settings groups and the permission that guards their fields (§9.6). */
export const GIFT_CARD_SETTING_FIELDS = [
  'gift_card_code_length',
  'gift_card_code_prefix',
  'gift_card_code_group_size',
  'gift_card_require_pin',
  'gift_card_expiry_type',
  'gift_card_expiry_period_value',
  'gift_card_expiry_period_unit',
  'gift_card_expiry_fixed_date',
  'gift_card_min_expiry_months',
  'promotional_gift_card_expiry_months',
  'gift_card_issue_on',
  'gift_card_open_amount_limits',
  'gift_card_max_balance',
  'gift_card_expiry_reminder_days',
  'balance_check_rate_limit_per_ip_per_hour',
  'gift_cards_discountable',
] as const;
export const STORE_CREDIT_SETTING_FIELDS = [
  'store_credit_enabled',
  'store_credit_default_expiry_months',
  'store_credit_refund_expiry_months',
  'store_credit_reason_codes',
  'store_credit_adjust_approval_threshold',
] as const;

const SettingsPatch = DiscountSettingsSchema.omit({ version: true, updated_at: true }).partial();

export const discountSettingsGet = registry.define({
  name: 'discount_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the discount settings',
  summary:
    'The environment-wide settings of promotions, vouchers, gift cards and store credit. The defaults apply until the first update.',
  input: z.object({}),
  output: DiscountSettingsSchema,
  permissions: ['discounts:read'],
  http: { path: '/discount-settings' },
});

export const discountSettingsUpdate = registry.define({
  name: 'discount_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the discount settings',
  summary:
    'Changes the discount settings; omitted fields stay. Gift card fields also need gift_cards:write and store credit fields store_credit:write. `expected_version` guards against concurrent edits (CONFLICT).',
  input: SettingsPatch.extend({ expected_version: z.number().int().min(1).optional() }),
  output: DiscountSettingsSchema,
  permissions: ['settings:write', 'discounts:write'],
  supportsExpectedVersion: true,
  http: { path: '/discount-settings' },
});

// ---------------------------------------------------------------------------------------------
// Promotions (§5.1 – §5.5, §9.1)

const Translation = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  description: Json.nullable(),
  storefront_label: z.string().nullable(),
  near_miss_template: z.string().nullable(),
  group_labels: z.record(z.string(), z.string()),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  is_outdated: z.boolean(),
});

const Tier = z.object({
  threshold: z.string().min(1).max(32),
  value_type: z.enum(REWARD_VALUE_TYPES).optional(),
  value: Money,
  gift_variant_ids: Ids(10).optional(),
  label: z.string().max(60).optional(),
});

const RuleChannelFields = {
  channel_id: z.string().min(1).max(300),
  reward_value: Nullable(Money),
  max_discount_amount: Nullable(Money),
  tiers: Nullable(z.array(Tier).min(1).max(MAX_PROMOTION_TIERS)),
  bundle_price_amount: Nullable(Money),
};
const RuleChannelInput = z.object(RuleChannelFields);
const RuleChannel = z.object({
  ...RuleChannelFields,
  currency: z.string().length(3),
  reward_value: Money.nullable(),
  max_discount_amount: Money.nullable(),
  tiers: z.array(Tier).nullable(),
  bundle_price_amount: Money.nullable(),
});

const GroupFields = {
  label: z.string().min(1).max(80),
  role: z.enum(['qualifier', 'reward', 'both']).default('both'),
  selector: Json,
  quantity: z.number().int().min(1).max(100).default(1),
  reward_value_override: Nullable(z.number().gt(0).max(100)),
  sort_order: z.number().int().min(0).optional(),
};
const BundleGroupInput = z.object({ id: z.string().min(1).max(300).optional(), ...GroupFields });
const BundleGroup = z.object({
  id: z.string(),
  ...GroupFields,
  reward_value_override: z.number().nullable(),
  sort_order: z.number().int(),
});

const RuleFields = {
  name: Nullable(z.string().max(120)),
  sort_order: z.number().int().min(0).optional(),
  catalogue_predicate: Nullable(Json),
  order_predicate: Nullable(Json),
  reward_type: z.enum(PROMOTION_REWARD_TYPES),
  reward_value_type: Nullable(z.enum(REWARD_VALUE_TYPES)),
  reward_value: Nullable(z.number().gt(0).max(100)),
  tier_basis: Nullable(z.enum(['quantity', 'subtotal'])),
  tier_mode: Nullable(z.enum(['all_units', 'incremental'])),
  bundle_reward_mode: Nullable(z.enum(['per_item', 'fixed_off_instance', 'fixed_instance_price'])),
  repeat: z.boolean().optional(),
  unit_selection: z.enum(['most_expensive_first', 'cheapest_first']).optional(),
  reward_unit_selection: z.enum(['cheapest_first', 'most_expensive_first']).optional(),
  gift_variant_ids: Ids(10).optional(),
  gift_quantity: z.number().int().min(1).max(10).optional(),
  gift_selection: z.enum(['first_available', 'customer_choice']).optional(),
  shipping_method_ids: Ids(100).optional(),
  shipping_country_codes: z.array(z.string().length(2)).max(250).optional(),
};
const RuleInput = z.object({
  id: z.string().min(1).max(300).optional(),
  ...RuleFields,
  channels: z.array(RuleChannelInput).max(MAX_RULE_CHANNELS).default([]),
  groups: z.array(BundleGroupInput).max(MAX_BUNDLE_GROUPS).default([]),
});
const Rule = z.object({
  id: z.string(),
  name: z.string().nullable(),
  sort_order: z.number().int(),
  catalogue_predicate: Json.nullable(),
  order_predicate: Json.nullable(),
  reward_type: z.enum(PROMOTION_REWARD_TYPES),
  reward_value_type: z.enum(REWARD_VALUE_TYPES).nullable(),
  reward_value: z.number().nullable(),
  tier_basis: z.enum(['quantity', 'subtotal']).nullable(),
  tier_mode: z.enum(['all_units', 'incremental']).nullable(),
  bundle_reward_mode: z.enum(['per_item', 'fixed_off_instance', 'fixed_instance_price']).nullable(),
  repeat: z.boolean(),
  unit_selection: z.enum(['most_expensive_first', 'cheapest_first']),
  reward_unit_selection: z.enum(['cheapest_first', 'most_expensive_first']),
  gift_variant_ids: z.array(z.string()),
  gift_quantity: z.number().int(),
  gift_selection: z.enum(['first_available', 'customer_choice']),
  shipping_method_ids: z.array(z.string()),
  shipping_country_codes: z.array(z.string()),
  channels: z.array(RuleChannel),
  groups: z.array(BundleGroup),
});

const PromotionFields = {
  description: Nullable(Json),
  storefront_label: Nullable(z.string().max(60)),
  near_miss_template: Nullable(z.string().max(200)),
  template_key: Nullable(z.string().max(64)),
  starts_at: Nullable(z.iso.datetime()),
  ends_at: Nullable(z.iso.datetime()),
  priority: z.number().int().min(0).max(1000).optional(),
  is_code_gated: z.boolean().optional(),
  is_exclusive: z.boolean().optional(),
  combines_with_catalogue: z.boolean().optional(),
  combines_with_line: z.boolean().optional(),
  combines_with_order: z.boolean().optional(),
  combines_with_voucher: z.boolean().optional(),
  combines_with_shipping: z.boolean().optional(),
  eligible_customer_group_ids: Ids(50).optional(),
  excluded_customer_group_ids: Ids(50).optional(),
  eligible_segment_ids: Ids(20).optional(),
  eligible_loyalty_tier_ids: Ids(20).optional(),
  first_order_only: z.boolean().optional(),
  requires_login: z.boolean().optional(),
  max_redemptions: Nullable(z.number().int().min(1)),
  max_redemptions_per_customer: Nullable(z.number().int().min(1)),
  max_applications_per_order: Nullable(z.number().int().min(1)),
  budget_amounts: z.record(z.string(), Money).optional(),
  budget_overflow: z.enum(['cap', 'skip']).optional(),
  exclude_discounted_items: z.boolean().optional(),
  exclude_price_list_items: z.boolean().optional(),
  exclude_predicate: Nullable(Json),
  show_on_storefront: z.boolean().optional(),
  near_miss_enabled: z.boolean().optional(),
  external_reference: Nullable(z.string().max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const PromotionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: Json.nullable(),
  storefront_label: z.string().nullable(),
  near_miss_template: z.string().nullable(),
  type: z.enum(PROMOTION_TYPES),
  template_key: z.string().nullable(),
  status: z.enum(DISCOUNT_STATUSES),
  /** The window decides whether an active promotion is live right now (BR-F13-01). */
  live_status: z.enum(['live', 'not_started', 'expired', 'inactive']),
  end_reason: z.enum(DISCOUNT_END_REASONS).nullable(),
  starts_at: z.iso.datetime().nullable(),
  ends_at: z.iso.datetime().nullable(),
  started_at: z.iso.datetime().nullable(),
  ended_at: z.iso.datetime().nullable(),
  archived_at: z.iso.datetime().nullable(),
  priority: z.number().int(),
  is_code_gated: z.boolean(),
  is_exclusive: z.boolean(),
  combines_with_catalogue: z.boolean(),
  combines_with_line: z.boolean(),
  combines_with_order: z.boolean(),
  combines_with_voucher: z.boolean(),
  combines_with_shipping: z.boolean(),
  eligible_customer_group_ids: z.array(z.string()),
  excluded_customer_group_ids: z.array(z.string()),
  eligible_segment_ids: z.array(z.string()),
  eligible_loyalty_tier_ids: z.array(z.string()),
  first_order_only: z.boolean(),
  requires_login: z.boolean(),
  max_redemptions: z.number().int().nullable(),
  max_redemptions_per_customer: z.number().int().nullable(),
  max_applications_per_order: z.number().int().nullable(),
  budget_amounts: z.record(z.string(), Money),
  budget_overflow: z.enum(['cap', 'skip']),
  redemption_count: z.number().int(),
  discount_totals: z.record(z.string(), z.string()),
  exclude_discounted_items: z.boolean(),
  exclude_price_list_items: z.boolean(),
  exclude_predicate: Json.nullable(),
  show_on_storefront: z.boolean(),
  near_miss_enabled: z.boolean(),
  external_reference: z.string().nullable(),
  rules: z.array(Rule),
  translations: z.array(Translation),
  /** Channels any rule participates in. */
  channel_ids: z.array(z.string()),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Promotion = z.infer<typeof PromotionSchema>;

const TranslationFields = {
  name: Nullable(z.string().max(250)),
  description: Nullable(Json),
  storefront_label: Nullable(z.string().max(60)),
  near_miss_template: Nullable(z.string().max(200)),
  group_labels: z.record(z.string(), z.string().max(80)).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
  status: z.enum(['draft', 'published']).optional(),
};

export const promotionList = registry.define({
  name: 'promotion.list',
  surface: 'admin',
  kind: 'list',
  title: 'List promotions',
  summary:
    'Promotions by priority and name. Filter by status, type, template_key, is_code_gated, priority, starts_at, ends_at, redemption_count and channel_id (promotions with a rule in the channel); `search` matches the name and external reference; sort by name, priority, starts_at, ends_at, created_at or redemption_count.',
  input: listInput(),
  output: listOutput(PromotionSchema),
  permissions: ['discounts:read'],
});

export const promotionGet = registry.define({
  name: 'promotion.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a promotion',
  summary:
    'One promotion by id or `ext:<external_reference>` with its rules, channels, bundle groups and translations.',
  input: z.object({ id: Reference }),
  output: PromotionSchema,
  permissions: ['discounts:read'],
});

const RulesMode = z.enum(['merge', 'replace']);

export const promotionCreate = registry.define({
  name: 'promotion.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a promotion',
  summary:
    'Creates a promotion as a draft with its rules (each with channels and bundle groups) and translations. `activate: true` also activates it and needs discounts:publish. Rules are validated per type (BR-F13-05); activation checks BR-F13-07 and lists every problem in `details.issues`.',
  input: z.object({
    name: z.string().min(1).max(250),
    type: z.enum(PROMOTION_TYPES),
    ...PromotionFields,
    rules: z.array(RuleInput).max(MAX_CATALOGUE_RULES).default([]),
    translations: z
      .array(z.object({ locale: Locale, ...TranslationFields }))
      .max(50)
      .optional(),
    activate: z.boolean().optional(),
  }),
  output: PromotionSchema,
  permissions: ['discounts:write'],
});

export const promotionUpdate = registry.define({
  name: 'promotion.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a promotion',
  summary:
    'Changes a promotion. Rules are replaced by id: with the default `rules_mode: "merge"` rules with an id are updated and rules without one are created; with `replace` omitted existing rules are deleted. The type cannot change after the first activation (STATE_TRANSITION). `expected_version` guards against concurrent edits.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    type: z.enum(PROMOTION_TYPES).optional(),
    ...PromotionFields,
    rules: z.array(RuleInput).max(MAX_CATALOGUE_RULES).optional(),
    rules_mode: RulesMode.optional(),
    expected_version: z.number().int().min(1).optional(),
  }),
  output: PromotionSchema,
  permissions: ['discounts:write'],
  supportsExpectedVersion: true,
});

export const promotionDelete = registry.define({
  name: 'promotion.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a promotion',
  summary:
    'Permanently deletes a promotion that has no redemptions; otherwise DEPENDENCY (archive it instead).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['discounts:delete'],
  destructive: true,
});

const Transition = (
  name: string,
  title: string,
  summary: string,
  permission: string,
  extra: z.ZodRawShape = {},
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({
      id: Reference,
      expected_version: z.number().int().min(1).optional(),
      ...extra,
    }),
    output: PromotionSchema,
    permissions: [permission],
    supportsExpectedVersion: true,
  });

export const promotionActivate = Transition(
  'promotion.activate',
  'Activate a promotion',
  'Moves a draft to scheduled (start in the future) or active. Requires at least one rule, every rule in at least one channel with its values, valid predicates and an end in the future (INVALID with `details.issues`).',
  'discounts:publish',
);
export const promotionUnschedule = Transition(
  'promotion.unschedule',
  'Unschedule a promotion',
  'Moves a scheduled promotion back to draft.',
  'discounts:publish',
);
export const promotionPause = Transition(
  'promotion.pause',
  'Pause a promotion',
  'Pauses an active promotion; storefront prices fall back immediately.',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const promotionResume = Transition(
  'promotion.resume',
  'Resume a promotion',
  'Resumes a paused promotion, or an ended one whose end was extended and whose limits are not reached.',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const promotionEnd = Transition(
  'promotion.end',
  'End a promotion',
  'Ends an active or paused promotion now (end reason manual).',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const promotionArchive = Transition(
  'promotion.archive',
  'Archive a promotion',
  'Archives a draft, paused or ended promotion.',
  'discounts:write',
);
export const promotionUnarchive = Transition(
  'promotion.unarchive',
  'Unarchive a promotion',
  'Returns an archived promotion to draft.',
  'discounts:write',
);

export const promotionDuplicate = registry.define({
  name: 'promotion.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a promotion',
  summary:
    'Creates a draft copy with the rules, channels, bundle groups and translations; counters, status and external reference are reset.',
  input: z.object({ id: Reference, name: z.string().min(1).max(250).optional() }),
  output: PromotionSchema,
  permissions: ['discounts:write'],
});

const BulkResults = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      ok: z.boolean(),
      error: z.object({ code: z.string() }).optional(),
    }),
  ),
});
const Bulk = (
  name: string,
  title: string,
  summary: string,
  permission: string,
  destructive = false,
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ ids: z.array(Reference).min(1).max(MAX_PROMOTION_BULK) }),
    output: BulkResults,
    permissions: [permission],
    bulk: true,
    destructive,
  });
export const promotionBulkPause = Bulk(
  'promotion.bulk_pause',
  'Pause promotions in bulk',
  'Pauses up to 100 promotions; each result carries its own error.',
  'discounts:publish',
);
export const promotionBulkEnd = Bulk(
  'promotion.bulk_end',
  'End promotions in bulk',
  'Ends up to 100 promotions now; each result carries its own error.',
  'discounts:publish',
  true,
);
export const promotionBulkArchive = Bulk(
  'promotion.bulk_archive',
  'Archive promotions in bulk',
  'Archives up to 100 promotions; each result carries its own error.',
  'discounts:write',
);
export const promotionBulkDelete = Bulk(
  'promotion.bulk_delete',
  'Delete promotions in bulk',
  'Deletes up to 100 promotions without redemptions; each result carries its own error.',
  'discounts:delete',
  true,
);

export const promotionTranslate = registry.define({
  name: 'promotion.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a promotion',
  summary:
    'Sets the shopper-facing name, description, label, near-miss text and bundle group labels for one enabled locale; omitted fields stay, null clears.',
  input: z.object({ id: Reference, locale: Locale, ...TranslationFields }),
  output: PromotionSchema,
  permissions: ['discounts:write'],
  idempotent: true,
});

export const promotionValidatePredicate = registry.define({
  name: 'promotion.validate_predicate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate a discount predicate',
  summary:
    'Checks a catalogue or order predicate against the grammar, limits, field and operator matrix and the ids it names. Returns `errors` (invalid) and `warnings`, e.g. PREDICATE_CURRENCY_MISSING for a channel whose currency a money leaf lacks.',
  input: z.object({
    predicate: Json,
    kind: z.enum(['catalogue', 'order']),
    channel_ids: Ids(100).optional(),
  }),
  output: z.object({
    valid: z.boolean(),
    errors: z.array(
      z.object({
        path: z.string(),
        reason: z.string(),
        limit: z.number().optional(),
        missing_ids: z.array(z.string()).optional(),
      }),
    ),
    warnings: z.array(
      z.object({
        code: z.literal('PREDICATE_CURRENCY_MISSING'),
        path: z.string(),
        channel_id: z.string(),
      }),
    ),
  }),
  permissions: ['discounts:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const PromotionEventSchema = PromotionSchema.omit({ private_metadata: true });

const SAMPLE_PROMOTION = {
  id: 'prm_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Black Friday: suits',
  description: null,
  storefront_label: '-20 %',
  near_miss_template: null,
  type: 'catalogue' as const,
  template_key: 'percent_off_products',
  status: 'active' as const,
  live_status: 'live' as const,
  end_reason: null,
  starts_at: '2026-11-27T00:00:00.000Z',
  ends_at: '2026-12-01T22:59:59.000Z',
  started_at: '2026-11-27T00:00:00.000Z',
  ended_at: null,
  archived_at: null,
  priority: 100,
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
  max_applications_per_order: null,
  budget_amounts: {},
  budget_overflow: 'cap' as const,
  redemption_count: 0,
  discount_totals: {},
  exclude_discounted_items: false,
  exclude_price_list_items: true,
  exclude_predicate: null,
  show_on_storefront: true,
  near_miss_enabled: true,
  external_reference: null,
  rules: [],
  translations: [],
  channel_ids: [],
  metadata: {},
  version: 1,
  created_at: '2026-11-20T10:00:00.000Z',
  updated_at: '2026-11-20T10:00:00.000Z',
};

const promotionEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F13',
    subjectType: 'promotion',
    description,
    data: PromotionEventSchema,
    sample: SAMPLE_PROMOTION,
    requiredPermission: 'discounts:read',
  });

export const promotionCreated = promotionEvent('promotion.created', 'A promotion was created.');
export const promotionUpdated = promotionEvent(
  'promotion.updated',
  'A promotion changed (fields, rules, translations, unscheduling or unarchiving); `changes` lists the fields.',
);
export const promotionActivated = promotionEvent(
  'promotion.activated',
  'A draft promotion was activated or scheduled.',
);
export const promotionPaused = promotionEvent('promotion.paused', 'A promotion was paused.');
export const promotionResumed = promotionEvent('promotion.resumed', 'A promotion was resumed.');
export const promotionArchived = promotionEvent('promotion.archived', 'A promotion was archived.');

export const promotionDeleted = eventRegistry.define({
  type: 'promotion.deleted',
  emitterModule: 'F13',
  subjectType: 'promotion',
  description: 'A promotion without redemptions was deleted.',
  data: z.object({ id: z.string(), name: z.string(), external_reference: z.string().nullable() }),
  sample: {
    id: 'prm_2KqX7mQ2nWc9RtYb1KzLpE',
    name: 'Black Friday: suits',
    external_reference: null,
  },
  requiredPermission: 'discounts:read',
});

export const promotionStarted = eventRegistry.define({
  type: 'promotion.started',
  emitterModule: 'F13',
  subjectType: 'promotion',
  description:
    'A promotion became live (activation or schedule). Drives price cache refresh, search reindex and journeys.',
  data: z.object({
    promotion: PromotionEventSchema,
    channel_ids: z.array(z.string()),
    type: z.enum(PROMOTION_TYPES),
  }),
  sample: {
    promotion: SAMPLE_PROMOTION,
    channel_ids: ['chn_2KqX7mQ2nWc9RtYb1KzLpE'],
    type: 'catalogue',
  },
  requiredPermission: 'discounts:read',
});

export const promotionEnded = eventRegistry.define({
  type: 'promotion.ended',
  emitterModule: 'F13',
  subjectType: 'promotion',
  description: 'A promotion ended (schedule, manual, budget or redemption limit).',
  data: z.object({
    promotion: PromotionEventSchema,
    end_reason: z.enum(DISCOUNT_END_REASONS),
    channel_ids: z.array(z.string()),
  }),
  sample: {
    promotion: { ...SAMPLE_PROMOTION, status: 'ended', end_reason: 'schedule' },
    end_reason: 'schedule',
    channel_ids: ['chn_2KqX7mQ2nWc9RtYb1KzLpE'],
  },
  requiredPermission: 'discounts:read',
});

export const promotionRuleEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F13',
    subjectType: 'promotion',
    description,
    data: z.object({
      promotion_id: z.string(),
      rule: Rule.partial({ channels: true, groups: true }),
    }),
    sample: {
      promotion_id: 'prm_2KqX7mQ2nWc9RtYb1KzLpE',
      rule: {
        id: 'prr_2KqX7mQ2nWc9RtYb1KzLpE',
        name: null,
        sort_order: 0,
        catalogue_predicate: null,
        order_predicate: null,
        reward_type: 'item_discount',
        reward_value_type: 'percentage',
        reward_value: 20,
        tier_basis: null,
        tier_mode: null,
        bundle_reward_mode: null,
        repeat: true,
        unit_selection: 'most_expensive_first',
        reward_unit_selection: 'cheapest_first',
        gift_variant_ids: [],
        gift_quantity: 1,
        gift_selection: 'first_available',
        shipping_method_ids: [],
        shipping_country_codes: [],
      },
    },
    requiredPermission: 'discounts:read',
  });
export const promotionRuleCreated = promotionRuleEvent(
  'promotion.rule.created',
  'A rule was added to a promotion.',
);
export const promotionRuleUpdated = promotionRuleEvent(
  'promotion.rule.updated',
  'A rule of a promotion changed.',
);
export const promotionRuleDeleted = promotionRuleEvent(
  'promotion.rule.deleted',
  'A rule was removed from a promotion.',
);

export const promotionBudgetExhausted = eventRegistry.define({
  type: 'promotion.budget_exhausted',
  emitterModule: 'F13',
  subjectType: 'promotion',
  description: 'A promotion reached its amount budget or redemption cap (staff notification).',
  data: z.object({
    promotion_id: z.string(),
    channel_id: z.string().nullable(),
    limit_kind: z.enum(['amount', 'redemptions']),
    used: z.string(),
  }),
  sample: {
    promotion_id: 'prm_2KqX7mQ2nWc9RtYb1KzLpE',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    limit_kind: 'amount',
    used: '1000.0000',
  },
  requiredPermission: 'discounts:read',
});

export const discountSettingsUpdated = eventRegistry.define({
  type: 'discount_settings.updated',
  emitterModule: 'F13',
  subjectType: 'discount_settings',
  description: 'The discount settings changed; `changes` lists the fields.',
  data: DiscountSettingsSchema,
  sample: {
    max_codes_per_checkout: 1,
    voucher_reservation_ttl_minutes: 30,
    release_redemption_on_order_cancel: true,
    keep_inactive_codes_attached: true,
    near_miss_max_gap_percent: 50,
    near_miss_max_hints: 3,
    exclusive_scenario_limit: 5,
    catalogue_price_cache_enabled: true,
    gift_cards_discountable: false,
    gift_card_code_length: 16,
    gift_card_code_prefix: null,
    gift_card_code_group_size: 4,
    gift_card_require_pin: false,
    gift_card_expiry_type: 'never',
    gift_card_expiry_period_value: null,
    gift_card_expiry_period_unit: 'month',
    gift_card_expiry_fixed_date: null,
    gift_card_min_expiry_months: null,
    promotional_gift_card_expiry_months: null,
    gift_card_issue_on: 'payment',
    gift_card_open_amount_limits: {},
    gift_card_max_balance: {},
    gift_card_expiry_reminder_days: [30, 7],
    balance_check_rate_limit_per_ip_per_hour: 20,
    store_credit_enabled: true,
    store_credit_default_expiry_months: null,
    store_credit_refund_expiry_months: null,
    store_credit_reason_codes: [{ code: 'other', label: 'Other' }],
    store_credit_adjust_approval_threshold: {},
    version: 1,
    updated_at: '2026-12-07T10:00:00.000Z',
  },
  requiredPermission: 'discounts:read',
});

// ---------------------------------------------------------------------------------------------
// Materialization and price caches (§8.12.2, §8.12.3, slice F13.4)

export const PromotionMatchedVariantSchema = z.object({
  variant_id: z.string(),
  product_id: z.string(),
  rule_id: z.string(),
  /** Null for the rule's catalogue predicate; the bundle group otherwise. */
  group_id: z.string().nullable(),
  is_excluded: z.boolean(),
  matched_at: z.iso.datetime(),
});
export type PromotionMatchedVariant = z.infer<typeof PromotionMatchedVariantSchema>;

export const promotionMatchedVariants = registry.define({
  name: 'promotion.matched_variants',
  surface: 'admin',
  kind: 'list',
  title: 'List the variants a promotion matches',
  summary:
    'The variants materialized for the catalogue predicates and bundle group selectors of a promotion (`promotion_rule_variant`), with the excluded flag. Narrow to one `rule_id` or `group_id`. Membership follows catalogue changes within seconds; predicates on price, on_sale or is_published are checked per channel at runtime, so their variants are candidates here.',
  input: listInput({
    id: Reference,
    rule_id: z.string().min(1).max(300).optional(),
    group_id: z.string().min(1).max(300).optional(),
  }),
  output: listOutput(PromotionMatchedVariantSchema),
  permissions: ['discounts:read'],
  http: { method: 'GET', path: '/promotion/{id}/matched-variants' },
});

export const PREVIEW_WARNING_CODES = ['CHANNEL_REQUIRED_FOR_PRICE', 'PREVIEW_TRUNCATED'] as const;

export const promotionPreviewMatches = registry.define({
  name: 'promotion.preview_matches',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview what a catalogue predicate matches',
  summary:
    'Counts the products and variants an unsaved catalogue predicate (minus `exclude_predicate`) matches, published or not, with a sample of up to `sample_size` products. Price, on_sale and is_published leaves need `channel_id`; without it they match nothing and the answer warns CHANNEL_REQUIRED_FOR_PRICE. The live counter of the promotion builder.',
  input: z.object({
    predicate: Json,
    exclude_predicate: Json.optional(),
    channel_id: z.string().min(1).max(300).optional(),
    sample_size: z.number().int().min(0).max(50).default(10),
  }),
  output: z.object({
    product_count: z.number().int(),
    variant_count: z.number().int(),
    sample: z.array(
      z.object({
        product_id: z.string(),
        name: z.string(),
        thumbnail: z.string().nullable(),
        variant_count: z.number().int(),
        price_range: z
          .object({ min: z.string(), max: z.string(), currency: z.string() })
          .nullable(),
      }),
    ),
    warnings: z.array(
      z.object({
        code: z.enum(PREVIEW_WARNING_CODES),
        scanned_products: z.number().int().optional(),
      }),
    ),
  }),
  permissions: ['discounts:read'],
  http: { method: 'POST', path: '/promotion/preview-matches' },
});

const OfferMoney = z.object({ amount: z.string(), currency: z.string() });

export const PromotionOfferSchema = z.object({
  promotion_id: z.string(),
  type: z.enum(PROMOTION_TYPES),
  storefront_label: z.string().nullable(),
  reward_summary: z.object({
    value_type: z.enum(REWARD_VALUE_TYPES).nullable(),
    value: z.string().nullable(),
  }),
  role_of_product: z.enum(['qualifier', 'reward', 'both']),
  groups: z.array(
    z.object({
      group_id: z.string().nullable(),
      label: z.string(),
      quantity: z.number().int(),
      is_this_product: z.boolean(),
      product_preview: z.array(
        z.object({
          product_id: z.string(),
          name: z.string(),
          price: OfferMoney.nullable(),
          discounted_price: OfferMoney.nullable(),
          thumbnail: z.string().nullable(),
        }),
      ),
    }),
  ),
  example: z
    .object({ items_total: OfferMoney, discount: OfferMoney, total: OfferMoney })
    .nullable(),
  ends_at: z.iso.datetime().nullable(),
});
export type PromotionOffer = z.infer<typeof PromotionOfferSchema>;

export const promotionOffersForProduct = registry.define({
  name: 'promotion.offers_for_product',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Offers for a product',
  summary:
    'The live public bundle, buy-x-get-y and quantity-tier offers a product takes part in, for "Buy together and save": the role of the product, each group with up to 6 product previews and an example price calculation. Code-gated promotions and promotions limited to customers are not shown.',
  input: z.object({
    product_id: z.string().min(1).max(300),
    variant_id: z.string().min(1).max(300).optional(),
    channel: z.string().min(1).max(100).optional(),
    locale: Locale.optional(),
  }),
  output: z.object({ items: z.array(PromotionOfferSchema) }),
  http: { method: 'GET', path: '/promotion-offers/{product_id}' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const promotionMatchesChanged = eventRegistry.define({
  type: 'promotion.matches_changed',
  emitterModule: 'F13',
  subjectType: 'promotion',
  description:
    'Materialization changed the variants a rule or bundle group matches (internal: F11 offers, F22 reindex).',
  data: z.object({
    promotion_id: z.string(),
    rule_id: z.string(),
    added_count: z.number().int(),
    removed_count: z.number().int(),
  }),
  sample: {
    promotion_id: 'prm_2KqX7mQ2nWc9RtYb1KzLpE',
    rule_id: 'prr_2KqX7mQ2nWc9RtYb1KzLpF',
    added_count: 120,
    removed_count: 3,
  },
  requiredPermission: 'discounts:read',
  webhookSubscribable: false,
});

export const productDiscountedPricesRecalculated = eventRegistry.define({
  type: 'product.discounted_prices_recalculated',
  emitterModule: 'F13',
  subjectType: 'channel',
  description:
    'The promotion price cache of variants in a channel was recalculated (03 C-06; F22 reindex). Batched per refresh run and channel.',
  data: z.object({ variant_ids: z.array(z.string()), channel_id: z.string() }),
  sample: {
    variant_ids: ['var_2KqX7mQ2nWc9RtYb1KzLpG'],
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpH',
  },
  requiredPermission: 'products:read',
});

// ---------------------------------------------------------------------------------------------
// The engine (§8.1, slices F13.5 and F13.7)

const EngineMoney = z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/);

export const DISCOUNT_SURFACES = [
  'storefront',
  'admin_checkout',
  'draft_order',
  'order_edit',
  'simulator',
] as const;

/** §8.1.1 `DiscountContext` with public ids. */
export const DiscountContextSchema = z.object({
  channel: z.string().min(1).max(100),
  now: z.iso.datetime().optional(),
  /** The checkout being priced (`chk_…`): its own reservations do not count against limits. */
  checkout_id: z.string().max(100).nullable().optional(),
  surface: z.enum(DISCOUNT_SURFACES).default('storefront'),
  locale: Locale.optional(),
  customer: z
    .object({
      id: z.string().max(300).nullable().optional(),
      email: z.string().max(320).nullable().optional(),
      is_authenticated: z.boolean().default(false),
      /** Omitted: resolved from the customer (F14 groups, F19 segments, F20 tier, F18 orders). */
      group_ids: Ids(50).optional(),
      segment_ids: Ids(50).optional(),
      loyalty_tier_id: z.string().max(300).nullable().optional(),
      prior_orders_count: z.number().int().min(0).nullable().optional(),
    })
    .optional(),
  lines: z
    .array(
      z.object({
        line_id: z.string().min(1).max(100),
        variant_id: z.string().min(1).max(300),
        quantity: z.number().int().min(1).max(10_000),
        /** Defaults to the variant's price in the channel (F07 listing). */
        base_unit_price: Money.optional(),
        price_source: z.string().max(40).default('listing'),
        /**
         * F12 §8.6.3–8.6.4 (F12.9): the price list behind a `price_source = price_list` line, from
         * `price.resolve`. Its `promotion_policy` decides step 2, `allow_order_discounts` steps 3–4,
         * and `report_as_discount` records the list reduction as a `source = price_list` discount.
         */
        price_list: z
          .object({
            price_list_id: z.string().min(1).max(300),
            name: z.string().min(1).max(100),
            promotion_policy: z.enum(['exclusive', 'stack', 'best_of']),
            allow_order_discounts: z.boolean(),
            report_as_discount: z.boolean().default(false),
            list_unit_price: Money,
            listing_unit_price: Money,
          })
          .nullable()
          .optional(),
        compare_at_unit_price: Money.nullable().optional(),
        is_gift: z.boolean().default(false),
        bundle_parent_line_id: z.string().max(100).nullable().optional(),
      }),
    )
    .max(500),
  shipping: z
    .object({
      country: z.string().length(2).nullable().optional(),
      country_area: z.string().max(100).nullable().optional(),
      method_id: z.string().max(300).nullable().optional(),
      /** The price of the chosen method; with it the result includes step 5 (shipping). */
      price: Money.optional(),
    })
    .optional(),
  voucher_codes: z.array(z.string().min(1).max(100)).max(5).default([]),
  loyalty_discounts: z
    .array(
      z.object({
        loyalty_redemption_id: z.string().min(1).max(300),
        value_type: z.enum(['fixed', 'percentage']),
        value: Money,
        name: z.string().min(1).max(250),
        combines_with_vouchers: z.boolean().default(true),
      }),
    )
    .max(5)
    .default([]),
  /**
   * F18 draft orders and order edits only (§8.6.4): staff discounts applied last in step 3 (line)
   * and step 4 (order), ignoring combinability and still bounded by BR-F13-14.
   */
  manual_discounts: z
    .array(
      z.object({
        scope: z.enum(['line', 'order']),
        line_id: z.string().max(100).nullable().optional(),
        value_type: z.enum(['fixed', 'percentage']),
        value: Money,
        reason: z.string().min(1).max(500),
      }),
    )
    .max(50)
    .optional(),
  declined_gift_rule_ids: Ids(20).default([]),
  /** Rule id (`prr_…`) → chosen variant id (`var_…`). */
  selected_gift_variants: z.record(z.string(), z.string()).default({}),
  checkout_metadata: Json.default({}),
  trace: z.boolean().default(false),
  /** §8.13 near-miss hints in the result (F13.11). */
  hints: z.boolean().default(false),
});
export type DiscountContextInput = z.input<typeof DiscountContextSchema>;

const AllocationSchema = z.object({ line_id: z.string(), amount: EngineMoney });

export const AppliedDiscountSchema = z.object({
  id: z.string(),
  scope: z.enum(['line', 'order', 'shipping']),
  line_id: z.string().nullable(),
  source: z.enum(['promotion', 'voucher', 'bundle_offer', 'loyalty', 'manual', 'price_list']),
  source_id: z.string().nullable(),
  promotion_rule_id: z.string().nullable(),
  voucher_code: z.string().nullable(),
  voucher_code_id: z.string().nullable(),
  name: z.string(),
  /** A reason code (`catalogue_promotion`, `order_promotion`, `spend_tier`, …); UIs render the text. */
  reason: z.string(),
  value_type: z.enum(REWARD_VALUE_TYPES),
  value: z.string(),
  amount: EngineMoney,
  currency: z.string(),
  allocations: z.array(AllocationSchema),
  discount_class: z.enum(['catalogue', 'line', 'order', 'shipping']),
  promotion_type: z.enum(PROMOTION_TYPES).nullable(),
  quantity_affected: z.number().int().nullable(),
  application_count: z.number().int().nullable(),
  is_gift_reward: z.boolean(),
  unit_amounts: z.array(
    z.object({ line_id: z.string(), units: z.number().int(), unit_discount: EngineMoney }),
  ),
});
export type AppliedDiscount = z.infer<typeof AppliedDiscountSchema>;

const HintMoney = z.object({ amount: z.string(), currency: z.string() });

/** §8.13 NearMissHint (F13.11): a threshold the cart is close to. */
export const NearMissHintSchema = z.object({
  id: z.string(),
  kind: z.enum([
    'subtotal_threshold',
    'quantity_threshold',
    'bundle_incomplete',
    'free_shipping_threshold',
  ]),
  source: z.object({
    type: z.enum(['promotion', 'voucher', 'shipping_method']),
    id: z.string(),
    rule_id: z.string().nullable(),
    voucher_code: z.string().nullable(),
  }),
  threshold: HintMoney.nullable(),
  current: HintMoney.nullable(),
  missing_amount: HintMoney.nullable(),
  missing_quantity: z.number().int().nullable(),
  progress: z.number(),
  reward_preview: z
    .object({
      value_type: z.enum(REWARD_VALUE_TYPES),
      value: z.string(),
      label: z.string(),
      estimated_discount: HintMoney.nullable(),
    })
    .nullable(),
  missing_groups: z.array(
    z.object({
      group_id: z.string(),
      label: z.string(),
      quantity: z.number().int(),
      selector_ref: z.string(),
    }),
  ),
  message: z.string(),
  /** The F26 key of `message` when it is the default text (null for a promotion's own template). */
  message_key: z.string().nullable(),
  terms_url: z.string().nullable(),
});
export type NearMissHint = z.infer<typeof NearMissHintSchema>;

/** §8.1.2 `DiscountResult`. */
export const DiscountResultSchema = z.object({
  config_version: z.string(),
  input_hash: z.string(),
  currency: z.string(),
  lines: z.array(
    z.object({
      line_id: z.string(),
      /** `price_list`, or `listing` when a `best_of` list lost to a promotion of the listing price. */
      price_source: z.string(),
      base_unit_price: EngineMoney,
      catalogue_unit_price: EngineMoney,
      catalogue_discount_id: z.string().nullable(),
      line_offer_amount: EngineMoney,
      order_discount_amount: EngineMoney,
      subtotal_before_order: EngineMoney,
      total: EngineMoney,
      units_consumed_by: z.array(
        z.object({ discount_id: z.string(), units: z.number().int(), role: z.string() }),
      ),
    }),
  ),
  applied_discounts: z.array(AppliedDiscountSchema),
  gift_lines: z.array(
    z.object({
      discount_id: z.string(),
      source: z.enum(['promotion', 'voucher']),
      source_id: z.string(),
      promotion_rule_id: z.string().nullable(),
      variant_id: z.string(),
      quantity: z.number().int(),
    }),
  ),
  discounted_subtotal: EngineMoney,
  shipping_discount: AppliedDiscountSchema.nullable(),
  voucher_code_states: z.array(
    z.object({
      code: z.string(),
      status: z.enum(['applied', 'inactive', 'invalid']),
      error_code: z.string().nullable(),
      params: z.record(z.string(), z.string()),
    }),
  ),
  reservations_required: z.array(
    z.object({ kind: z.enum(['promotion', 'voucher_code']), id: z.string(), amount: EngineMoney }),
  ),
  /** §8.7 rule 4: the scenarios compared when exclusive promotions were candidates, else null. */
  scenarios: z
    .array(
      z.object({
        /** The exclusive promotion of the scenario; null for `S0` (every exclusive left out). */
        promotion_id: z.string().nullable(),
        benefit: EngineMoney,
        chosen: z.boolean(),
      }),
    )
    .nullable(),
  trace: z
    .array(
      z.object({
        source: z.object({
          type: z.enum(['promotion', 'voucher', 'loyalty']),
          id: z.string(),
          name: z.string(),
          type_of: z.string(),
          /** `discount.simulate`: a draft or scheduled promotion evaluated as if it were live. */
          simulated_status: z.enum(['draft', 'scheduled']).optional(),
        }),
        status: z.enum(['applied', 'not_applied']),
        amount: EngineMoney.nullable(),
        reasons: z.array(
          z.object({
            code: z.string(),
            detail: z.string().optional(),
            with: z.string().optional(),
            line_id: z.string().optional(),
          }),
        ),
      }),
    )
    .nullable(),
  /** §8.13 near-miss hints when `hints` was asked for; otherwise empty. */
  hints: z.array(NearMissHintSchema),
});
export type DiscountResult = z.infer<typeof DiscountResultSchema>;

export const discountEvaluate = registry.define({
  name: 'discount.evaluate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Evaluate discounts',
  summary:
    'Runs the discount engine (§8.1) on a cart: catalogue promotions, order promotions and spend tiers, vouchers and loyalty discounts with their allocation, gift rewards and, with `shipping.price`, shipping discounts; customer eligibility, redemption limits and budgets (soft: live reservations of other checkouts count), combinability, the voucher-versus-order best choice and exclusive scenarios. Writes nothing. The same input gives a byte-identical result and the same `input_hash` while `config_version` is unchanged. With `hints`, the near-miss hints of §8.13 (F13.11). Line offers join with their slice.',
  input: DiscountContextSchema,
  output: DiscountResultSchema,
  permissions: ['checkouts:write'],
  http: { method: 'POST', path: '/discount/evaluate' },
});

// ---------------------------------------------------------------------------------------------
// Code entry (§8.8.1, slice F13.10)

/** §8.8.1 the outcome of entering a code. */
export const ValidateCodeResultSchema = z.object({
  /** The normalized code (trimmed, inner spaces removed, upper case). */
  code: z.string(),
  /**
   * `applied`: valid and the cart meets its conditions; `inactive`: valid, attached, waiting for a
   * cart condition (`error_code` + `params` say which, §8.8.3); `rejected`: not attached;
   * `gift_card`: no voucher has the code but a usable gift card does (§8.11.3 legacy path), F15
   * attaches it as a tender (`params.requires_pin` = `true` when it has a PIN).
   */
  outcome: z.enum(['applied', 'inactive', 'rejected', 'gift_card']),
  /** A §8.8.2 code; null when applied. */
  error_code: z.string().nullable(),
  params: z.record(z.string(), z.string()),
  voucher_id: z.string().nullable(),
  voucher_code_id: z.string().nullable(),
  /** Set with outcome `gift_card`. */
  gift_card_id: z.string().nullable(),
});
export type ValidateCodeResult = z.infer<typeof ValidateCodeResultSchema>;

export const discountValidateCode = registry.define({
  name: 'discount.validate_code',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate a voucher code',
  summary:
    'Checks a code entered on a checkout (§8.8.1): normalization, attempt limits (10 per checkout and 30 per IP in 10 minutes, VOUCHER_RATE_LIMITED), then the static checks in order (status, window, channel, already applied, codes per checkout, staff only, usage limit, single-use code, assignment, login, per-customer limit, new customers, customer eligibility, budget, combination with the other codes); a static failure is `rejected`. A code no voucher has but a usable gift card of the checkout currency and channel does is `gift_card` (with `gift_card_id`). A valid code is priced with the cart and the codes in `voucher_codes` (the codes already attached): `applied`, or `inactive` with the cart condition it waits for (min spend, quantity, eligible items, delivery, combinability). Live reservations of other checkouts count; those of `checkout_id` do not. Writes nothing.',
  input: DiscountContextSchema.extend({ code: z.string().min(1).max(100) }),
  output: ValidateCodeResultSchema,
  permissions: ['checkouts:write'],
  http: { method: 'POST', path: '/discount/validate-code' },
});

// ---------------------------------------------------------------------------------------------
// F13.11 simulator (§9.x): the engine on a hypothetical cart or a real checkout, read-only, with
// the trace and the near-miss hints.

/** Before-tax totals of a simulation. */
const SimulationTotalsSchema = z.object({
  subtotal: EngineMoney,
  discounts: EngineMoney,
  shipping: EngineMoney,
  discounted_total: EngineMoney,
});

const SimulationOptions = {
  /** Evaluate at this instant (the configuration then live); default now. */
  at: z.iso.datetime({ offset: true }).optional(),
  /** Draft promotions are evaluated as live and marked `simulated_status` in the trace. */
  include_drafts: z.boolean().default(false),
};

export const DiscountSimulationSchema = DiscountResultSchema.extend({
  totals: SimulationTotalsSchema,
});
export type DiscountSimulation = z.infer<typeof DiscountSimulationSchema>;

export const discountSimulate = registry.define({
  name: 'discount.simulate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Simulate discounts',
  summary:
    'Runs the discount engine on a hypothetical cart and returns the result with the full trace (why each promotion and code applied or not) and the near-miss hints, plus before-tax totals. `at` evaluates the configuration live at another time; `include_drafts` treats draft promotions as live (marked in the trace); `promotion_ids_only` limits the candidates; `ignore_limits` skips redemption limits and budgets. Prices default to the channel listing. Writes nothing.',
  input: z.object({
    channel: z.string().min(1).max(300),
    customer_id: z.string().max(300).nullable().optional(),
    customer_email: z.string().max(320).nullable().optional(),
    /** Hypothetical customer groups (`cgr_…`). */
    customer_group_ids: z.array(z.string().max(300)).max(50).default([]),
    lines: z
      .array(
        z.object({
          variant_id: z.string().max(300),
          quantity: z.number().int().min(1).max(100_000),
          base_unit_price_override: Money.optional(),
        }),
      )
      .min(1)
      .max(500),
    shipping: z
      .object({
        country: z.string().length(2).nullable().optional(),
        method_id: z.string().max(300).nullable().optional(),
        /** The method's price; without it the simulation stops before shipping discounts. */
        price_override: Money.optional(),
      })
      .optional(),
    voucher_codes: z.array(z.string().min(1).max(100)).max(5).default([]),
    locale: Locale.optional(),
    ...SimulationOptions,
    promotion_ids_only: z.array(z.string().max(300)).max(100).default([]),
    ignore_limits: z.boolean().default(false),
  }),
  output: DiscountSimulationSchema,
  permissions: ['discounts:read'],
  http: { method: 'POST', path: '/discount/simulate' },
  toolsets: ['marketing'],
});

export const discountSimulateCheckout = registry.define({
  name: 'discount.simulate_checkout',
  surface: 'admin',
  kind: 'read_action',
  title: 'Simulate discounts for a checkout',
  summary:
    'Runs the discount engine on a real checkout (its lines at their stored base prices, codes, customer and delivery) and returns the result with the full trace and the near-miss hints, plus before-tax totals. Answers "why did this code not apply?". `at` and `include_drafts` as in `discount_simulate`. The checkout is not changed.',
  input: z.object({
    checkout_id: z.string().max(300),
    ...SimulationOptions,
  }),
  output: DiscountSimulationSchema,
  permissions: ['discounts:read', 'checkouts:read'],
  http: { method: 'POST', path: '/discount/simulate-checkout' },
  toolsets: ['marketing'],
});

export const discountExplainCheckout = registry.define({
  name: 'discount.explain_checkout',
  surface: 'admin',
  kind: 'read_action',
  title: 'Explain the discounts of a checkout',
  summary:
    'For support: why each promotion and attached code did or did not apply to a checkout, as short sentences (`explanation`) and as the structured simulation of `discount_simulate_checkout` (trace with reason codes, near-miss hints, totals). Writes nothing.',
  input: z.object({ checkout_id: z.string().max(300) }),
  output: z.object({
    explanation: z.array(z.string()),
    simulation: DiscountSimulationSchema,
  }),
  permissions: ['discounts:read', 'checkouts:read'],
  http: { method: 'POST', path: '/discount/explain-checkout' },
  toolsets: ['marketing'],
});
