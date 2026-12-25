import {
  COMPLEMENT_RELATION_TYPES,
  MAX_MATCH_CONDITIONS,
  type RANKING_KEYS,
  type RELATION_REASON_CODE_VALUES,
  type RELATION_RULE_TEMPLATE_VALUES,
  RELATION_TYPE_VALUES,
  RelationRuleBodySchema,
  type TARGET_VARIANT_STRATEGY_VALUES,
  type MatchCondition,
  type MatchConditionKind,
  type RelationRule,
  type RelationRuleBody,
} from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { ruleMessages } from './rule-messages';

const i = ruleMessages.builder.issue;

export type RankingKey = (typeof RANKING_KEYS)[number];
export type TemplateKey = (typeof RELATION_RULE_TEMPLATE_VALUES)[number];
export type RuleRelationType = Exclude<
  (typeof RELATION_TYPE_VALUES)[number],
  'frequently_bought_together'
>;
export type VariantStrategy = (typeof TARGET_VARIANT_STRATEGY_VALUES)[number];
export type ReasonCode = (typeof RELATION_REASON_CODE_VALUES)[number];
export type CompareOp = 'eq' | 'gt' | 'gte' | 'lt' | 'lte';

/** `frequently_bought_together` is mined only (BR-F11-06): a rule never produces it. */
export const RULE_RELATION_TYPES = RELATION_TYPE_VALUES.filter(
  (type): type is RuleRelationType => type !== 'frequently_bought_together',
);
export const COMPARE_OPS: readonly CompareOp[] = ['eq', 'gt', 'gte', 'lt', 'lte'];
export const MAX_RANKING_KEYS = 6;
export const MAX_VARIANT_ATTRIBUTES = 5;

/** One row of a compatibility map or size table: a source value and its target values. */
export type MapRow = { source: string; targets: string };

/**
 * A condition as the form edits it: the fields of every kind side by side, as text where the
 * user types. `conditionToBody` keeps the fields of its kind.
 */
export type ConditionDraft = {
  kind: MatchConditionKind;
  required: boolean;
  /** Empty: no weight (§5.2.1 defaults). */
  weight: string;
  source_attribute: string;
  target_attribute: string;
  attribute: string;
  numeric_source: 'price' | 'attribute';
  op: CompareOp;
  min: string;
  max: string;
  collections: PickerOption[];
  rows: MapRow[];
  /** `next_value`: value slugs from the lowest to the highest, separated by commas. */
  values: string;
  /** `not_same_leaf_category` kept with `disabled: true` (BR-F11-14). */
  disabled: boolean;
};

export type RankingDraft = { key: RankingKey; dir: 'asc' | 'desc'; target_ratio: string };

export type RuleDraft = {
  name: string;
  description: string;
  template_key: TemplateKey;
  priority: string;
  relation_type: RuleRelationType;
  /** F13 catalogue predicates; `null` is "every published product". */
  source_selector: unknown;
  target_selector: unknown;
  match_mode: 'all_required' | 'weighted';
  min_match_score: string;
  conditions: ConditionDraft[];
  ranking: RankingDraft[];
  max_targets_per_source: string;
  max_targets_per_category: string;
  target_variant_strategy: VariantStrategy;
  variant_match_attributes: string;
  apply_per_source_variant: boolean;
  bidirectional: boolean;
  output_status: 'active' | 'suggested';
  channel_ids: string[];
  /** Empty: no reason code. */
  reason_code: ReasonCode | '';
};

export type DraftIssue = { message: MessageDescriptor; params?: Record<string, string | number> };

/** "All published products": the selector of an empty predicate (the F13 builder's default). */
export const ALL_PUBLISHED = { field: 'is_published', op: 'eq', value: true };

export const isComplementType = (type: string) =>
  (COMPLEMENT_RELATION_TYPES as readonly string[]).includes(type);

export const emptyRow = (): MapRow => ({ source: '', targets: '' });

export function emptyCondition(kind: MatchConditionKind): ConditionDraft {
  return {
    kind,
    required: kind === 'not_same_leaf_category',
    weight: '',
    source_attribute: '',
    target_attribute: '',
    attribute: '',
    numeric_source: 'price',
    op: 'gte',
    min: kind === 'price_ratio' ? '0.05' : '',
    max: kind === 'price_ratio' ? '0.5' : '',
    collections: [],
    rows: kind === 'attribute_compatible' || kind === 'size_compatible' ? [emptyRow()] : [],
    values: '',
    disabled: false,
  };
}

export function emptyRuleDraft(): RuleDraft {
  return {
    name: '',
    description: '',
    template_key: 'custom',
    priority: '0',
    relation_type: 'complementary',
    source_selector: null,
    target_selector: null,
    match_mode: 'all_required',
    min_match_score: '0',
    conditions: [emptyCondition('not_same_leaf_category')],
    ranking: [{ key: 'match_score', dir: 'desc', target_ratio: '' }],
    max_targets_per_source: '12',
    max_targets_per_category: '',
    target_variant_strategy: 'product_only',
    variant_match_attributes: '',
    apply_per_source_variant: false,
    bidirectional: false,
    output_status: 'active',
    channel_ids: [],
    reason_code: '',
  };
}

const text = (value: number | undefined | null) =>
  value === undefined || value === null ? '' : String(value);
const rowsOf = (map: Record<string, string[]>): MapRow[] =>
  Object.entries(map).map(([source, targets]) => ({ source, targets: targets.join(', ') }));

function conditionFromBody(condition: MatchCondition): ConditionDraft {
  const draft: ConditionDraft = {
    ...emptyCondition(condition.kind),
    required: condition.required ?? false,
    weight: text(condition.weight),
    rows: [],
  };
  switch (condition.kind) {
    case 'attribute_equal':
    case 'attribute_contains':
      return {
        ...draft,
        source_attribute: condition.source_attribute,
        target_attribute: condition.target_attribute,
      };
    case 'attribute_compatible':
      return {
        ...draft,
        source_attribute: condition.source_attribute,
        target_attribute: condition.target_attribute,
        rows: rowsOf(condition.map),
      };
    case 'size_compatible':
      return {
        ...draft,
        source_attribute: condition.source_attribute,
        target_attribute: condition.target_attribute,
        rows: rowsOf(condition.table),
      };
    case 'numeric_compare':
      return {
        ...draft,
        numeric_source: condition.source === 'price' ? 'price' : 'attribute',
        source_attribute: condition.source_attribute ?? '',
        target_attribute: condition.target_attribute,
        op: condition.op,
      };
    case 'price_ratio':
      return { ...draft, min: String(condition.min), max: String(condition.max) };
    case 'same_collection':
      return {
        ...draft,
        collections: (condition.collection_ids ?? []).map((id) => ({ id, label: id })),
      };
    case 'same_attribute_group_value':
      return { ...draft, attribute: condition.attribute };
    case 'not_same_leaf_category':
      return { ...draft, disabled: condition.disabled ?? false };
    case 'next_value':
      return { ...draft, attribute: condition.attribute, values: condition.values.join(', ') };
    case 'same_brand':
    case 'different_brand':
    case 'same_leaf_category':
    case 'same_product_type':
      return draft;
  }
}

/** The form values of a saved rule. Collections show their ids (the rule stores ids only). */
export function draftFromRule(rule: RelationRule): RuleDraft {
  return {
    name: rule.name,
    description: rule.description ?? '',
    template_key: rule.template_key,
    priority: String(rule.priority),
    relation_type:
      rule.relation_type === 'frequently_bought_together' ? 'complementary' : rule.relation_type,
    source_selector: rule.source_selector,
    target_selector: rule.target_selector,
    match_mode: rule.match_mode,
    min_match_score: String(rule.min_match_score),
    conditions: rule.match_conditions.map(conditionFromBody),
    ranking: rule.ranking.order_by.map((entry) => ({
      key: entry.key,
      dir: entry.dir ?? 'desc',
      target_ratio: text(entry.target_ratio),
    })),
    max_targets_per_source: String(rule.max_targets_per_source),
    max_targets_per_category: text(rule.max_targets_per_category),
    target_variant_strategy: rule.target_variant_strategy,
    variant_match_attributes: rule.variant_match_attributes.join(', '),
    apply_per_source_variant: rule.apply_per_source_variant,
    bidirectional: rule.bidirectional,
    output_status: rule.output_status,
    channel_ids: rule.channel_ids,
    reason_code: rule.reason_code ?? '',
  };
}

/** A typed number; a comma is accepted as the decimal separator. `NaN` when it is not one. */
export function numberOf(value: string): number {
  const trimmed = value.trim().replace(',', '.');
  return trimmed === '' ? Number.NaN : Number(trimmed);
}
const isInt = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;
const inRange = (value: number, min: number, max: number) =>
  Number.isFinite(value) && value >= min && value <= max;
export const listOf = (value: string) =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

function mapOf(rows: readonly MapRow[]): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const row of rows) {
    const source = row.source.trim();
    const targets = listOf(row.targets);
    if (source !== '' && targets.length > 0) map[source] = [...(map[source] ?? []), ...targets];
  }
  return map;
}

function conditionToBody(draft: ConditionDraft, weighted: boolean): MatchCondition {
  const weight = numberOf(draft.weight);
  const common = {
    required: draft.required,
    ...(weighted && Number.isFinite(weight) ? { weight } : {}),
  };
  const pair = {
    source_attribute: draft.source_attribute.trim(),
    target_attribute: draft.target_attribute.trim(),
  };
  switch (draft.kind) {
    case 'attribute_equal':
      return { kind: draft.kind, ...pair, ...common };
    case 'attribute_contains':
      return { kind: draft.kind, ...pair, ...common };
    case 'attribute_compatible':
      return { kind: draft.kind, ...pair, map: mapOf(draft.rows), ...common };
    case 'size_compatible':
      return { kind: draft.kind, ...pair, table: mapOf(draft.rows), ...common };
    case 'numeric_compare':
      return {
        kind: draft.kind,
        ...(draft.numeric_source === 'price'
          ? { source: 'price' as const }
          : { source_attribute: pair.source_attribute }),
        target_attribute: pair.target_attribute,
        op: draft.op,
        ...common,
      };
    case 'price_ratio':
      return { kind: draft.kind, min: numberOf(draft.min), max: numberOf(draft.max), ...common };
    case 'same_brand':
      return { kind: draft.kind, ...common };
    case 'different_brand':
      return { kind: draft.kind, ...common };
    case 'same_leaf_category':
      return { kind: draft.kind, ...common };
    case 'same_product_type':
      return { kind: draft.kind, ...common };
    case 'next_value':
      return {
        kind: draft.kind,
        attribute: draft.attribute.trim(),
        values: listOf(draft.values),
        ...common,
      };
    case 'same_collection':
      return {
        kind: draft.kind,
        ...(draft.collections.length > 0
          ? { collection_ids: draft.collections.map((collection) => collection.id) }
          : {}),
        ...common,
      };
    case 'same_attribute_group_value':
      return { kind: draft.kind, attribute: draft.attribute.trim(), ...common };
    case 'not_same_leaf_category':
      return { kind: draft.kind, ...(draft.disabled ? { disabled: true } : {}), ...common };
  }
}

/** The `relation_rule.create` / `update` / `preview` body of the form values (§5.2). */
export function draftToBody(draft: RuleDraft): RelationRuleBody {
  const weighted = draft.match_mode === 'weighted';
  const perCategory = numberOf(draft.max_targets_per_category);
  return {
    name: draft.name.trim(),
    description: draft.description.trim() === '' ? null : draft.description.trim(),
    template_key: draft.template_key,
    priority: numberOf(draft.priority),
    relation_type: draft.relation_type,
    source_selector: (draft.source_selector ?? ALL_PUBLISHED) as Record<string, unknown>,
    target_selector: (draft.target_selector ?? ALL_PUBLISHED) as Record<string, unknown>,
    match_conditions: draft.conditions.map((condition) => conditionToBody(condition, weighted)),
    match_mode: draft.match_mode,
    ...(weighted ? { min_match_score: numberOf(draft.min_match_score) } : {}),
    ranking: {
      order_by: draft.ranking.map((entry) => {
        const ratio = numberOf(entry.target_ratio);
        return {
          key: entry.key,
          dir: entry.dir,
          ...(entry.key === 'price_proximity' && Number.isFinite(ratio)
            ? { target_ratio: ratio }
            : {}),
        };
      }),
    },
    max_targets_per_source: numberOf(draft.max_targets_per_source),
    max_targets_per_category: Number.isFinite(perCategory) ? perCategory : null,
    target_variant_strategy: draft.target_variant_strategy,
    variant_match_attributes:
      draft.target_variant_strategy === 'matching_attributes'
        ? listOf(draft.variant_match_attributes)
        : [],
    apply_per_source_variant: draft.apply_per_source_variant,
    bidirectional: draft.relation_type === 'alternative' ? true : draft.bidirectional,
    output_status: draft.output_status,
    channel_ids: draft.channel_ids,
    reason_code: draft.reason_code === '' ? null : draft.reason_code,
  };
}

/** A copy of a rule as a new draft (the list's Duplicate). */
export function duplicateBody(rule: RelationRule, name: string): RelationRuleBody {
  return draftToBody({ ...draftFromRule(rule), name: name.slice(0, 200) });
}

const PAIR_KINDS = new Set<MatchConditionKind>([
  'attribute_equal',
  'attribute_compatible',
  'attribute_contains',
  'size_compatible',
]);

/**
 * What blocks saving or previewing, in the order of the form (§5.2, F11.4 validation): the name,
 * the 10-condition cap, each condition's fields and weight, the caps, variant attributes and
 * ranking. The contract schema runs last for anything these do not name.
 */
export function draftIssues(
  draft: RuleDraft,
  options: { requireName?: boolean } = {},
): DraftIssue[] {
  const requireName = options.requireName ?? true;
  const issues: DraftIssue[] = [];
  const weighted = draft.match_mode === 'weighted';
  if (requireName && draft.name.trim() === '') issues.push({ message: i.name });
  if (!isInt(numberOf(draft.priority), 0, 1000)) issues.push({ message: i.priority });
  if (draft.conditions.length > MAX_MATCH_CONDITIONS) {
    issues.push({
      message: i.tooManyConditions,
      params: { max: MAX_MATCH_CONDITIONS, extra: draft.conditions.length - MAX_MATCH_CONDITIONS },
    });
  }
  draft.conditions.forEach((condition, position) => {
    const index = position + 1;
    if (
      PAIR_KINDS.has(condition.kind) &&
      (condition.source_attribute.trim() === '' || condition.target_attribute.trim() === '')
    ) {
      issues.push({ message: i.attributeMissing, params: { index } });
    }
    if (
      (condition.kind === 'same_attribute_group_value' || condition.kind === 'next_value') &&
      condition.attribute.trim() === ''
    ) {
      issues.push({ message: i.attributeMissing, params: { index } });
    }
    if (condition.kind === 'next_value') {
      const values = listOf(condition.values);
      if (values.length < 2 || new Set(values).size !== values.length) {
        issues.push({ message: i.nextValues, params: { index } });
      }
      if (draft.relation_type !== 'upsell' || draft.bidirectional) {
        issues.push({ message: i.nextValueType });
      }
    }
    if (condition.kind === 'numeric_compare') {
      if (condition.target_attribute.trim() === '') {
        issues.push({ message: i.attributeMissing, params: { index } });
      }
      if (condition.numeric_source === 'attribute' && condition.source_attribute.trim() === '') {
        issues.push({ message: i.sourceMissing, params: { index } });
      }
    }
    if (
      (condition.kind === 'attribute_compatible' || condition.kind === 'size_compatible') &&
      Object.keys(mapOf(condition.rows)).length === 0
    ) {
      issues.push({ message: i.mapEmpty, params: { index } });
    }
    if (condition.kind === 'price_ratio') {
      const min = numberOf(condition.min);
      const max = numberOf(condition.max);
      if (!inRange(min, 0, 1000) || !inRange(max, 0, 1000) || max < min) {
        issues.push({ message: i.ratio, params: { index } });
      }
    }
    if (weighted && condition.weight.trim() !== '' && !inRange(numberOf(condition.weight), 0, 1)) {
      issues.push({ message: i.weight, params: { index } });
    }
  });
  if (weighted) {
    if (!inRange(numberOf(draft.min_match_score), 0, 1)) issues.push({ message: i.minScore });
    const counts = draft.conditions.some((condition) => {
      const weight = numberOf(condition.weight);
      return Number.isFinite(weight) ? weight > 0 : !condition.required;
    });
    if (draft.conditions.length > 0 && !counts) issues.push({ message: i.noWeights });
  }
  if (!isInt(numberOf(draft.max_targets_per_source), 1, 50)) {
    issues.push({ message: i.maxPerSource });
  }
  if (
    draft.max_targets_per_category.trim() !== '' &&
    !isInt(numberOf(draft.max_targets_per_category), 1, 50)
  ) {
    issues.push({ message: i.maxPerCategory });
  }
  if (draft.target_variant_strategy === 'matching_attributes') {
    const count = listOf(draft.variant_match_attributes).length;
    if (count < 1 || count > MAX_VARIANT_ATTRIBUTES) issues.push({ message: i.variantAttributes });
  }
  if (draft.ranking.length < 1 || draft.ranking.length > MAX_RANKING_KEYS) {
    issues.push({ message: i.ranking });
  }
  if (issues.length > 0) return issues;
  // FE-60: the contract schema has the last word on the body.
  const body = draftToBody(draft);
  const parsed = RelationRuleBodySchema.safeParse(
    requireName || body.name !== '' ? body : { ...body, name: 'preview' },
  );
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        message: i.contract,
        params: { path: issue.path.join('.'), message: issue.code },
      });
    }
  }
  return issues;
}

/** BR-F11-14: a complement-class rule that keeps `not_same_leaf_category` disabled. */
export function allowsSameLeaf(draft: Pick<RuleDraft, 'relation_type' | 'conditions'>): boolean {
  return (
    isComplementType(draft.relation_type) &&
    draft.conditions.some(
      (condition) => condition.kind === 'not_same_leaf_category' && condition.disabled,
    )
  );
}
