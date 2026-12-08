import { decodePublicId, encodePublicId } from '@commerce/contracts';

// F13.2: the predicate grammar of F13 §8.2 — structural and semantic validation (limits, field ×
// operator matrix, value types, id normalisation, money literals) and the three-valued evaluator
// (§8.2.5) over a facts object. The SQL compiler and the materialization (§8.2.8) arrive with F13.4.

export type PredicateKind = 'catalogue' | 'order';
export type Tri = 'true' | 'false' | 'unknown';

export type PredicateIssue = {
  path: string;
  reason: string;
  limit?: number;
  missing_ids?: string[];
};
export type PredicateWarning = {
  code: 'PREDICATE_CURRENCY_MISSING';
  path: string;
  channel_id: string;
};

export const PREDICATE_LIMITS = {
  depth: 6,
  nodes: 100,
  children: 20,
  catalogueList: 1000,
  orderList: 200,
  bytes: 32 * 1024,
} as const;

type FieldKind = 'ids' | 'enum' | 'string' | 'money' | 'integer' | 'boolean' | 'special';
type FieldSpec = {
  ops: readonly string[];
  value: FieldKind;
  /** Prefix of the public id, when `value` is ids. */
  prefix?: string;
  values?: readonly string[];
};

const PRODUCT_KINDS = ['standard', 'gift_card', 'bundle', 'digital', 'service'] as const;
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const SURFACES = ['storefront', 'draft_order', 'order_edit', 'admin_checkout'] as const;

const CATALOGUE_FIELDS: Record<string, FieldSpec> = {
  product: { ops: ['in', 'not_in'], value: 'ids', prefix: 'prd' },
  variant: { ops: ['in', 'not_in'], value: 'ids', prefix: 'var' },
  category: { ops: ['in', 'not_in', 'in_tree', 'not_in_tree'], value: 'ids', prefix: 'cat' },
  primary_category: { ops: ['in', 'in_tree'], value: 'ids', prefix: 'cat' },
  collection: { ops: ['in', 'not_in'], value: 'ids', prefix: 'col' },
  brand: { ops: ['in', 'not_in'], value: 'ids', prefix: 'brd' },
  tag: { ops: ['any_of', 'all_of', 'none_of'], value: 'ids', prefix: 'tag' },
  product_type: { ops: ['in', 'not_in'], value: 'ids', prefix: 'pty' },
  product_kind: { ops: ['in', 'not_in'], value: 'enum', values: PRODUCT_KINDS },
  attribute: {
    ops: ['in', 'not_in', 'any_of', 'all_of', 'eq', 'gt', 'gte', 'lt', 'lte', 'between', 'exists'],
    value: 'special',
  },
  price: { ops: ['gt', 'gte', 'lt', 'lte', 'between'], value: 'money' },
  on_sale: { ops: ['eq'], value: 'boolean' },
  sku: { ops: ['in', 'starts_with'], value: 'string' },
  is_published: { ops: ['eq'], value: 'boolean' },
};

const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte', 'between'] as const;
const ORDER_FIELDS: Record<string, FieldSpec> = {
  subtotal: { ops: NUMERIC_OPS, value: 'money' },
  total_quantity: { ops: [...NUMERIC_OPS, 'eq'], value: 'integer' },
  distinct_products: { ops: ['gte', 'lte', 'eq'], value: 'integer' },
  lines: { ops: ['any', 'all', 'none', 'count_gte'], value: 'special' },
  customer_group: { ops: ['in', 'not_in'], value: 'ids', prefix: 'cgr' },
  segment: { ops: ['in', 'not_in'], value: 'ids', prefix: 'seg' },
  loyalty_tier: { ops: ['in', 'not_in'], value: 'ids', prefix: 'ltr' },
  first_order: { ops: ['eq'], value: 'boolean' },
  customer_orders_count: { ops: ['eq', 'gte', 'lte', 'between'], value: 'integer' },
  customer_authenticated: { ops: ['eq'], value: 'boolean' },
  customer_email_domain: { ops: ['in', 'not_in'], value: 'string' },
  shipping_country: { ops: ['in', 'not_in'], value: 'string' },
  shipping_country_area: { ops: ['in', 'not_in'], value: 'string' },
  shipping_method: { ops: ['in', 'not_in'], value: 'ids', prefix: 'shm' },
  channel: { ops: ['in', 'not_in'], value: 'ids', prefix: 'chn' },
  day_of_week: { ops: ['in'], value: 'enum', values: WEEKDAYS },
  local_time: { ops: ['between'], value: 'special' },
  checkout_metadata: { ops: ['eq', 'in', 'exists'], value: 'special' },
  sales_surface: { ops: ['in'], value: 'enum', values: SURFACES },
};

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEAF_KEYS = new Set([
  'field',
  'op',
  'value',
  'attribute',
  'level',
  'where',
  'min_quantity',
  'min_subtotal',
]);

export type PredicateNode = Record<string, unknown>;

export type ValidationResult = {
  valid: boolean;
  errors: PredicateIssue[];
  warnings: PredicateWarning[];
  /** The predicate with public ids replaced by raw uuids; only meaningful when `valid`. */
  normalized: PredicateNode | null;
};

type Walk = {
  kind: PredicateKind;
  errors: PredicateIssue[];
  nodes: number;
  currencies: Map<string, string[]>;
  channels: { id: string; currency: string }[];
  warnings: PredicateWarning[];
  /** Ids of the entities the predicate names, by public-id prefix (the service checks existence). */
  referenced: Map<string, Set<string>>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function idOf(prefix: string, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const decoded = decodePublicId(prefix, value);
  if (decoded !== undefined) return decoded;
  return UUID.test(value) ? value.toLowerCase() : undefined;
}

function walkNode(
  node: unknown,
  path: string,
  depth: number,
  kind: PredicateKind,
  walk: Walk,
): PredicateNode {
  walk.nodes += 1;
  if (walk.nodes > PREDICATE_LIMITS.nodes) {
    if (walk.nodes === PREDICATE_LIMITS.nodes + 1) {
      walk.errors.push({ path, reason: 'too_many_nodes', limit: PREDICATE_LIMITS.nodes });
    }
    return {};
  }
  if (depth > PREDICATE_LIMITS.depth) {
    walk.errors.push({ path, reason: 'too_deep', limit: PREDICATE_LIMITS.depth });
    return {};
  }
  if (!isObject(node)) {
    walk.errors.push({ path, reason: 'not_an_object' });
    return {};
  }
  for (const combinator of ['and', 'or'] as const) {
    if (combinator in node) {
      if (Object.keys(node).length !== 1) {
        walk.errors.push({ path, reason: 'unexpected_keys' });
      }
      const children = node[combinator];
      if (!Array.isArray(children) || children.length < 1) {
        walk.errors.push({ path: `${path}.${combinator}`, reason: 'needs_children' });
        return {};
      }
      if (children.length > PREDICATE_LIMITS.children) {
        walk.errors.push({
          path: `${path}.${combinator}`,
          reason: 'too_many_children',
          limit: PREDICATE_LIMITS.children,
        });
        return {};
      }
      return {
        [combinator]: children.map((child, index) =>
          walkNode(child, `${path}.${combinator}[${String(index)}]`, depth + 1, kind, walk),
        ),
      };
    }
  }
  if ('not' in node) {
    if (Object.keys(node).length !== 1) walk.errors.push({ path, reason: 'unexpected_keys' });
    return { not: walkNode(node['not'], `${path}.not`, depth + 1, kind, walk) };
  }
  return walkLeaf(node, path, kind, walk);
}

function moneyLiteral(
  value: unknown,
  path: string,
  op: string,
  walk: Walk,
): PredicateNode | undefined {
  if (!isObject(value) || !isObject(value['by_currency'])) {
    walk.errors.push({ path, reason: 'money_expected' });
    return undefined;
  }
  const out: Record<string, string | string[]> = {};
  const byCurrency = value['by_currency'];
  for (const [currency, amount] of Object.entries(byCurrency)) {
    if (!/^[A-Z]{3}$/.test(currency)) {
      walk.errors.push({ path: `${path}.by_currency`, reason: 'invalid_currency' });
      continue;
    }
    if (op === 'between') {
      if (
        !Array.isArray(amount) ||
        amount.length !== 2 ||
        !amount.every((entry) => typeof entry === 'string' && MONEY.test(entry))
      ) {
        walk.errors.push({ path: `${path}.by_currency.${currency}`, reason: 'range_expected' });
        continue;
      }
      if (Number(amount[0]) > Number(amount[1])) {
        walk.errors.push({ path: `${path}.by_currency.${currency}`, reason: 'range_inverted' });
        continue;
      }
      out[currency] = amount as string[];
    } else {
      if (typeof amount !== 'string' || !MONEY.test(amount)) {
        walk.errors.push({ path: `${path}.by_currency.${currency}`, reason: 'amount_expected' });
        continue;
      }
      out[currency] = amount;
    }
  }
  if (Object.keys(out).length === 0 && Object.keys(byCurrency).length === 0) {
    walk.errors.push({ path: `${path}.by_currency`, reason: 'empty' });
  }
  const present = walk.currencies.get(path) ?? [];
  present.push(...Object.keys(out));
  walk.currencies.set(path, present);
  return { by_currency: out };
}

function walkLeaf(
  leaf: Record<string, unknown>,
  path: string,
  kind: PredicateKind,
  walk: Walk,
): PredicateNode {
  for (const key of Object.keys(leaf)) {
    if (!LEAF_KEYS.has(key)) walk.errors.push({ path: `${path}.${key}`, reason: 'unknown_key' });
  }
  const field = leaf['field'];
  const op = leaf['op'];
  if (typeof field !== 'string' || typeof op !== 'string') {
    walk.errors.push({ path, reason: 'field_and_op_required' });
    return {};
  }
  // Order predicates may use catalogue fields only inside `lines.where`.
  const table = kind === 'catalogue' ? CATALOGUE_FIELDS : ORDER_FIELDS;
  const spec = table[field];
  if (!spec) {
    walk.errors.push({
      path: `${path}.field`,
      reason:
        kind === 'order' && field in CATALOGUE_FIELDS
          ? 'catalogue_field_in_order'
          : 'unknown_field',
    });
    return {};
  }
  if (!spec.ops.includes(op)) {
    walk.errors.push({ path: `${path}.op`, reason: 'operator_not_allowed' });
    return {};
  }
  const out: PredicateNode = { field, op };
  const value = leaf['value'];
  const limit = kind === 'catalogue' ? PREDICATE_LIMITS.catalogueList : PREDICATE_LIMITS.orderList;
  const valuePath = `${path}.value`;

  if (field === 'attribute') {
    const attribute = leaf['attribute'];
    if (typeof attribute !== 'string' || attribute.length === 0 || attribute.length > 255) {
      walk.errors.push({ path: `${path}.attribute`, reason: 'attribute_required' });
    } else {
      out['attribute'] = idOf('atr', attribute) ?? attribute;
      const id = idOf('atr', attribute);
      if (id !== undefined) addReferenced(walk, 'atr', id);
    }
    const level = leaf['level'];
    if (level !== undefined) {
      if (level !== 'product' && level !== 'variant' && level !== 'any') {
        walk.errors.push({ path: `${path}.level`, reason: 'invalid_level' });
      } else out['level'] = level;
    }
    if (op === 'exists') {
      if (value !== undefined && typeof value !== 'boolean') {
        walk.errors.push({ path: valuePath, reason: 'boolean_expected' });
      } else if (value !== undefined) out['value'] = value;
    } else if (op === 'between') {
      if (!Array.isArray(value) || value.length !== 2) {
        walk.errors.push({ path: valuePath, reason: 'range_expected' });
      } else out['value'] = value;
    } else if (['in', 'not_in', 'any_of', 'all_of'].includes(op)) {
      if (!Array.isArray(value) || value.length === 0 || value.length > limit) {
        walk.errors.push({ path: valuePath, reason: 'list_expected', limit });
      } else out['value'] = value;
    } else if (value === undefined || value === null || isObject(value) || Array.isArray(value)) {
      walk.errors.push({ path: valuePath, reason: 'scalar_expected' });
    } else out['value'] = value;
    return out;
  }

  if (field === 'lines') {
    if (kind !== 'order') return out;
    const where = leaf['where'];
    if (op === 'count_gte') {
      if (!Number.isInteger(value) || (value as number) < 1) {
        walk.errors.push({ path: valuePath, reason: 'integer_expected' });
      } else out['value'] = value;
    } else if (value !== undefined && typeof value !== 'boolean') {
      walk.errors.push({ path: valuePath, reason: 'boolean_expected' });
    } else if (value !== undefined) out['value'] = value;
    if (where === undefined) walk.errors.push({ path: `${path}.where`, reason: 'where_required' });
    else {
      // `where` is a catalogue predicate over the lines (§8.2.3); it counts toward the shared limits.
      out['where'] = walkNode(where, `${path}.where`, 1, 'catalogue', walk);
    }
    const minQuantity = leaf['min_quantity'];
    if (minQuantity !== undefined) {
      if (
        !Number.isInteger(minQuantity) ||
        (minQuantity as number) < 1 ||
        (minQuantity as number) > 1000
      ) {
        walk.errors.push({ path: `${path}.min_quantity`, reason: 'integer_expected', limit: 1000 });
      } else out['min_quantity'] = minQuantity;
    }
    if (leaf['min_subtotal'] !== undefined) {
      const money = moneyLiteral(leaf['min_subtotal'], `${path}.min_subtotal`, 'gte', walk);
      if (money) out['min_subtotal'] = money;
    }
    return out;
  }

  if (field === 'local_time') {
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      !value.every((entry) => typeof entry === 'string' && TIME.test(entry))
    ) {
      walk.errors.push({ path: valuePath, reason: 'time_range_expected' });
    } else out['value'] = value;
    return out;
  }

  if (field === 'checkout_metadata') {
    if (op === 'in') {
      if (
        !isObject(value) ||
        typeof value['key'] !== 'string' ||
        !Array.isArray(value['value']) ||
        value['value'].length === 0
      ) {
        walk.errors.push({ path: valuePath, reason: 'key_and_values_expected' });
      } else out['value'] = value;
    } else if (!isObject(value) || typeof value['key'] !== 'string' || value['key'].length > 64) {
      walk.errors.push({ path: valuePath, reason: 'key_expected' });
    } else if (op === 'eq' && typeof value['value'] !== 'string') {
      walk.errors.push({ path: valuePath, reason: 'key_and_value_expected' });
    } else out['value'] = value;
    return out;
  }

  switch (spec.value) {
    case 'ids': {
      if (!Array.isArray(value) || value.length === 0) {
        walk.errors.push({ path: valuePath, reason: 'list_expected' });
        break;
      }
      if (value.length > limit) {
        walk.errors.push({ path: valuePath, reason: 'list_too_long', limit });
        break;
      }
      const prefix = spec.prefix ?? '';
      const ids: string[] = [];
      for (const [index, entry] of value.entries()) {
        const id = idOf(prefix, entry);
        if (id === undefined) {
          walk.errors.push({ path: `${valuePath}[${String(index)}]`, reason: 'invalid_id' });
        } else {
          ids.push(id);
          addReferenced(walk, prefix, id);
        }
      }
      out['value'] = ids;
      break;
    }
    case 'enum': {
      const allowed = spec.values ?? [];
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        !value.every((v) => allowed.includes(String(v)))
      ) {
        walk.errors.push({ path: valuePath, reason: 'invalid_value' });
      } else out['value'] = value;
      break;
    }
    case 'string': {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > limit ||
        !value.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 100)
      ) {
        walk.errors.push({ path: valuePath, reason: 'string_list_expected', limit });
      } else out['value'] = value;
      break;
    }
    case 'money': {
      const money = moneyLiteral(value, valuePath, op, walk);
      if (money) out['value'] = money;
      break;
    }
    case 'integer': {
      if (op === 'between') {
        if (
          !Array.isArray(value) ||
          value.length !== 2 ||
          !value.every((v) => Number.isInteger(v) && (v as number) >= 0)
        ) {
          walk.errors.push({ path: valuePath, reason: 'range_expected' });
        } else out['value'] = value;
      } else if (!Number.isInteger(value) || (value as number) < 0) {
        walk.errors.push({ path: valuePath, reason: 'integer_expected' });
      } else out['value'] = value;
      break;
    }
    case 'boolean': {
      if (typeof value !== 'boolean')
        walk.errors.push({ path: valuePath, reason: 'boolean_expected' });
      else out['value'] = value;
      break;
    }
    case 'special':
    default:
      break;
  }
  return out;
}

function addReferenced(walk: Walk, prefix: string, id: string) {
  const set = walk.referenced.get(prefix) ?? new Set<string>();
  set.add(id);
  walk.referenced.set(prefix, set);
}

export type ValidateOptions = {
  kind: PredicateKind;
  /** The channels the rule participates in; a money leaf lacking one of their currencies warns (BR-F13-04). */
  channels?: { id: string; currency: string }[];
  fieldPath?: string;
};

export type ValidationWithReferences = ValidationResult & {
  /** Public-id prefix → raw uuids named by the predicate. */
  referenced: Record<string, string[]>;
};

/** Validates one predicate against the grammar, limits and field matrix (§8.2). */
export function validatePredicate(
  predicate: unknown,
  options: ValidateOptions,
): ValidationWithReferences {
  const path = options.fieldPath ?? 'predicate';
  const walk: Walk = {
    kind: options.kind,
    errors: [],
    nodes: 0,
    currencies: new Map(),
    channels: options.channels ?? [],
    warnings: [],
    referenced: new Map(),
  };
  const bytes = Buffer.byteLength(JSON.stringify(predicate ?? null));
  if (bytes > PREDICATE_LIMITS.bytes) {
    walk.errors.push({ path, reason: 'too_large', limit: PREDICATE_LIMITS.bytes });
    return { valid: false, errors: walk.errors, warnings: [], normalized: null, referenced: {} };
  }
  const normalized = walkNode(predicate, path, 1, options.kind, walk);
  for (const [leafPath, currencies] of walk.currencies) {
    for (const channel of walk.channels) {
      if (!currencies.includes(channel.currency)) {
        walk.warnings.push({
          code: 'PREDICATE_CURRENCY_MISSING',
          path: leafPath,
          channel_id: channel.id,
        });
      }
    }
  }
  const referenced = Object.fromEntries(
    [...walk.referenced].map(([prefix, ids]) => [prefix, [...ids]]),
  );
  return {
    valid: walk.errors.length === 0,
    errors: walk.errors,
    warnings: walk.warnings,
    normalized: walk.errors.length === 0 ? normalized : null,
    referenced,
  };
}

/** A predicate with its raw uuids shown as public ids again (API output). */
export function publicPredicate(node: unknown, kind: PredicateKind = 'catalogue'): unknown {
  if (Array.isArray(node)) return node.map((entry) => publicPredicate(entry, kind));
  if (!isObject(node)) return node;
  const table = kind === 'catalogue' ? CATALOGUE_FIELDS : ORDER_FIELDS;
  const out: Record<string, unknown> = {};
  const spec = typeof node['field'] === 'string' ? table[node['field']] : undefined;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'value' && spec?.value === 'ids' && Array.isArray(value)) {
      out[key] = (value as unknown[]).map((id) =>
        UUID.test(String(id)) ? encodePublicId(spec.prefix ?? '', String(id)) : id,
      );
    } else if (key === 'where') {
      out[key] = publicPredicate(value, 'catalogue');
    } else if (key === 'attribute' && typeof value === 'string' && UUID.test(value)) {
      out[key] = encodePublicId('atr', value);
    } else {
      out[key] = publicPredicate(value, kind);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Three-valued evaluation (§8.2.5)

export type Facts = {
  /** The value of a field for the unit/checkout under evaluation; `undefined` means unknown. */
  get(field: string, leaf: PredicateNode): unknown;
  currency: string;
  /**
   * Evaluates a leaf whose semantics are more than a comparison (`lines`, `subtotal` in exact money,
   * `checkout_metadata`); `undefined` falls back to the generic comparison of `get`.
   */
  leaf?(field: string, leaf: PredicateNode): Tri | undefined;
};

const and3 = (values: Tri[]): Tri =>
  values.includes('false') ? 'false' : values.includes('unknown') ? 'unknown' : 'true';
const or3 = (values: Tri[]): Tri =>
  values.includes('true') ? 'true' : values.includes('unknown') ? 'unknown' : 'false';
const not3 = (value: Tri): Tri =>
  value === 'true' ? 'false' : value === 'false' ? 'true' : 'unknown';

const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

function compareNumber(op: string, actual: number, expected: unknown, currency?: string): Tri {
  let target = expected;
  if (isObject(expected) && isObject(expected['by_currency'])) {
    target = expected['by_currency'][currency ?? ''];
    if (target === undefined) return 'false';
  }
  const num = (v: unknown) => Number(v);
  switch (op) {
    case 'eq':
      return actual === num(target) ? 'true' : 'false';
    case 'gt':
      return actual > num(target) ? 'true' : 'false';
    case 'gte':
      return actual >= num(target) ? 'true' : 'false';
    case 'lt':
      return actual < num(target) ? 'true' : 'false';
    case 'lte':
      return actual <= num(target) ? 'true' : 'false';
    case 'between': {
      const [low, high] = asList(target).map(num);
      return low !== undefined && high !== undefined && actual >= low && actual <= high
        ? 'true'
        : 'false';
    }
    default:
      return 'unknown';
  }
}

function minutesOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

/** Evaluates a validated predicate; a leaf whose fact is absent is `unknown`. */
export function evaluatePredicate(node: PredicateNode, facts: Facts): Tri {
  if (Array.isArray(node['and'])) {
    return and3((node['and'] as PredicateNode[]).map((child) => evaluatePredicate(child, facts)));
  }
  if (Array.isArray(node['or'])) {
    return or3((node['or'] as PredicateNode[]).map((child) => evaluatePredicate(child, facts)));
  }
  if (isObject(node['not'])) return not3(evaluatePredicate(node['not'], facts));
  const field = String(node['field']);
  const op = String(node['op']);
  const special = facts.leaf?.(field, node);
  if (special !== undefined) return special;
  const actual = facts.get(field, node);
  if (actual === undefined) return 'unknown';
  const value = node['value'];
  if (field === 'local_time' && op === 'between' && typeof actual === 'string') {
    const [from = '00:00', to = '00:00'] = asList(value).map(String);
    const now = minutesOf(actual);
    const start = minutesOf(from);
    const end = minutesOf(to);
    // The range wraps midnight when start > end (§8.2.3).
    return (start <= end ? now >= start && now <= end : now >= start || now <= end)
      ? 'true'
      : 'false';
  }
  const has = (needle: unknown) => asList(actual).includes(needle);
  switch (op) {
    case 'in':
      if (field === 'local_time') return 'unknown';
      return asList(value).some((entry) => has(entry)) ? 'true' : 'false';
    case 'not_in':
      return asList(value).some((entry) => has(entry)) ? 'false' : 'true';
    case 'in_tree':
      // The facts of tree fields carry the ancestors of every category of the product.
      return asList(value).some((entry) => has(entry)) ? 'true' : 'false';
    case 'not_in_tree':
      return asList(value).some((entry) => has(entry)) ? 'false' : 'true';
    case 'any_of':
      return asList(value).some((entry) => has(entry)) ? 'true' : 'false';
    case 'all_of':
      return asList(value).every((entry) => has(entry)) ? 'true' : 'false';
    case 'none_of':
      return asList(value).some((entry) => has(entry)) ? 'false' : 'true';
    case 'starts_with':
      return asList(value).some((entry) => (actual as string).startsWith(String(entry)))
        ? 'true'
        : 'false';
    case 'exists':
      return (value === false) === (actual === null) ? 'true' : 'false';
    case 'eq':
      if (typeof actual === 'number') return compareNumber('eq', actual, value, facts.currency);
      return actual === value ? 'true' : 'false';
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
    case 'between':
      if (field === 'local_time' || typeof actual !== 'number') return 'unknown';
      return compareNumber(op, actual, value, facts.currency);
    default:
      break;
  }
  return 'unknown';
}
