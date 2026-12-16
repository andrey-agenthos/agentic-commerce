// The predicate grammar of F13 §8.2 as the condition builder sees it: which fields it can edit,
// their operators and value kinds, and immutable edits of the JSON tree. Fields the builder has no
// editor for (attribute, lines, checkout_metadata, segment, loyalty_tier, shipping_method) stay
// editable as JSON.

export type PredicateKind = 'catalogue' | 'order';
export type Json = unknown;
export type Node = Record<string, unknown>;

export type ValueKind =
  'ids' | 'enum' | 'strings' | 'money' | 'integer' | 'boolean' | 'time_range' | 'channels';

/** The entity an id field searches (its `*.list` operation). */
export type IdEntity =
  | 'product'
  | 'variant'
  | 'category'
  | 'collection'
  | 'brand'
  | 'tag'
  | 'product_type'
  | 'customer_group';

export type FieldSpec = {
  ops: readonly string[];
  value: ValueKind;
  entity?: IdEntity;
  values?: readonly string[];
};

export const PRODUCT_KINDS = ['standard', 'gift_card', 'bundle', 'digital', 'service'] as const;
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const SURFACES = ['storefront', 'draft_order', 'order_edit', 'admin_checkout'] as const;
const NUMERIC = ['gt', 'gte', 'lt', 'lte', 'between'] as const;

export const CATALOGUE_FIELDS: Record<string, FieldSpec> = {
  product: { ops: ['in', 'not_in'], value: 'ids', entity: 'product' },
  variant: { ops: ['in', 'not_in'], value: 'ids', entity: 'variant' },
  category: { ops: ['in_tree', 'in', 'not_in', 'not_in_tree'], value: 'ids', entity: 'category' },
  primary_category: { ops: ['in', 'in_tree'], value: 'ids', entity: 'category' },
  collection: { ops: ['in', 'not_in'], value: 'ids', entity: 'collection' },
  brand: { ops: ['in', 'not_in'], value: 'ids', entity: 'brand' },
  tag: { ops: ['any_of', 'all_of', 'none_of'], value: 'ids', entity: 'tag' },
  product_type: { ops: ['in', 'not_in'], value: 'ids', entity: 'product_type' },
  product_kind: { ops: ['in', 'not_in'], value: 'enum', values: PRODUCT_KINDS },
  price: { ops: NUMERIC, value: 'money' },
  on_sale: { ops: ['eq'], value: 'boolean' },
  sku: { ops: ['in', 'starts_with'], value: 'strings' },
  is_published: { ops: ['eq'], value: 'boolean' },
};

export const ORDER_FIELDS: Record<string, FieldSpec> = {
  subtotal: { ops: NUMERIC, value: 'money' },
  total_quantity: { ops: [...NUMERIC, 'eq'], value: 'integer' },
  distinct_products: { ops: ['gte', 'lte', 'eq'], value: 'integer' },
  customer_group: { ops: ['in', 'not_in'], value: 'ids', entity: 'customer_group' },
  first_order: { ops: ['eq'], value: 'boolean' },
  customer_orders_count: { ops: ['eq', 'gte', 'lte', 'between'], value: 'integer' },
  customer_authenticated: { ops: ['eq'], value: 'boolean' },
  customer_email_domain: { ops: ['in', 'not_in'], value: 'strings' },
  shipping_country: { ops: ['in', 'not_in'], value: 'strings' },
  shipping_country_area: { ops: ['in', 'not_in'], value: 'strings' },
  channel: { ops: ['in', 'not_in'], value: 'channels' },
  day_of_week: { ops: ['in'], value: 'enum', values: WEEKDAYS },
  local_time: { ops: ['between'], value: 'time_range' },
  sales_surface: { ops: ['in'], value: 'enum', values: SURFACES },
};

export const fieldsOf = (kind: PredicateKind) =>
  kind === 'catalogue' ? CATALOGUE_FIELDS : ORDER_FIELDS;

/** "All products": the catalogue predicate a catalogue rule needs when nothing narrows it. */
export const ALL_PRODUCTS: Node = { field: 'is_published', op: 'eq', value: true };

export const isRecord = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export type GroupNode = { and: Json[] } | { or: Json[] };

export const groupOp = (node: Json): 'and' | 'or' | null => {
  if (!isRecord(node)) return null;
  if (Array.isArray(node.and)) return 'and';
  if (Array.isArray(node.or)) return 'or';
  return null;
};
export const childrenOf = (node: Json): Json[] => {
  const op = groupOp(node);
  return op && isRecord(node) ? (node[op] as Json[]) : [];
};
export const isNot = (node: Json): node is { not: Json } => isRecord(node) && 'not' in node;
export const isLeaf = (node: Json): node is Node =>
  isRecord(node) && typeof node.field === 'string';

/** Can the builder show this leaf (a known field with a known operator)? */
export function leafEditable(kind: PredicateKind, node: Json): boolean {
  if (!isLeaf(node)) return false;
  const spec = fieldsOf(kind)[node.field as string];
  return spec !== undefined && spec.ops.includes(node.op as string);
}

/** Can the whole tree be shown in the builder, or only as JSON? */
export function builderCanShow(kind: PredicateKind, node: Json, depth = 1): boolean {
  if (node === null) return true;
  if (depth > 6) return false;
  const op = groupOp(node);
  if (op) return childrenOf(node).every((child) => builderCanShow(kind, child, depth + 1));
  if (isNot(node)) return builderCanShow(kind, node.not, depth + 1);
  return leafEditable(kind, node);
}

/** The default value of a leaf for a field and operator. */
export function defaultValue(spec: FieldSpec, op: string, currencies: readonly string[]): Json {
  switch (spec.value) {
    case 'ids':
    case 'enum':
    case 'strings':
    case 'channels':
      return op === 'starts_with' ? '' : [];
    case 'money':
      return {
        by_currency: Object.fromEntries(
          currencies.map((code) => [code, op === 'between' ? ['', ''] : '']),
        ),
      };
    case 'integer':
      return op === 'between' ? [0, 0] : 0;
    case 'boolean':
      return true;
    case 'time_range':
      return ['17:00', '20:00'];
  }
}

export function newLeaf(kind: PredicateKind, field: string, currencies: readonly string[]): Node {
  const spec = fieldsOf(kind)[field];
  if (!spec) throw new Error(`unknown predicate field ${field}`);
  const op = spec.ops[0] ?? 'eq';
  return { field, op, value: defaultValue(spec, op, currencies) };
}

/** Changing the operator keeps the value when its shape still fits. */
export function withOperator(
  kind: PredicateKind,
  leaf: Node,
  op: string,
  currencies: readonly string[],
): Node {
  const spec = fieldsOf(kind)[leaf.field as string];
  if (!spec) return { ...leaf, op };
  const ranged = (value: string) => value === 'between';
  const sameShape =
    ranged(op) === ranged(leaf.op as string) &&
    (op === 'starts_with') === (leaf.op === 'starts_with');
  return { ...leaf, op, value: sameShape ? leaf.value : defaultValue(spec, op, currencies) };
}

/** A path into the tree: child indexes, `-1` stepping into a `not`. */
export type Path = readonly number[];

export function nodeAt(root: Json, path: Path): Json {
  let node = root;
  for (const step of path) {
    node = step === -1 ? (isNot(node) ? node.not : null) : childrenOf(node)[step];
  }
  return node;
}

/** Replace the node at `path`; `null` removes it from its group. Empty groups disappear. */
export function replaceAt(root: Json, path: Path, next: Json): Json {
  if (path.length === 0) return next;
  const [step, ...rest] = path;
  if (step === -1) {
    if (!isNot(root)) return root;
    const inner = replaceAt(root.not, rest, next);
    return inner === null ? null : { not: inner };
  }
  const op = groupOp(root);
  if (!op || step === undefined) return root;
  const children = [...childrenOf(root)];
  const replaced = replaceAt(children[step], rest, next);
  if (replaced === null) children.splice(step, 1);
  else children[step] = replaced;
  return children.length === 0 ? null : { [op]: children };
}

/** Add a child to the group at `path`; a non-group root is wrapped in an `and` first. */
export function appendAt(root: Json, path: Path, child: Json): Json {
  if (root === null) return { and: [child] };
  const target = nodeAt(root, path);
  if (groupOp(target) === null) {
    return replaceAt(root, path, { and: [target, child] }) ?? { and: [child] };
  }
  const op = groupOp(target) ?? 'and';
  return replaceAt(root, path, { [op]: [...childrenOf(target), child] }) ?? { and: [child] };
}

export function toggleGroupOp(root: Json, path: Path): Json {
  const target = nodeAt(root, path);
  const op = groupOp(target);
  if (!op) return root;
  return replaceAt(root, path, { [op === 'and' ? 'or' : 'and']: childrenOf(target) }) ?? root;
}

/** The root the builder edits is always a group, so "Add condition" has somewhere to go. */
export function asGroup(node: Json): Json {
  if (node === null) return null;
  return groupOp(node) ? node : { and: [node] };
}

/** A group with one child collapses to the child when saved. */
export function simplify(node: Json): Json {
  if (node === null) return null;
  const op = groupOp(node);
  if (op) {
    const children = childrenOf(node)
      .map((child) => simplify(child))
      .filter((child) => child !== null);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0] ?? null;
    return { [op]: children };
  }
  if (isNot(node)) {
    const inner = simplify(node.not);
    return inner === null ? null : { not: inner };
  }
  return node;
}

/** Count of leaves; the builder shows "3 conditions". */
export function leafCount(node: Json): number {
  if (node === null) return 0;
  if (groupOp(node)) return childrenOf(node).reduce<number>((sum, c) => sum + leafCount(c), 0);
  if (isNot(node)) return leafCount(node.not);
  return 1;
}

/** A predicate as the API takes it: an object, or null. */
export const asPredicate = (node: Json): Node | null => (isRecord(node) ? node : null);
