import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type Predicate,
  type Promotion,
  type promotionActivate,
  type promotionArchive,
  type promotionBulkArchive,
  type promotionBulkDelete,
  type promotionBulkEnd,
  type promotionBulkPause,
  type promotionCreate,
  type promotionDelete,
  type promotionDuplicate,
  type promotionEnd,
  type promotionGet,
  type promotionList,
  type promotionPause,
  type promotionResume,
  type promotionTranslate,
  type promotionUnarchive,
  type promotionUnschedule,
  type promotionUpdate,
  type promotionValidatePredicate,
} from '@commerce/contracts';
import { omit } from './util.js';
import { enqueueRefresh } from './refresh-queue.js';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit as emitEvent,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import { checkName } from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  publicPredicate,
  validatePredicate,
  type PredicateKind,
  type PredicateNode,
} from './predicate.js';
import type { DiscountDependencies } from './ports.js';
import {
  canTransition,
  liveStatus,
  maxRulesOf,
  validateRuleForActivation,
  validateRuleShape,
  type Issue,
  type LifecycleOp,
  type RuleShape,
} from './rules.js';

// F13 §5.1 – §5.5, §7.1, §9.1 promotions (slice F13.3): CRUD with rules, channels and bundle
// groups, translations, the lifecycle state machine, duplicate and the bulk variants.

type PromotionRow = schema.PromotionRow;
type RuleRow = schema.PromotionRuleRow;
type RuleChannelRow = schema.PromotionRuleChannelRow;
type GroupRow = schema.PromotionBundleGroupRow;
type TranslationRow = schema.PromotionTranslationRow;
type CreateInput = Parameters<OperationHandler<typeof promotionCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof promotionUpdate>>[0];
type RuleInput = NonNullable<CreateInput['rules']>[number];
type PromotionInsert = typeof schema.promotion.$inferInsert;

const prmId = (id: string) => encodePublicId('prm', id);

/**
 * Emits a promotion event. Every promotion write (rules, values, status, window) queues the
 * promotion for materialization and a price cache refresh (§8.12.2, slice F13.4).
 */
async function emit(...args: Parameters<typeof emitEvent>): Promise<void> {
  await emitEvent(...args);
  if (args[1] !== 'promotion.deleted') await enqueueRefresh('promotion', [args[2]]);
}
const iso = (value: Date | null) => (value === null ? null : new Date(value).toISOString());

export const PROMOTION_CHANGE_FIELDS = [
  'name',
  'description',
  'storefront_label',
  'near_miss_template',
  'type',
  'template_key',
  'status',
  'end_reason',
  'starts_at',
  'ends_at',
  'priority',
  'is_code_gated',
  'is_exclusive',
  'combines_with_catalogue',
  'combines_with_line',
  'combines_with_order',
  'combines_with_voucher',
  'combines_with_shipping',
  'eligible_customer_group_ids',
  'excluded_customer_group_ids',
  'eligible_segment_ids',
  'eligible_loyalty_tier_ids',
  'first_order_only',
  'requires_login',
  'max_redemptions',
  'max_redemptions_per_customer',
  'max_applications_per_order',
  'budget_amounts',
  'budget_overflow',
  'exclude_discounted_items',
  'exclude_price_list_items',
  'exclude_predicate',
  'show_on_storefront',
  'near_miss_enabled',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'neq', 'in', 'nin'],
    type: ['eq', 'neq', 'in', 'nin'],
    template_key: ['eq', 'in'],
    is_code_gated: ['eq'],
    priority: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    starts_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    ends_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    redemption_count: ['eq', 'gt', 'gte', 'lt', 'lte'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    channel_id: ['eq', 'in'],
  },
  sortable: ['name', 'priority', 'starts_at', 'ends_at', 'created_at', 'redemption_count'],
  defaultSort: [{ field: 'priority', direction: 'desc' }, { field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  priority: sql`priority`,
  starts_at: sql`starts_at`,
  ends_at: sql`ends_at`,
  created_at: sql`created_at`,
  redemption_count: sql`redemption_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'prm' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  status: { expr: sql`status`, type: 'text' },
  type: { expr: sql`type`, type: 'text' },
  template_key: { expr: sql`template_key`, type: 'text' },
  is_code_gated: { expr: sql`is_code_gated`, type: 'boolean' },
  priority: { expr: sql`priority`, type: 'number' },
  starts_at: { expr: sql`starts_at`, type: 'timestamp' },
  ends_at: { expr: sql`ends_at`, type: 'timestamp' },
  redemption_count: { expr: sql`redemption_count`, type: 'number' },
  name: { expr: sql`name`, type: 'text' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** Splits a top-level `channel_id` condition off the list filter: it is a subquery, not a column. */
function takeChannelFilter(predicate: Predicate | undefined): {
  rest: Predicate | undefined;
  ids: string[];
} {
  const ids: string[] = [];
  const take = (node: Predicate): Predicate | undefined => {
    if (node.kind === 'compare' && node.path === 'channel_id') {
      if (node.op !== 'eq' && node.op !== 'in')
        throw invalid('filter.channel_id', 'operator_not_supported');
      for (const value of Array.isArray(node.value) ? node.value : [node.value]) {
        const id = decodePublicId('chn', String(value));
        if (id === undefined) throw invalid('filter.channel_id', 'invalid_id');
        ids.push(id);
      }
      return undefined;
    }
    if (node.kind === 'and') {
      const kept = node.items.map(take).filter((item): item is Predicate => item !== undefined);
      return kept.length === 0 ? undefined : { kind: 'and', items: kept };
    }
    if (JSON.stringify(node).includes('"path":"channel_id"')) {
      throw invalid('filter', 'relation_filter_must_be_top_level');
    }
    return node;
  };
  return { rest: predicate === undefined ? undefined : take(predicate), ids };
}

function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505')
      return new ApiError({ code: 'UNIQUE', field });
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export function promotionSourceHash(row: {
  name: string;
  description: unknown;
  storefront_label: string | null;
  near_miss_template: string | null;
}): string {
  return JSON.stringify([row.name, row.description, row.storefront_label, row.near_miss_template]);
}

// ---------------------------------------------------------------------------------------------
// Lookup and presentation

/** `prm_…` or `ext:<external_reference>` → the row (NOT_FOUND otherwise). */
export async function findPromotion(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<PromotionRow> {
  let where;
  if (ref.startsWith('ext:')) where = eq(schema.promotion.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('prm', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.promotion.id, id);
  }
  const query = db
    .select()
    .from(schema.promotion)
    .where(and(eq(schema.promotion.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

const inList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const encodeAll = (prefix: string, ids: readonly string[]) =>
  ids.map((id) => encodePublicId(prefix, id));

function presentRule(
  rule: RuleRow,
  channels: RuleChannelRow[],
  groups: GroupRow[],
): Promotion['rules'][number] {
  return {
    id: encodePublicId('prr', rule.id),
    name: rule.name,
    sort_order: rule.sort_order,
    catalogue_predicate: rule.catalogue_predicate
      ? (publicPredicate(rule.catalogue_predicate, 'catalogue') as Record<string, unknown>)
      : null,
    order_predicate: rule.order_predicate
      ? (publicPredicate(rule.order_predicate, 'order') as Record<string, unknown>)
      : null,
    reward_type: rule.reward_type,
    reward_value_type: rule.reward_value_type,
    reward_value: rule.reward_value === null ? null : Number(rule.reward_value),
    tier_basis: rule.tier_basis,
    tier_mode: rule.tier_mode,
    bundle_reward_mode: rule.bundle_reward_mode,
    repeat: rule.repeat,
    unit_selection: rule.unit_selection,
    reward_unit_selection: rule.reward_unit_selection,
    gift_variant_ids: encodeAll('var', rule.gift_variant_ids),
    gift_quantity: rule.gift_quantity,
    gift_selection: rule.gift_selection,
    shipping_method_ids: encodeAll('shm', rule.shipping_method_ids),
    shipping_country_codes: rule.shipping_country_codes,
    channels: channels.map((channel) => ({
      channel_id: encodePublicId('chn', channel.channel_id),
      currency: channel.currency,
      reward_value: channel.reward_value,
      max_discount_amount: channel.max_discount_amount,
      tiers: (channel.tiers as Promotion['rules'][number]['channels'][number]['tiers']) ?? null,
      bundle_price_amount: channel.bundle_price_amount,
    })),
    groups: groups.map((group) => ({
      id: encodePublicId('bgr', group.id),
      label: group.label,
      role: group.role,
      selector: publicPredicate(group.selector, 'catalogue') as Record<string, unknown>,
      quantity: group.quantity,
      reward_value_override:
        group.reward_value_override === null ? null : Number(group.reward_value_override),
      sort_order: group.sort_order,
    })),
  };
}

export async function presentPromotions(rows: readonly PromotionRow[]): Promise<Promotion[]> {
  if (rows.length === 0) return [];
  const ids = inList(rows.map((row) => row.id));
  const rules = await db
    .select()
    .from(schema.promotionRule)
    .where(sql`${schema.promotionRule.promotion_id} in (${ids})`)
    .orderBy(schema.promotionRule.sort_order, schema.promotionRule.created_at);
  const ruleIds = rules.map((rule) => rule.id);
  const channels =
    ruleIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotionRuleChannel)
          .where(sql`${schema.promotionRuleChannel.promotion_rule_id} in (${inList(ruleIds)})`)
          .orderBy(schema.promotionRuleChannel.created_at);
  const groups =
    ruleIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.promotionBundleGroup)
          .where(sql`${schema.promotionBundleGroup.promotion_rule_id} in (${inList(ruleIds)})`)
          .orderBy(schema.promotionBundleGroup.sort_order, schema.promotionBundleGroup.created_at);
  const translations = await db
    .select()
    .from(schema.promotionTranslation)
    .where(sql`${schema.promotionTranslation.promotion_id} in (${ids})`)
    .orderBy(schema.promotionTranslation.locale);
  const group = <T extends object>(items: T[], key: (item: T) => string) => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const list = map.get(key(item)) ?? [];
      list.push(item);
      map.set(key(item), list);
    }
    return map;
  };
  const rulesOf = group(rules, (rule) => rule.promotion_id);
  const channelsOf = group(channels, (channel) => channel.promotion_rule_id);
  const groupsOf = group(groups, (g) => g.promotion_rule_id);
  const translationsOf = group(translations, (t) => t.promotion_id);
  const now = new Date();
  return rows.map((row) => {
    const own = rulesOf.get(row.id) ?? [];
    const channelIds = [
      ...new Set(own.flatMap((rule) => (channelsOf.get(rule.id) ?? []).map((c) => c.channel_id))),
    ];
    const hash = promotionSourceHash(row);
    return {
      id: prmId(row.id),
      name: row.name,
      description: row.description,
      storefront_label: row.storefront_label,
      near_miss_template: row.near_miss_template,
      type: row.type,
      template_key: row.template_key,
      status: row.status,
      live_status: liveStatus(row, now),
      end_reason: row.end_reason,
      starts_at: iso(row.starts_at),
      ends_at: iso(row.ends_at),
      started_at: iso(row.started_at),
      ended_at: iso(row.ended_at),
      archived_at: iso(row.archived_at),
      priority: row.priority,
      is_code_gated: row.is_code_gated,
      is_exclusive: row.is_exclusive,
      combines_with_catalogue: row.combines_with_catalogue,
      combines_with_line: row.combines_with_line,
      combines_with_order: row.combines_with_order,
      combines_with_voucher: row.combines_with_voucher,
      combines_with_shipping: row.combines_with_shipping,
      eligible_customer_group_ids: encodeAll('cgr', row.eligible_customer_group_ids),
      excluded_customer_group_ids: encodeAll('cgr', row.excluded_customer_group_ids),
      eligible_segment_ids: encodeAll('seg', row.eligible_segment_ids),
      eligible_loyalty_tier_ids: encodeAll('ltr', row.eligible_loyalty_tier_ids),
      first_order_only: row.first_order_only,
      requires_login: row.requires_login,
      max_redemptions: row.max_redemptions,
      max_redemptions_per_customer: row.max_redemptions_per_customer,
      max_applications_per_order: row.max_applications_per_order,
      budget_amounts: mapKeys(row.budget_amounts),
      budget_overflow: row.budget_overflow,
      redemption_count: row.redemption_count,
      discount_totals: mapKeys(row.discount_totals),
      exclude_discounted_items: row.exclude_discounted_items,
      exclude_price_list_items: row.exclude_price_list_items,
      exclude_predicate: row.exclude_predicate
        ? (publicPredicate(row.exclude_predicate, 'catalogue') as Record<string, unknown>)
        : null,
      show_on_storefront: row.show_on_storefront,
      near_miss_enabled: row.near_miss_enabled,
      external_reference: row.external_reference,
      rules: own.map((rule) =>
        presentRule(rule, channelsOf.get(rule.id) ?? [], groupsOf.get(rule.id) ?? []),
      ),
      translations: (translationsOf.get(row.id) ?? []).map((t: TranslationRow) => ({
        locale: t.locale,
        name: t.name,
        description: t.description,
        storefront_label: t.storefront_label,
        near_miss_template: t.near_miss_template,
        group_labels: Object.fromEntries(
          Object.entries(t.group_labels).map(([key, value]) => [
            /^[0-9a-f-]{36}$/.test(key) ? encodePublicId('bgr', key) : key,
            value,
          ]),
        ),
        translated_by: t.translated_by,
        status: t.status,
        is_outdated: t.source_hash !== hash,
      })),
      channel_ids: channelIds.map((id) => encodePublicId('chn', id)),
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
}

/** Stored channel ids are raw uuids; the API shows them prefixed. */
function mapKeys(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(map).map(([key, value]) => [
      /^[0-9a-f-]{36}$/.test(key) ? encodePublicId('chn', key) : key,
      value,
    ]),
  );
}

// ---------------------------------------------------------------------------------------------
// Handlers

type Loose<T> = { [K in keyof T]?: T[K] | undefined };

export function promotionHandlers(deps: DiscountDependencies) {
  const present = async (row: PromotionRow) => (await presentPromotions([row]))[0] as Promotion;

  async function taken(environmentId: string, reference: string, ignoreId?: string) {
    const rows =
      await db.execute(sql`select 1 from promotion where environment_id = ${environmentId}
      and external_reference = ${reference} ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  const decodeIds = (prefix: string, values: readonly string[], field: string): string[] =>
    values.map((value, index) => {
      const id = decodePublicId(prefix, value);
      if (id === undefined) throw invalid(`${field}[${String(index)}]`, 'invalid_id');
      return id;
    });

  async function checkChannels(rawIds: readonly string[], field: string) {
    const found = await deps.references.channels([...new Set(rawIds)]);
    const byId = new Map(found.map((channel) => [channel.id, channel]));
    for (const id of rawIds) {
      if (!byId.has(id)) throw invalid(field, 'channel_not_found');
    }
    return byId;
  }

  /** Normalises one predicate (ids → uuids), checks that the ids it names exist. */
  async function normalizePredicate(
    value: unknown,
    kind: PredicateKind,
    field: string,
    channels: { id: string; currency: string }[] = [],
  ): Promise<PredicateNode> {
    const result = validatePredicate(value, { kind, fieldPath: field, channels });
    if (!result.valid || result.normalized === null) {
      const first = result.errors[0];
      throw invalid(first?.path ?? field, first?.reason ?? 'invalid_predicate', {
        issues: result.errors,
        ...(first?.limit === undefined ? {} : { limit: first.limit }),
      });
    }
    for (const [prefix, ids] of Object.entries(result.referenced)) {
      const missing = await deps.references.missing(prefix, ids);
      if (missing.length > 0) {
        throw invalid(field, 'unknown_ids', {
          missing_ids: missing.map((id) => encodePublicId(prefix, id)),
        });
      }
    }
    return result.normalized;
  }

  /** The scalar columns an input sets, validated (§5.1). */
  async function fieldColumns(
    input: Loose<Omit<CreateInput & UpdateInput, 'rules'>>,
    current: PromotionRow | undefined,
    environmentId: string,
  ): Promise<Partial<PromotionInsert>> {
    const out: Partial<PromotionInsert> = {};
    if (input.name !== undefined) out.name = checkName(input.name);
    if (input.description !== undefined) out.description = input.description;
    if (input.storefront_label !== undefined) out.storefront_label = input.storefront_label;
    if (input.near_miss_template !== undefined) out.near_miss_template = input.near_miss_template;
    if (input.template_key !== undefined) out.template_key = input.template_key;
    if (input.starts_at !== undefined)
      out.starts_at = input.starts_at === null ? null : new Date(input.starts_at);
    if (input.ends_at !== undefined)
      out.ends_at = input.ends_at === null ? null : new Date(input.ends_at);
    const starts = out.starts_at === undefined ? (current?.starts_at ?? null) : out.starts_at;
    const ends = out.ends_at === undefined ? (current?.ends_at ?? null) : out.ends_at;
    if (starts !== null && ends !== null && ends.getTime() <= starts.getTime()) {
      throw invalid('ends_at', 'must_be_after_starts_at');
    }
    for (const key of [
      'priority',
      'is_code_gated',
      'is_exclusive',
      'combines_with_catalogue',
      'combines_with_line',
      'combines_with_order',
      'combines_with_voucher',
      'combines_with_shipping',
      'first_order_only',
      'requires_login',
      'max_redemptions',
      'max_redemptions_per_customer',
      'max_applications_per_order',
      'budget_overflow',
      'exclude_discounted_items',
      'exclude_price_list_items',
      'show_on_storefront',
      'near_miss_enabled',
      'metadata',
      'private_metadata',
    ] as const) {
      const value = input[key];
      if (value !== undefined) (out as Record<string, unknown>)[key] = value;
    }
    if (input.eligible_customer_group_ids !== undefined) {
      out.eligible_customer_group_ids = decodeIds(
        'cgr',
        input.eligible_customer_group_ids,
        'eligible_customer_group_ids',
      );
    }
    if (input.excluded_customer_group_ids !== undefined) {
      out.excluded_customer_group_ids = decodeIds(
        'cgr',
        input.excluded_customer_group_ids,
        'excluded_customer_group_ids',
      );
    }
    if (input.eligible_segment_ids !== undefined) {
      out.eligible_segment_ids = decodeIds(
        'seg',
        input.eligible_segment_ids,
        'eligible_segment_ids',
      );
    }
    if (input.eligible_loyalty_tier_ids !== undefined) {
      out.eligible_loyalty_tier_ids = decodeIds(
        'ltr',
        input.eligible_loyalty_tier_ids,
        'eligible_loyalty_tier_ids',
      );
    }
    // Segment and tier offers need an identified customer (BR-F13-23).
    const segments = out.eligible_segment_ids ?? current?.eligible_segment_ids ?? [];
    const tiers = out.eligible_loyalty_tier_ids ?? current?.eligible_loyalty_tier_ids ?? [];
    if (segments.length > 0 || tiers.length > 0) out.requires_login = true;
    if (input.budget_amounts !== undefined) {
      const rawKeys = Object.keys(input.budget_amounts).map((key) => {
        const id = decodePublicId('chn', key);
        if (id === undefined) throw invalid('budget_amounts', 'invalid_channel_id');
        return id;
      });
      await checkChannels(rawKeys, 'budget_amounts');
      out.budget_amounts = Object.fromEntries(
        Object.entries(input.budget_amounts).map(([key, value]) => [
          decodePublicId('chn', key) as string,
          value,
        ]),
      );
    }
    if (input.exclude_predicate !== undefined) {
      out.exclude_predicate =
        input.exclude_predicate === null
          ? null
          : await normalizePredicate(input.exclude_predicate, 'catalogue', 'exclude_predicate');
    }
    if (input.external_reference !== undefined) {
      const reference =
        input.external_reference === null ? null : input.external_reference.trim() || null;
      if (
        reference !== null &&
        reference !== current?.external_reference &&
        (await taken(environmentId, reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = reference;
    }
    return out;
  }

  // ----- rules ---------------------------------------------------------------------------------

  type PreparedRule = {
    id: string | undefined;
    columns: Omit<
      typeof schema.promotionRule.$inferInsert,
      'id' | 'promotion_id' | 'environment_id'
    >;
    channels: Omit<
      typeof schema.promotionRuleChannel.$inferInsert,
      'promotion_rule_id' | 'environment_id'
    >[];
    groups: {
      id: string | undefined;
      row: Omit<
        typeof schema.promotionBundleGroup.$inferInsert,
        'id' | 'promotion_rule_id' | 'environment_id'
      >;
    }[];
  };

  async function prepareRule(
    type: schema.PromotionType,
    rule: RuleInput,
    index: number,
    existingIds: ReadonlySet<string>,
  ): Promise<PreparedRule> {
    const path = `rules[${String(index)}]`;
    let id: string | undefined;
    if (rule.id !== undefined) {
      id = decodePublicId('prr', rule.id);
      if (id === undefined || !existingIds.has(id)) throw invalid(`${path}.id`, 'unknown_rule');
    }
    const channelRows = rule.channels;
    const rawChannels = channelRows.map((channel, at) => {
      const raw = decodePublicId('chn', channel.channel_id);
      if (raw === undefined)
        throw invalid(`${path}.channels[${String(at)}].channel_id`, 'invalid_id');
      return raw;
    });
    const byId = await checkChannels(rawChannels, `${path}.channels`);
    const channelRefs = rawChannels.map((raw) => byId.get(raw) as { id: string; currency: string });

    const catalogue =
      rule.catalogue_predicate === undefined || rule.catalogue_predicate === null
        ? null
        : await normalizePredicate(
            rule.catalogue_predicate,
            'catalogue',
            `${path}.catalogue_predicate`,
            channelRefs,
          );
    const order =
      rule.order_predicate === undefined || rule.order_predicate === null
        ? null
        : await normalizePredicate(
            rule.order_predicate,
            'order',
            `${path}.order_predicate`,
            channelRefs,
          );
    const giftVariants = decodeIds('var', rule.gift_variant_ids ?? [], `${path}.gift_variant_ids`);
    const missingGifts = await deps.references.missing('var', giftVariants);
    if (missingGifts.length > 0) {
      throw invalid(`${path}.gift_variant_ids`, 'unknown_ids', {
        missing_ids: missingGifts.map((variant) => encodePublicId('var', variant)),
      });
    }
    const shippingMethods = decodeIds(
      'shm',
      rule.shipping_method_ids ?? [],
      `${path}.shipping_method_ids`,
    );
    const groups: PreparedRule['groups'] = [];
    for (const [at, group] of rule.groups.entries()) {
      let groupId: string | undefined;
      if (group.id !== undefined) {
        groupId = decodePublicId('bgr', group.id);
        if (groupId === undefined) throw invalid(`${path}.groups[${String(at)}].id`, 'invalid_id');
      }
      groups.push({
        id: groupId,
        row: {
          label: group.label.trim(),
          role: group.role,
          selector: await normalizePredicate(
            group.selector,
            'catalogue',
            `${path}.groups[${String(at)}].selector`,
            channelRefs,
          ),
          quantity: group.quantity,
          reward_value_override:
            group.reward_value_override === undefined || group.reward_value_override === null
              ? null
              : String(group.reward_value_override),
          sort_order: group.sort_order ?? at,
        },
      });
    }
    const bundleMode =
      rule.bundle_reward_mode ?? (type === 'bundle' || type === 'buy_x_get_y' ? 'per_item' : null);
    const shape: RuleShape = {
      reward_type: rule.reward_type,
      reward_value_type: rule.reward_value_type ?? null,
      reward_value: rule.reward_value ?? null,
      tier_basis: rule.tier_basis ?? null,
      bundle_reward_mode: bundleMode,
      has_catalogue_predicate: catalogue !== null,
      has_order_predicate: order !== null,
      gift_variant_count: giftVariants.length,
      groups: groups.map((group) => ({
        role: group.row.role as 'qualifier' | 'reward' | 'both',
        reward_value_override:
          group.row.reward_value_override === null ? null : Number(group.row.reward_value_override),
      })),
      channels: channelRows.map((channel, at) => ({
        channel_id: rawChannels[at] as string,
        reward_value: channel.reward_value ?? null,
        tiers: channel.tiers ?? null,
        bundle_price_amount: channel.bundle_price_amount ?? null,
      })),
    };
    const issues = validateRuleShape(type, shape, path);
    if (issues.length > 0) {
      const first = issues[0] as Issue;
      throw invalid(first.field, first.reason, { issues });
    }
    for (const [at, channel] of channelRows.entries()) {
      for (const [tierAt, tier] of (channel.tiers ?? []).entries()) {
        const threshold = Number(tier.threshold);
        if (!Number.isFinite(threshold) || threshold <= 0) {
          throw invalid(
            `${path}.channels[${String(at)}].tiers[${String(tierAt)}].threshold`,
            'invalid_threshold',
          );
        }
      }
    }
    return {
      id,
      columns: {
        name: rule.name ?? null,
        sort_order: rule.sort_order ?? index,
        catalogue_predicate: catalogue,
        order_predicate: order,
        reward_type: rule.reward_type,
        reward_value_type: rule.reward_value_type ?? null,
        reward_value:
          rule.reward_value === undefined || rule.reward_value === null
            ? null
            : String(rule.reward_value),
        tier_basis: rule.tier_basis ?? null,
        tier_mode: rule.tier_basis === 'quantity' ? (rule.tier_mode ?? 'all_units') : null,
        bundle_reward_mode: bundleMode,
        repeat: rule.repeat ?? true,
        unit_selection: rule.unit_selection ?? 'most_expensive_first',
        reward_unit_selection: rule.reward_unit_selection ?? 'cheapest_first',
        gift_variant_ids: giftVariants,
        gift_quantity: rule.gift_quantity ?? 1,
        gift_selection: rule.gift_selection ?? 'first_available',
        shipping_method_ids: shippingMethods,
        shipping_country_codes: (rule.shipping_country_codes ?? []).map((code) =>
          code.toUpperCase(),
        ),
      },
      channels: channelRows.map((channel, at) => ({
        channel_id: rawChannels[at] as string,
        currency: (channelRefs[at] as { currency: string }).currency,
        reward_value: channel.reward_value ?? null,
        max_discount_amount: channel.max_discount_amount ?? null,
        tiers: (channel.tiers as Record<string, unknown>[] | null | undefined) ?? null,
        bundle_price_amount: channel.bundle_price_amount ?? null,
      })),
      groups,
    };
  }

  /** Writes the prepared rules; returns the rule ids that were created, updated and deleted. */
  async function writeRules(
    promotion: PromotionRow,
    prepared: PreparedRule[],
    mode: 'merge' | 'replace',
    context: OperationContext,
  ): Promise<{ created: RuleRow[]; updated: RuleRow[]; deleted: RuleRow[] }> {
    const environmentId = promotion.environment_id;
    const existing = await db
      .select()
      .from(schema.promotionRule)
      .where(eq(schema.promotionRule.promotion_id, promotion.id));
    const created: RuleRow[] = [];
    const updated: RuleRow[] = [];
    const deleted: RuleRow[] = [];
    const kept = new Set<string>();
    for (const rule of prepared) {
      let row: RuleRow | undefined;
      if (rule.id === undefined) {
        [row] = await db
          .insert(schema.promotionRule)
          .values({
            ...rule.columns,
            id: newId(),
            environment_id: environmentId,
            promotion_id: promotion.id,
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
            ...actorColumns(context),
          })
          .returning();
        if (row) created.push(row);
      } else {
        kept.add(rule.id);
        const before = existing.find((item) => item.id === rule.id);
        [row] = await db
          .update(schema.promotionRule)
          .set({
            ...rule.columns,
            version: sql`${schema.promotionRule.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.promotionRule.id, rule.id))
          .returning();
        if (row && before) updated.push(row);
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      // Channels and groups of a rule are sent whole: the rows are replaced by what is given.
      const channelIds = rule.channels.map((channel) => channel.channel_id);
      await db
        .delete(schema.promotionRuleChannel)
        .where(
          and(
            eq(schema.promotionRuleChannel.promotion_rule_id, row.id),
            channelIds.length === 0
              ? sql`true`
              : sql`${schema.promotionRuleChannel.channel_id} not in (${inList(channelIds)})`,
          ),
        );
      for (const channel of rule.channels) {
        await db
          .insert(schema.promotionRuleChannel)
          .values({ ...channel, environment_id: environmentId, promotion_rule_id: row.id })
          .onConflictDoUpdate({
            target: [
              schema.promotionRuleChannel.promotion_rule_id,
              schema.promotionRuleChannel.channel_id,
            ],
            set: { ...channel, updated_at: new Date() },
          });
      }
      const existingGroups = await db
        .select()
        .from(schema.promotionBundleGroup)
        .where(eq(schema.promotionBundleGroup.promotion_rule_id, row.id));
      const keptGroups = new Set<string>();
      for (const group of rule.groups) {
        if (group.id !== undefined && existingGroups.some((item) => item.id === group.id)) {
          keptGroups.add(group.id);
          await db
            .update(schema.promotionBundleGroup)
            .set({ ...group.row, updated_at: new Date() })
            .where(eq(schema.promotionBundleGroup.id, group.id));
        } else {
          const id = newId();
          keptGroups.add(id);
          await db
            .insert(schema.promotionBundleGroup)
            .values({ ...group.row, id, environment_id: environmentId, promotion_rule_id: row.id });
        }
      }
      for (const old of existingGroups) {
        if (!keptGroups.has(old.id)) {
          await db
            .delete(schema.promotionBundleGroup)
            .where(eq(schema.promotionBundleGroup.id, old.id));
        }
      }
    }
    if (mode === 'replace') {
      for (const old of existing) {
        if (!kept.has(old.id)) {
          await db.delete(schema.promotionRule).where(eq(schema.promotionRule.id, old.id));
          deleted.push(old);
        }
      }
    }
    return { created, updated, deleted };
  }

  async function ruleEvents(
    context: OperationContext,
    promotion: PromotionRow,
    changed: { created: RuleRow[]; updated: RuleRow[]; deleted: RuleRow[] },
  ) {
    const body = (rule: RuleRow) => {
      const rest = omit(presentRule(rule, [], []), 'channels', 'groups');
      return { promotion_id: prmId(promotion.id), rule: rest };
    };
    for (const rule of changed.created)
      await emit(context, 'promotion.rule.created', promotion.id, body(rule));
    for (const rule of changed.updated)
      await emit(context, 'promotion.rule.updated', promotion.id, body(rule));
    for (const rule of changed.deleted)
      await emit(context, 'promotion.rule.deleted', promotion.id, body(rule));
  }

  async function loadShapes(promotionId: string): Promise<{ rule: RuleRow; shape: RuleShape }[]> {
    const rules = await db
      .select()
      .from(schema.promotionRule)
      .where(eq(schema.promotionRule.promotion_id, promotionId))
      .orderBy(schema.promotionRule.sort_order);
    const out: { rule: RuleRow; shape: RuleShape }[] = [];
    for (const rule of rules) {
      const channels = await db
        .select()
        .from(schema.promotionRuleChannel)
        .where(eq(schema.promotionRuleChannel.promotion_rule_id, rule.id));
      const groups = await db
        .select()
        .from(schema.promotionBundleGroup)
        .where(eq(schema.promotionBundleGroup.promotion_rule_id, rule.id));
      out.push({
        rule,
        shape: {
          reward_type: rule.reward_type,
          reward_value_type: rule.reward_value_type,
          reward_value: rule.reward_value === null ? null : Number(rule.reward_value),
          tier_basis: rule.tier_basis,
          bundle_reward_mode: rule.bundle_reward_mode,
          has_catalogue_predicate: rule.catalogue_predicate !== null,
          has_order_predicate: rule.order_predicate !== null,
          gift_variant_count: rule.gift_variant_ids.length,
          groups: groups.map((group) => ({
            role: group.role,
            reward_value_override:
              group.reward_value_override === null ? null : Number(group.reward_value_override),
          })),
          channels: channels.map((channel) => ({
            channel_id: channel.channel_id,
            reward_value: channel.reward_value,
            tiers: channel.tiers as RuleShape['channels'][number]['tiers'],
            bundle_price_amount: channel.bundle_price_amount,
          })),
        },
      });
    }
    return out;
  }

  /** BR-F13-07: everything activation needs; throws INVALID with the full list in `details.issues`. */
  async function assertActivatable(row: PromotionRow, at: Date) {
    const issues: Issue[] = [];
    const loaded = await loadShapes(row.id);
    if (loaded.length === 0) issues.push({ field: 'rules', reason: 'at_least_one_rule' });
    for (const [index, { shape }] of loaded.entries()) {
      issues.push(...validateRuleShape(row.type, shape, `rules[${String(index)}]`));
      issues.push(...validateRuleForActivation(row.type, shape, `rules[${String(index)}]`));
    }
    if (row.ends_at !== null && row.ends_at.getTime() <= at.getTime()) {
      issues.push({ field: 'ends_at', reason: 'must_be_in_the_future' });
    }
    if (issues.length > 0) {
      throw new ApiError({
        code: 'INVALID',
        field: issues[0]?.field ?? 'rules',
        details: { reason: issues[0]?.reason, issues },
      });
    }
  }

  // ----- events --------------------------------------------------------------------------------

  const snapshotOf = async (row: PromotionRow) => {
    return omit(await present(row), 'private_metadata');
  };

  async function updateRow(
    current: PromotionRow,
    changes: Partial<PromotionInsert>,
    context: OperationContext,
    operation: string,
    options: { events?: 'updated' | string[]; extra?: Record<string, [unknown, unknown]> } = {},
  ): Promise<PromotionRow> {
    let updated: PromotionRow | undefined;
    try {
      [updated] = await db
        .update(schema.promotion)
        .set({
          ...changes,
          version: sql`${schema.promotion.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.promotion.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'external_reference');
    }
    if (!updated) throw notFound();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'promotion', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const diff = { ...diffFields(current, updated, PROMOTION_CHANGE_FIELDS), ...options.extra };
    const events = options.events ?? 'updated';
    if (events === 'updated') {
      if (Object.keys(diff).length > 0) {
        await emit(context, 'promotion.updated', updated.id, await snapshotOf(updated), diff);
      }
    }
    return updated;
  }

  /** Emits the events of a status change (§7.1 table). */
  async function emitTransition(
    context: OperationContext,
    row: PromotionRow,
    types: readonly string[],
    extra: { end_reason?: string } = {},
  ) {
    const snapshot = await snapshotOf(row);
    const channelIds = snapshot.channel_ids;
    for (const type of types) {
      if (type === 'promotion.started') {
        await emit(context, type, row.id, {
          promotion: snapshot,
          channel_ids: channelIds,
          type: row.type,
        });
      } else if (type === 'promotion.ended') {
        await emit(context, type, row.id, {
          promotion: snapshot,
          end_reason: extra.end_reason ?? row.end_reason ?? 'manual',
          channel_ids: channelIds,
        });
      } else {
        await emit(context, type, row.id, snapshot);
      }
    }
  }

  // ----- lifecycle -----------------------------------------------------------------------------

  async function transition(
    op: LifecycleOp,
    ref: string,
    expectedVersion: number | undefined,
    context: OperationContext,
  ): Promise<Promotion> {
    const environment = environmentOf(context);
    const current = await findPromotion(environment.id, ref, { lock: true, field: 'id' });
    if (expectedVersion !== undefined) assertExpectedVersion(current.version, expectedVersion);
    if (!canTransition(op, current.status)) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: current.status, operation: op },
      });
    }
    const now = new Date();
    let changes: Partial<PromotionInsert> = {};
    let events: string[] = [];
    switch (op) {
      case 'activate': {
        await assertActivatable(current, now);
        const startsLater =
          current.starts_at !== null && current.starts_at.getTime() > now.getTime();
        if (startsLater) {
          changes = { status: 'scheduled' };
          events = ['promotion.activated'];
        } else {
          changes = { status: 'active', started_at: now, end_reason: null, ended_at: null };
          events = ['promotion.activated', 'promotion.started'];
        }
        break;
      }
      case 'unschedule':
        changes = { status: 'draft' };
        events = [];
        break;
      case 'pause':
        changes = { status: 'paused' };
        events = ['promotion.paused'];
        break;
      case 'resume': {
        if (current.ends_at !== null && current.ends_at.getTime() <= now.getTime()) {
          throw invalid('ends_at', 'must_be_in_the_future');
        }
        if (current.status === 'ended') {
          if (
            current.max_redemptions !== null &&
            current.redemption_count >= current.max_redemptions
          ) {
            throw invalid('max_redemptions', 'limit_reached');
          }
          for (const [channel, limit] of Object.entries(current.budget_amounts)) {
            if (Number(current.discount_totals[channel] ?? 0) >= Number(limit)) {
              throw invalid('budget_amounts', 'budget_exhausted');
            }
          }
          changes = {
            status: 'active',
            end_reason: null,
            ended_at: null,
            started_at: current.started_at ?? now,
          };
          events = ['promotion.resumed', 'promotion.started'];
        } else {
          changes = { status: 'active', started_at: current.started_at ?? now };
          events = ['promotion.resumed'];
        }
        break;
      }
      case 'end':
        changes = { status: 'ended', end_reason: 'manual', ended_at: now };
        events = ['promotion.ended'];
        break;
      case 'archive':
        changes = { status: 'archived', archived_at: now };
        events = ['promotion.archived'];
        break;
      case 'unarchive':
        changes = { status: 'draft', archived_at: null };
        events = [];
        break;
    }
    const updated = await updateRow(current, changes, context, `promotion.${op}`, { events: [] });
    if (events.length > 0) await emitTransition(context, updated, events);
    else
      await emit(
        context,
        'promotion.updated',
        updated.id,
        await snapshotOf(updated),
        diffFields(current, updated, ['status']),
      );
    return present(updated);
  }

  async function deleteOne(row: PromotionRow, context: OperationContext) {
    const blockers: { type: string; count?: number }[] = [];
    const redemptions = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from promotion_redemption where promotion_id = ${row.id}`,
    );
    const used = Number(redemptions.rows[0]?.n ?? 0);
    if (row.redemption_count > 0 || used > 0)
      blockers.push({ type: 'redemption', count: Math.max(used, row.redemption_count) });
    const vouchers = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from voucher where promotion_id = ${row.id}`,
    );
    if (Number(vouchers.rows[0]?.n ?? 0) > 0)
      blockers.push({ type: 'voucher', count: Number(vouchers.rows[0]?.n) });
    if (await deps.references.hasOrderDiscounts(row.id)) blockers.push({ type: 'order_discount' });
    if (blockers.length > 0) throw new ApiError({ code: 'DEPENDENCY', details: { blockers } });
    // The matched variants go with the promotion: their cached prices are refreshed (§8.12.3).
    const matched = await db.execute<{ variant_id: string }>(
      sql`select distinct variant_id from promotion_rule_variant where promotion_id = ${row.id}`,
    );
    await enqueueRefresh(
      'variant',
      matched.rows.map((entry) => entry.variant_id),
    );
    await db.delete(schema.promotion).where(eq(schema.promotion.id, row.id));
    await writeAudit(deps.audit, context, {
      operation: 'promotion.delete',
      action: 'delete',
      resource: { type: 'promotion', id: row.id, display: row.name },
      before: row,
    });
    await emit(context, 'promotion.deleted', row.id, {
      id: prmId(row.id),
      name: row.name,
      external_reference: row.external_reference,
    });
  }

  async function writeTranslation(
    environmentId: string,
    row: PromotionRow,
    input: {
      locale: string;
      name?: string | null | undefined;
      description?: Record<string, unknown> | null | undefined;
      storefront_label?: string | null | undefined;
      near_miss_template?: string | null | undefined;
      group_labels?: Record<string, string> | undefined;
      translated_by?: 'human' | 'machine' | undefined;
      status?: 'draft' | 'published' | undefined;
    },
    field = '',
  ) {
    if (!(await deps.locales.isTranslatable(input.locale)))
      throw invalid(`${field}locale`, 'locale_not_enabled');
    const values: Partial<typeof schema.promotionTranslation.$inferInsert> = {};
    if (input.name !== undefined)
      values.name = input.name === null ? null : checkName(input.name, `${field}name`);
    if (input.description !== undefined) values.description = input.description;
    if (input.storefront_label !== undefined) values.storefront_label = input.storefront_label;
    if (input.near_miss_template !== undefined)
      values.near_miss_template = input.near_miss_template;
    if (input.group_labels !== undefined) {
      values.group_labels = Object.fromEntries(
        Object.entries(input.group_labels).map(([key, value]) => [
          decodePublicId('bgr', key) ?? key,
          value,
        ]),
      );
    }
    const written = {
      ...values,
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.translated_by === undefined ? {} : { translated_by: input.translated_by }),
      source_hash: promotionSourceHash(row),
      updated_at: new Date(),
    };
    await db
      .insert(schema.promotionTranslation)
      .values({
        environment_id: environmentId,
        promotion_id: row.id,
        locale: input.locale,
        ...written,
      })
      .onConflictDoUpdate({
        target: [schema.promotionTranslation.promotion_id, schema.promotionTranslation.locale],
        set: written,
      });
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<PromotionRow> {
    const environment = environmentOf(context);
    if (input.activate === true && !context.principal.permissions.has('discounts:publish')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['discounts:publish'] },
      });
    }
    const name = checkName(input.name);
    const fields = await fieldColumns(input, undefined, environment.id);
    if (input.rules.length > maxRulesOf(input.type)) {
      throw invalid('rules', 'too_many_rules', { limit: maxRulesOf(input.type) });
    }
    const prepared: PreparedRule[] = [];
    for (const [index, rule] of input.rules.entries()) {
      if (rule.id !== undefined) throw invalid(`rules[${String(index)}].id`, 'unknown_rule');
      prepared.push(await prepareRule(input.type, rule, index, new Set()));
    }
    let row: PromotionRow | undefined;
    try {
      [row] = await db
        .insert(schema.promotion)
        .values({
          ...fields,
          id: newId(),
          environment_id: environment.id,
          name,
          type: input.type,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'external_reference');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const changed = await writeRules(row, prepared, 'merge', context);
    const seen = new Set<string>();
    for (const [index, translation] of (input.translations ?? []).entries()) {
      const field = `translations[${String(index)}].`;
      if (seen.has(translation.locale)) throw invalid(`${field}locale`, 'duplicate');
      seen.add(translation.locale);
      await writeTranslation(environment.id, row, translation, field);
    }
    await writeAudit(deps.audit, context, {
      operation: 'promotion.create',
      action: 'create',
      resource: { type: 'promotion', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'promotion.created', row.id, await snapshotOf(row));
    await ruleEvents(context, row, changed);
    return row;
  }

  type TransitionInput = { id: string; expected_version?: number | undefined };
  const lifecycle =
    (op: LifecycleOp) =>
    async (input: TransitionInput, context: OperationContext): Promise<Promotion> =>
      transition(op, input.id, input.expected_version, context);

  async function bulk(
    refs: readonly string[],
    context: OperationContext,
    run: (ref: string) => Promise<unknown>,
  ) {
    const results: { id: string; ok: boolean; error?: { code: string } }[] = [];
    for (const ref of refs) {
      try {
        await run(ref);
        results.push({ id: ref, ok: true });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        results.push({ id: ref, ok: false, error: { code: error.items[0]?.code ?? 'INTERNAL' } });
      }
    }
    return { results };
  }

  return {
    create: (async (input, context) => {
      const row = await createOne(input, context);
      if (input.activate === true) {
        await transition('activate', prmId(row.id), undefined, context);
      }
      return present(await findPromotion(row.environment_id, prmId(row.id)));
    }) satisfies OperationHandler<typeof promotionCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPromotion(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      if (current.status === 'archived') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: 'archived', operation: 'update' },
        });
      }
      const type = input.type ?? current.type;
      if (type !== current.type && (current.status !== 'draft' || current.started_at !== null)) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'type',
          details: { reason: 'type_immutable_after_activation' },
        });
      }
      const changes = await fieldColumns(input, current, environment.id);
      if (input.type !== undefined) changes.type = input.type;
      let changed = {
        created: [] as RuleRow[],
        updated: [] as RuleRow[],
        deleted: [] as RuleRow[],
      };
      const mode = input.rules_mode ?? 'merge';
      if (input.rules !== undefined || (input.type !== undefined && type !== current.type)) {
        const existing = await db
          .select({ id: schema.promotionRule.id })
          .from(schema.promotionRule)
          .where(eq(schema.promotionRule.promotion_id, current.id));
        const existingIds = new Set(existing.map((rule) => rule.id));
        const rules = input.rules ?? [];
        const total =
          mode === 'replace'
            ? rules.length
            : existingIds.size + rules.filter((rule) => rule.id === undefined).length;
        if (total > maxRulesOf(type))
          throw invalid('rules', 'too_many_rules', { limit: maxRulesOf(type) });
        const prepared: PreparedRule[] = [];
        for (const [index, rule] of rules.entries()) {
          prepared.push(await prepareRule(type, rule, index, existingIds));
        }
        changed = await writeRules(current, prepared, mode, context);
      }
      const updated = await updateRow(current, changes, context, 'promotion.update');
      if (
        Object.keys(changes).length === 0 &&
        changed.created.length + changed.updated.length + changed.deleted.length > 0
      ) {
        await emit(context, 'promotion.updated', updated.id, await snapshotOf(updated), {
          rules: [null, ['changed']],
        });
      }
      await ruleEvents(context, updated, changed);
      // Editing a live promotion re-prices lazily: the version bump above is the discount config version.
      return present(updated);
    }) satisfies OperationHandler<typeof promotionUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findPromotion(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof promotionGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'promotion.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like
        ? sql`(name ilike ${like} or external_reference ilike ${like})`
        : sql`true`;
      const split = takeChannelFilter(list.filter);
      const channelCondition =
        split.ids.length === 0
          ? sql`true`
          : sql`id in (select r.promotion_id from promotion_rule r join promotion_rule_channel c on c.promotion_rule_id = r.id where c.channel_id in (${inList(split.ids)}))`;
      const base = sql`environment_id = ${environment.id} and ${predicateToSql(split.rest, FILTER_COLUMNS)} and ${search} and ${channelCondition}`;
      const found = await db.execute<{ id: string; name_key: string }>(sql`
        select id, lower(name) as name_key, priority, starts_at, ends_at, created_at, redemption_count from promotion
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from promotion where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.promotion)
              .where(sql`${schema.promotion.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is PromotionRow => row !== undefined);
      return {
        items: await presentPromotions(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof promotionList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findPromotion(environment.id, input.id, { lock: true, field: 'id' });
      await deleteOne(row, context);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof promotionDelete>,

    activate: lifecycle('activate') satisfies OperationHandler<typeof promotionActivate>,
    unschedule: lifecycle('unschedule') satisfies OperationHandler<typeof promotionUnschedule>,
    pause: lifecycle('pause') satisfies OperationHandler<typeof promotionPause>,
    resume: lifecycle('resume') satisfies OperationHandler<typeof promotionResume>,
    end: lifecycle('end') satisfies OperationHandler<typeof promotionEnd>,
    archive: lifecycle('archive') satisfies OperationHandler<typeof promotionArchive>,
    unarchive: lifecycle('unarchive') satisfies OperationHandler<typeof promotionUnarchive>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await findPromotion(environment.id, input.id, { field: 'id' });
      const full = await present(source);
      const copy = await createOne(
        {
          name: input.name ?? `${source.name} (copy)`.slice(0, 250),
          type: source.type,
          description: source.description,
          storefront_label: source.storefront_label,
          near_miss_template: source.near_miss_template,
          template_key: source.template_key,
          starts_at: iso(source.starts_at),
          ends_at: iso(source.ends_at),
          priority: source.priority,
          is_code_gated: source.is_code_gated,
          is_exclusive: source.is_exclusive,
          combines_with_catalogue: source.combines_with_catalogue,
          combines_with_line: source.combines_with_line,
          combines_with_order: source.combines_with_order,
          combines_with_voucher: source.combines_with_voucher,
          combines_with_shipping: source.combines_with_shipping,
          eligible_customer_group_ids: full.eligible_customer_group_ids,
          excluded_customer_group_ids: full.excluded_customer_group_ids,
          eligible_segment_ids: full.eligible_segment_ids,
          eligible_loyalty_tier_ids: full.eligible_loyalty_tier_ids,
          first_order_only: source.first_order_only,
          requires_login: source.requires_login,
          max_redemptions: source.max_redemptions,
          max_redemptions_per_customer: source.max_redemptions_per_customer,
          max_applications_per_order: source.max_applications_per_order,
          budget_amounts: full.budget_amounts,
          budget_overflow: source.budget_overflow,
          exclude_discounted_items: source.exclude_discounted_items,
          exclude_price_list_items: source.exclude_price_list_items,
          exclude_predicate: full.exclude_predicate,
          show_on_storefront: source.show_on_storefront,
          near_miss_enabled: source.near_miss_enabled,
          metadata: source.metadata,
          rules: full.rules.map((rule) => ({
            name: rule.name,
            sort_order: rule.sort_order,
            catalogue_predicate: rule.catalogue_predicate,
            order_predicate: rule.order_predicate,
            reward_type: rule.reward_type,
            reward_value_type: rule.reward_value_type,
            reward_value: rule.reward_value,
            tier_basis: rule.tier_basis,
            tier_mode: rule.tier_mode,
            bundle_reward_mode: rule.bundle_reward_mode,
            repeat: rule.repeat,
            unit_selection: rule.unit_selection,
            reward_unit_selection: rule.reward_unit_selection,
            gift_variant_ids: rule.gift_variant_ids,
            gift_quantity: rule.gift_quantity,
            gift_selection: rule.gift_selection,
            shipping_method_ids: rule.shipping_method_ids,
            shipping_country_codes: rule.shipping_country_codes,
            channels: rule.channels.map((channel) => ({
              channel_id: channel.channel_id,
              reward_value: channel.reward_value,
              max_discount_amount: channel.max_discount_amount,
              tiers: channel.tiers,
              bundle_price_amount: channel.bundle_price_amount,
            })),
            groups: rule.groups.map((group) => ({
              label: group.label,
              role: group.role,
              selector: group.selector,
              quantity: group.quantity,
              reward_value_override: group.reward_value_override,
              sort_order: group.sort_order,
            })),
          })),
          translations: full.translations.map((t) => ({
            locale: t.locale,
            name: t.name,
            description: t.description,
            storefront_label: t.storefront_label,
            near_miss_template: t.near_miss_template,
            translated_by: t.translated_by,
            status: t.status,
          })),
        },
        context,
      );
      return present(copy);
    }) satisfies OperationHandler<typeof promotionDuplicate>,

    bulkPause: (async (input, context) =>
      bulk(input.ids, context, (ref) =>
        transition('pause', ref, undefined, context),
      )) satisfies OperationHandler<typeof promotionBulkPause>,
    bulkEnd: (async (input, context) =>
      bulk(input.ids, context, (ref) =>
        transition('end', ref, undefined, context),
      )) satisfies OperationHandler<typeof promotionBulkEnd>,
    bulkArchive: (async (input, context) =>
      bulk(input.ids, context, (ref) =>
        transition('archive', ref, undefined, context),
      )) satisfies OperationHandler<typeof promotionBulkArchive>,
    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      return bulk(input.ids, context, async (ref) => {
        const row = await findPromotion(environment.id, ref, { lock: true, field: 'ids' });
        await deleteOne(row, context);
      });
    }) satisfies OperationHandler<typeof promotionBulkDelete>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPromotion(environment.id, input.id, { lock: true, field: 'id' });
      await writeTranslation(environment.id, current, input);
      const touched = await updateRow(current, {}, context, 'promotion.translate', {
        events: [],
      });
      await emit(context, 'promotion.updated', touched.id, await snapshotOf(touched), {
        translations: [null, [input.locale]],
      });
      return present(touched);
    }) satisfies OperationHandler<typeof promotionTranslate>,

    validatePredicate: (async (input, context) => {
      environmentOf(context);
      const refs = await deps.references.channels(
        (input.channel_ids ?? []).map((ref) => {
          const id = decodePublicId('chn', ref);
          if (id === undefined) throw invalid('channel_ids', 'invalid_id');
          return id;
        }),
      );
      const result = validatePredicate(input.predicate, { kind: input.kind, channels: refs });
      const errors = [...result.errors];
      if (result.valid) {
        for (const [prefix, ids] of Object.entries(result.referenced)) {
          const missing = await deps.references.missing(prefix, ids);
          if (missing.length > 0) {
            errors.push({
              path: 'predicate',
              reason: 'unknown_ids',
              missing_ids: missing.map((id) => encodePublicId(prefix, id)),
            });
          }
        }
      }
      return {
        valid: errors.length === 0,
        errors,
        warnings: result.warnings.map((warning) => ({
          ...warning,
          channel_id: encodePublicId('chn', warning.channel_id),
        })),
      };
    }) satisfies OperationHandler<typeof promotionValidatePredicate>,
  };
}

export type PromotionHandlers = ReturnType<typeof promotionHandlers>;
