import type { InputType } from './value';

/**
 * Filter mode (F06 §12.4.3): conditions, not values. The output is the shape F08
 * `collection_rule` and F13 predicates store for an attribute condition:
 * `{attribute, operator, value}` where `value` is one of `{value_ids}`, `{bool}`,
 * `{from, to, unit}`, `{from, to}` (dates), `{days}`, `{ids}`, `{text}`, or `{}` for
 * `is_set` / `is_not_set`.
 */
export type FilterOperator =
  | 'any_of'
  | 'none_of'
  | 'all_of'
  | 'is_set'
  | 'is_not_set'
  | 'is'
  | 'between'
  | 'gte'
  | 'lte'
  | 'eq'
  | 'after'
  | 'before'
  | 'within_last'
  | 'within_next'
  | 'equals'
  | 'contains'
  | 'starts_with';

export type FilterValue =
  | Record<string, never>
  | { value_ids: string[] }
  | { bool: boolean | null }
  | { from?: string; to?: string; unit?: string }
  | { days: number }
  | { ids: string[] }
  | { text: string };

export type FilterCondition = { attribute: string; operator: FilterOperator; value: FilterValue };

/** Operators exposed per input type; empty = not filterable (hidden). */
export function filterOperators(type: InputType, context: 'dashboard' | 'rules' = 'rules') {
  switch (type) {
    case 'dropdown':
    case 'swatch':
      return ['any_of', 'none_of', 'is_set', 'is_not_set'] as const;
    case 'multiselect':
      return ['any_of', 'all_of', 'none_of', 'is_set', 'is_not_set'] as const;
    case 'boolean':
      return ['is'] as const;
    case 'numeric':
      return ['between', 'gte', 'lte', 'eq', 'is_set'] as const;
    case 'date':
    case 'date_time':
      return ['between', 'after', 'before', 'within_last', 'within_next'] as const;
    case 'reference':
    case 'multi_reference':
      return ['any_of', 'none_of', 'is_set'] as const;
    case 'plain_text':
      return context === 'dashboard'
        ? (['equals', 'contains', 'starts_with', 'is_set'] as const)
        : ([] as const);
    case 'rich_text':
    case 'file':
    case 'url':
    case 'email':
      return [] as const;
  }
}

export const isFilterable = (type: InputType, context: 'dashboard' | 'rules' = 'rules') =>
  filterOperators(type, context).length > 0;

/** The empty value of an operator, used when the operator changes. */
export function emptyFilterValue(type: InputType, operator: FilterOperator): FilterValue {
  switch (operator) {
    case 'is_set':
    case 'is_not_set':
      return {};
    case 'is':
      return { bool: null };
    case 'within_last':
    case 'within_next':
      return { days: 30 };
    case 'equals':
    case 'contains':
    case 'starts_with':
      return { text: '' };
    case 'any_of':
    case 'none_of':
    case 'all_of':
      return type === 'reference' || type === 'multi_reference' ? { ids: [] } : { value_ids: [] };
    case 'between':
    case 'gte':
    case 'lte':
    case 'eq':
    case 'after':
    case 'before':
      return {};
  }
}
