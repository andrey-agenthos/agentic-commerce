import { ApiError, type StandardErrorItem } from './errors.js';

/**
 * The predicate DSL (F04 §8.10). One grammar for list `filter` objects, webhook filters, MCP
 * filters and the event explorer. This module parses and validates a predicate and evaluates it
 * against a JSON document. Turning a list filter into SQL is the owning module's job
 * (`apps/api/src/lists`).
 */

export const COMPARISON_OPS = [
  'eq',
  'neq',
  'in',
  'nin',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'contains',
  'starts_with',
  'ends_with',
  'exists',
  'is_null',
  'matches',
  'size_gt',
  'size_lt',
] as const;
export type ComparisonOp = (typeof COMPARISON_OPS)[number];

export type Scalar = string | number | boolean | null;

export type Predicate =
  | { kind: 'and'; items: Predicate[] }
  | { kind: 'or'; items: Predicate[] }
  | { kind: 'not'; item: Predicate }
  | { kind: 'compare'; path: string; op: ComparisonOp; value: Scalar | Scalar[] };

export const PREDICATE_LIMITS = {
  comparisons: 50,
  depth: 6,
  bytes: 8 * 1024,
  regexLength: 200,
  /** Members of an `in` / `nin` list in a list filter (the `ids` filter of 9.3.3). */
  listMembers: 100,
} as const;

/** Which fields and operators a caller may use, as a list operation declares them. */
export type FilterFields = Readonly<Record<string, readonly ComparisonOp[]>>;

export type ParseOptions = {
  /** Restricts the paths and operators. `metadata.*` matches any `metadata.<key>`. */
  fields?: FilterFields;
  /** Prefix for error `field` values. Default `filter`. */
  fieldPrefix?: string;
};

const ARRAY_OPS: readonly ComparisonOp[] = ['in', 'nin'];
const SCALAR_OPS: readonly ComparisonOp[] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'starts_with',
  'ends_with',
  'matches',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function isComparisonOp(value: string): value is ComparisonOp {
  return (COMPARISON_OPS as readonly string[]).includes(value);
}

function allowedOps(fields: FilterFields, path: string): readonly ComparisonOp[] | undefined {
  const exact = fields[path];
  if (exact) return exact;
  const dot = path.indexOf('.');
  if (dot > 0) return fields[`${path.slice(0, dot)}.*`];
  return undefined;
}

/**
 * Parses a predicate. Throws an `ApiError` with every mistake found: `INVALID` for a malformed
 * or undeclared field/operator (`field: "filter.<path>"`), `QUERY_TOO_COMPLEX` past the limits.
 */
export function parsePredicate(input: unknown, options: ParseOptions = {}): Predicate {
  const prefix = options.fieldPrefix ?? 'filter';
  const errors: StandardErrorItem[] = [];
  let comparisons = 0;

  const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
  if (bytes > PREDICATE_LIMITS.bytes) {
    throw new ApiError({
      code: 'QUERY_TOO_COMPLEX',
      field: prefix,
      details: { limit: 'bytes', max: String(PREDICATE_LIMITS.bytes) },
    });
  }

  const fail = (field: string, reason: string, details: Record<string, unknown> = {}): void => {
    errors.push({ code: 'INVALID', field, details: { reason, ...details } });
  };

  function walk(node: unknown, depth: number, field: string): Predicate | undefined {
    if (depth > PREDICATE_LIMITS.depth) {
      throw new ApiError({
        code: 'QUERY_TOO_COMPLEX',
        field,
        details: { limit: 'depth', max: String(PREDICATE_LIMITS.depth) },
      });
    }
    if (!isRecord(node)) {
      fail(field, 'predicate_must_be_an_object');
      return undefined;
    }
    const keys = Object.keys(node);
    const [key] = keys;
    if (keys.length !== 1 || key === undefined) {
      fail(field, 'predicate_needs_exactly_one_key', { keys });
      return undefined;
    }
    const value = node[key];

    if (key === 'and' || key === 'or') {
      if (!Array.isArray(value) || value.length === 0) {
        fail(`${field}.${key}`, 'must_be_a_non_empty_array');
        return undefined;
      }
      const items: Predicate[] = [];
      value.forEach((child: unknown, index) => {
        const parsed = walk(child, depth + 1, `${field}.${key}[${String(index)}]`);
        if (parsed) items.push(parsed);
      });
      return { kind: key, items };
    }
    if (key === 'not') {
      const item = walk(value, depth + 1, `${field}.not`);
      return item ? { kind: 'not', item } : undefined;
    }

    // A comparison: { "<path>": { "<op>": value } }
    const path = key;
    const fieldName = `${prefix}.${path}`;
    if (!/^[A-Za-z_][A-Za-z0-9_-]*(\[\])?(\.[A-Za-z0-9_-]+(\[\])?)*$/.test(path)) {
      fail(fieldName, 'invalid_path');
      return undefined;
    }
    if (!isRecord(value) || Object.keys(value).length !== 1) {
      fail(fieldName, 'comparison_needs_exactly_one_operator');
      return undefined;
    }
    const [op] = Object.keys(value);
    if (op === undefined || !isComparisonOp(op)) {
      fail(fieldName, 'unknown_operator', { operator: op ?? '' });
      return undefined;
    }
    comparisons += 1;
    if (comparisons > PREDICATE_LIMITS.comparisons) {
      throw new ApiError({
        code: 'QUERY_TOO_COMPLEX',
        field: prefix,
        details: { limit: 'comparisons', max: String(PREDICATE_LIMITS.comparisons) },
      });
    }
    if (options.fields) {
      const ops = allowedOps(options.fields, path);
      if (!ops) {
        fail(fieldName, 'field_not_filterable', { allowed: Object.keys(options.fields) });
        return undefined;
      }
      if (!ops.includes(op)) {
        fail(fieldName, 'operator_not_allowed', { operator: op, allowed: [...ops] });
        return undefined;
      }
    }
    const operand = value[op];
    if (
      options.fields &&
      (op === 'in' || op === 'nin') &&
      Array.isArray(operand) &&
      operand.length > PREDICATE_LIMITS.listMembers
    ) {
      errors.push({
        code: 'TOO_MANY_ITEMS',
        field: fieldName,
        details: { max: String(PREDICATE_LIMITS.listMembers) },
      });
      return undefined;
    }
    const checked = checkOperand(op, operand);
    if (checked !== undefined) {
      fail(fieldName, checked, { operator: op });
      return undefined;
    }
    return { kind: 'compare', path, op, value: operand as Scalar | Scalar[] };
  }

  const root = walk(input, 1, prefix);
  if (errors.length > 0 || !root) {
    throw new ApiError(errors.length > 0 ? errors : { code: 'INVALID', field: prefix });
  }
  return root;
}

/** Returns a reason when the operand does not fit the operator. */
function checkOperand(op: ComparisonOp, operand: unknown): string | undefined {
  if (ARRAY_OPS.includes(op)) {
    return Array.isArray(operand) && operand.length > 0 && operand.every(isScalar)
      ? undefined
      : 'operand_must_be_a_non_empty_array_of_scalars';
  }
  if (op === 'between') {
    return Array.isArray(operand) &&
      operand.length === 2 &&
      operand.every((v) => typeof v === 'string' || typeof v === 'number')
      ? undefined
      : 'operand_must_be_a_pair';
  }
  if (op === 'exists' || op === 'is_null') {
    return typeof operand === 'boolean' ? undefined : 'operand_must_be_a_boolean';
  }
  if (op === 'size_gt' || op === 'size_lt') {
    return Number.isInteger(operand) && (operand as number) >= 0
      ? undefined
      : 'operand_must_be_a_non_negative_integer';
  }
  if (op === 'contains' || op === 'starts_with' || op === 'ends_with') {
    return typeof operand === 'string' ? undefined : 'operand_must_be_a_string';
  }
  if (op === 'matches') {
    if (typeof operand !== 'string') return 'operand_must_be_a_string';
    return operand.length <= PREDICATE_LIMITS.regexLength ? undefined : 'pattern_too_long';
  }
  if (SCALAR_OPS.includes(op)) {
    return isScalar(operand) ? undefined : 'operand_must_be_a_scalar';
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Evaluation

/**
 * `matches` is RE2 in the spec (§8.10). JavaScript's engine can backtrack catastrophically, so
 * the caller supplies the engine; without one, a `matches` comparison throws.
 */
export type RegexEngine = (pattern: string) => { test: (text: string) => boolean };

export type EvaluateOptions = { regex?: RegexEngine };

const DECIMAL = /^-?\d+(\.\d+)?$/;

type Decimal = { units: bigint; scale: number };

function toDecimal(value: unknown): Decimal | undefined {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !DECIMAL.test(text)) return undefined;
  const [whole = '0', fraction = ''] = text.split('.');
  return { units: BigInt(`${whole}${fraction}`), scale: fraction.length };
}

function compareDecimals(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.units * 10n ** BigInt(scale - a.scale);
  const right = b.units * 10n ** BigInt(scale - b.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Orders two values: decimals when both read as numbers, text when both are strings. */
function order(a: unknown, b: unknown): number | undefined {
  const left = toDecimal(a);
  const right = toDecimal(b);
  if (left && right) return compareDecimals(left, right);
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return undefined;
}

/** Equality. A number and a numeric string compare as decimals ("500.00" equals 500). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    (typeof a === 'number' && typeof b === 'string') ||
    (typeof a === 'string' && typeof b === 'number')
  ) {
    const left = toDecimal(a);
    const right = toDecimal(b);
    return left !== undefined && right !== undefined && compareDecimals(left, right) === 0;
  }
  return false;
}

/** Values at `path`; `[]` after a segment means any element. Missing path yields no values. */
function valuesAt(document: unknown, path: string): unknown[] {
  let current: unknown[] = [document];
  for (const raw of path.split('.')) {
    const each = raw.endsWith('[]');
    const key = each ? raw.slice(0, -2) : raw;
    const next: unknown[] = [];
    for (const item of current) {
      if (!isRecord(item) || !Object.hasOwn(item, key)) continue;
      const child = item[key];
      if (each) {
        if (Array.isArray(child)) next.push(...(child as unknown[]));
      } else {
        next.push(child);
      }
    }
    current = next;
  }
  return current;
}

function test(op: ComparisonOp, actual: unknown, operand: Scalar | Scalar[], o: EvaluateOptions) {
  const list = Array.isArray(operand) ? operand : [operand];
  switch (op) {
    case 'eq':
      return same(actual, operand);
    case 'neq':
      return !same(actual, operand);
    case 'in':
      return list.some((candidate) => same(actual, candidate));
    case 'nin':
      return !list.some((candidate) => same(actual, candidate));
    case 'gt':
      return (order(actual, operand) ?? Number.NaN) > 0;
    case 'gte':
      return (order(actual, operand) ?? Number.NaN) >= 0;
    case 'lt':
      return (order(actual, operand) ?? Number.NaN) < 0;
    case 'lte':
      return (order(actual, operand) ?? Number.NaN) <= 0;
    case 'between': {
      const [low, high] = list;
      return (order(actual, low) ?? Number.NaN) >= 0 && (order(actual, high) ?? Number.NaN) <= 0;
    }
    case 'contains':
      if (Array.isArray(actual)) return actual.some((item) => same(item, operand));
      return typeof actual === 'string' && typeof operand === 'string' && actual.includes(operand);
    case 'starts_with':
      return (
        typeof actual === 'string' && typeof operand === 'string' && actual.startsWith(operand)
      );
    case 'ends_with':
      return typeof actual === 'string' && typeof operand === 'string' && actual.endsWith(operand);
    case 'matches': {
      if (!o.regex) throw new Error('A "matches" predicate needs a regex engine (RE2).');
      return typeof actual === 'string' && typeof operand === 'string'
        ? o.regex(operand).test(actual)
        : false;
    }
    case 'size_gt':
      return (
        (Array.isArray(actual) || typeof actual === 'string') && actual.length > (operand as number)
      );
    case 'size_lt':
      return (
        (Array.isArray(actual) || typeof actual === 'string') && actual.length < (operand as number)
      );
    case 'exists':
    case 'is_null':
      return false; // handled by the caller: they depend on the path, not a value
  }
}

/**
 * True when `document` satisfies `predicate`. A missing path makes a comparison false, except
 * `exists: false` and `is_null: true`. With `[]` in the path a comparison holds when any element
 * satisfies it.
 */
export function evaluatePredicate(
  predicate: Predicate,
  document: unknown,
  options: EvaluateOptions = {},
): boolean {
  switch (predicate.kind) {
    case 'and':
      return predicate.items.every((item) => evaluatePredicate(item, document, options));
    case 'or':
      return predicate.items.some((item) => evaluatePredicate(item, document, options));
    case 'not':
      return !evaluatePredicate(predicate.item, document, options);
    case 'compare': {
      const values = valuesAt(document, predicate.path);
      if (predicate.op === 'exists') return values.length > 0 === predicate.value;
      if (predicate.op === 'is_null') {
        const isNull = values.length === 0 || values.every((value) => value === null);
        return isNull === predicate.value;
      }
      return values.some((value) => test(predicate.op, value, predicate.value, options));
    }
  }
}
