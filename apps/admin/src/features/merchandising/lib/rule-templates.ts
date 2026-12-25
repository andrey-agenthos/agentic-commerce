import type { RelationRuleBody } from '@commerce/contracts';
import {
  draftToBody,
  emptyCondition,
  emptyRuleDraft,
  type ConditionDraft,
  type RuleDraft,
  type RuleRelationType,
  type TemplateKey,
} from './rule-form';

// The §8.3.1 templates (F11.5): each one starts the rule builder with the conditions and the
// output of its kind of rule. The category map is edited as a matrix and becomes several rules.

const required = (kind: ConditionDraft['kind'], extra: Partial<ConditionDraft> = {}) => ({
  ...emptyCondition(kind),
  required: true,
  ...extra,
});

/** The builder's starting values for a template (`custom`: an empty rule). */
export function draftFromTemplate(template: TemplateKey): RuleDraft {
  const draft: RuleDraft = { ...emptyRuleDraft(), template_key: template };
  switch (template) {
    case 'attribute_match':
      return {
        ...draft,
        conditions: [emptyCondition('not_same_leaf_category'), required('attribute_equal')],
        reason_code: 'completes_the_look',
      };
    case 'compatibility_table':
      return {
        ...draft,
        relation_type: 'accessory',
        conditions: [emptyCondition('not_same_leaf_category'), required('attribute_contains')],
        reason_code: 'compatible_with',
      };
    case 'same_collection_look':
      return {
        ...draft,
        conditions: [emptyCondition('not_same_leaf_category'), required('same_collection')],
        bidirectional: true,
        reason_code: 'completes_the_look',
      };
    case 'product_upgrade':
      return {
        ...draft,
        relation_type: 'upsell',
        conditions: [
          required('same_leaf_category'),
          required('same_product_type'),
          required('price_ratio', { min: '1.1', max: '1.8' }),
        ],
        ranking: [{ key: 'price', dir: 'asc', target_ratio: '' }],
        max_targets_per_source: '4',
        reason_code: 'upgrade',
      };
    case 'variant_upgrade':
      return {
        ...draft,
        relation_type: 'upsell',
        conditions: [required('next_value')],
        max_targets_per_source: '1',
        apply_per_source_variant: true,
        reason_code: 'upgrade',
      };
    case 'add_on_by_price_band':
      return {
        ...draft,
        relation_type: 'add_on',
        conditions: [
          emptyCondition('not_same_leaf_category'),
          required('numeric_compare', { numeric_source: 'price', op: 'gte' }),
        ],
        ranking: [{ key: 'price', dir: 'asc', target_ratio: '' }],
        max_targets_per_source: '3',
        target_variant_strategy: 'cheapest_available',
        reason_code: 'protection',
      };
    case 'category_map':
    case 'custom':
      return draft;
  }
}

/** The relation types a cell of the category map can hold (§12.4). */
export const MAP_TYPES = [
  'complementary',
  'accessory',
  'add_on',
  'spare_part',
] as const satisfies readonly RuleRelationType[];
export type MapType = (typeof MAP_TYPES)[number];

export type MapCategory = { id: string; label: string };
export type MapCell = { type: MapType; max: string };
/** `<source id> <target id>` → cell. */
export type MapCells = Readonly<Record<string, MapCell>>;

export const cellKey = (source: string, target: string) => `${source} ${target}`;
export const DEFAULT_CELL_MAX = '3';
const MAX_TARGETS = 50;

export const isCellMax = (value: string) =>
  /^\d{1,2}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= MAX_TARGETS;

const inTree = (id: string) => ({ field: 'category', op: 'in_tree', value: [id] });

/** One rule of the map and the cells it covers. */
export type MapRule = { cells: string[]; body: RelationRuleBody };

/**
 * The rules of a category map (§8.3.1 `category_map`): one per source category, relation type and
 * cell maximum, because a rule has one type and one `max_targets_per_category`.
 */
export function categoryMapRules(
  sources: readonly MapCategory[],
  targets: readonly MapCategory[],
  cells: MapCells,
  output: 'active' | 'suggested',
): MapRule[] {
  return sources.flatMap((source) => {
    const groups = new Map<string, { cell: MapCell; targets: MapCategory[] }>();
    for (const target of targets) {
      const cell = cells[cellKey(source.id, target.id)];
      if (cell === undefined || source.id === target.id) continue;
      const key = `${cell.type} ${String(Number(cell.max))}`;
      const group = groups.get(key) ?? { cell, targets: [] };
      group.targets.push(target);
      groups.set(key, group);
    }
    return [...groups.values()].map((group) => ({
      cells: group.targets.map((target) => cellKey(source.id, target.id)),
      body: draftToBody({
        ...draftFromTemplate('category_map'),
        name: `${source.label} → ${group.targets.map((target) => target.label).join(', ')}`.slice(
          0,
          200,
        ),
        relation_type: group.cell.type,
        source_selector: inTree(source.id),
        target_selector:
          group.targets.length === 1
            ? inTree(group.targets[0]?.id ?? '')
            : { or: group.targets.map((target) => inTree(target.id)) },
        max_targets_per_category: group.cell.max,
        max_targets_per_source: String(
          Math.min(MAX_TARGETS, Number(group.cell.max) * group.targets.length),
        ),
        output_status: output,
      }),
    }));
  });
}
