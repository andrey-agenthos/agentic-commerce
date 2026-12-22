// Comparisons of trigger filters, exit conditions and `context` conditions. Pure.
import type { PropertyFilter } from '@commerce/contracts';

export function readPath(root: unknown, path: string): unknown {
  let value: unknown = root;
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : null;
}

/** Numbers, decimal strings included, compare as numbers; everything else as text. */
function compare(actual: unknown, expected: unknown): number | null {
  if (actual === null || actual === undefined || expected === undefined) return null;
  const a = Number(actual);
  const b = Number(expected);
  if (actual !== '' && expected !== '' && Number.isFinite(a) && Number.isFinite(b)) {
    return Math.sign(a - b);
  }
  const x = asText(actual);
  const y = asText(expected);
  return x === null || y === null ? null : Math.sign(x.localeCompare(y));
}

export function matches(
  actual: unknown,
  operator: PropertyFilter['operator'],
  expected: unknown,
): boolean {
  const list = Array.isArray(expected) ? expected : [expected];
  const same = (value: unknown) => compare(actual, value) === 0;
  const order = compare(actual, expected);
  switch (operator) {
    case 'is_set':
      return actual !== null && actual !== undefined && actual !== '';
    case 'is_not_set':
      return actual === null || actual === undefined || actual === '';
    case 'eq':
      return same(expected);
    case 'neq':
      return !same(expected);
    case 'in':
      return list.some(same);
    case 'not_in':
      return !list.some(same);
    case 'gt':
      return order === 1;
    case 'gte':
      return order === 1 || order === 0;
    case 'lt':
      return order === -1;
    case 'lte':
      return order === -1 || order === 0;
  }
}

/** Every filter holds; `value_ref` reads from `refs` (`trigger.subject.id`). */
export function filtersMatch(
  filters: readonly PropertyFilter[],
  data: unknown,
  refs: unknown = {},
): boolean {
  return filters.every((filter) =>
    matches(
      readPath(data, filter.property),
      filter.operator,
      filter.value_ref ? readPath(refs, filter.value_ref) : filter.value,
    ),
  );
}
