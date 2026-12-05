import { ApiError } from './errors.js';
import type { Operation, OperationKind, Surface } from './registry.js';

/**
 * Query cost (F04 §8.5): an integer computed from the operation and its input before it runs.
 * The gateway charges it to the cost bucket and refuses a request above the surface's maximum.
 */

/** A relation an operation can expand (`expand[]`, includes, nested selections). */
export type RelationCost = {
  /** A to-many relation (`first` items, default 20). Default: false, one item. */
  connection?: boolean;
  /** Default 1. */
  baseCost?: number;
  /** Relations of the related resource, for dotted paths like `variants.media`. */
  relations?: Readonly<Record<string, RelationCost>>;
};

/** What an operation declares about its cost. Everything is optional; reads cost 1 by default. */
export type OperationCost = {
  /** Overrides the default for its kind (exports: 50). */
  base?: number;
  /** The operation calls a synchronous extension (+5). */
  callsSyncExtension?: boolean;
  relations?: Readonly<Record<string, RelationCost>>;
};

export const DEFAULT_ITEMS = 20;
export const MUTATION_COST = 10;
export const BULK_ITEM_COST = 2;
export const SEARCH_COST = 5;
export const SYNC_EXTENSION_COST = 5;

export const QUERY_LIMITS = {
  admin: { maxCost: 1_000, maxDepth: 8 },
  org: { maxCost: 1_000, maxDepth: 8 },
  storefront: { maxCost: 500, maxDepth: 6 },
} as const satisfies Record<Surface, { maxCost: number; maxDepth: number }>;

const READ_KINDS: readonly OperationKind[] = ['get', 'list', 'read_action'];

type Selection = { first: number | undefined; children: Map<string, Selection> };

function positiveInt(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number > 0 ? number : undefined;
}

/**
 * The relations a request selects, merged into a tree so a shared prefix is charged once.
 * `expand` is a list of dotted paths (or a comma-separated string in a query string). A path
 * sizes its connection with a `:first` suffix (`variants:100`, `variants.media:5`), an item may
 * also be `{ path, first }`. Paths the operation does not declare are
 * ignored here: the operation's own input schema decides whether they are valid.
 */
function selectionOf(operation: Operation, input: Record<string, unknown>): Selection {
  const root: Selection = { first: undefined, children: new Map() };
  const raw = input['expand'];
  const items: unknown[] =
    typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? (raw as unknown[]) : [];
  for (const item of items) {
    let path = '';
    let first: number | undefined;
    if (typeof item === 'string') {
      const [name = '', size] = item.trim().split(':');
      path = name;
      first = positiveInt(size);
    } else if (typeof item === 'object' && item !== null) {
      const named = (item as { path?: unknown }).path;
      path = typeof named === 'string' ? named : '';
      first = positiveInt((item as { first?: unknown }).first);
    }
    if (path === '') continue;
    let node = root;
    let declared: Readonly<Record<string, RelationCost>> | undefined = operation.cost.relations;
    const segments = path.split('.');
    for (const [index, name] of segments.entries()) {
      const relation: RelationCost | undefined = declared?.[name];
      if (!relation) break;
      let child = node.children.get(name);
      if (!child) {
        child = { first: undefined, children: new Map() };
        node.children.set(name, child);
      }
      if (index === segments.length - 1 && first !== undefined) child.first = first;
      node = child;
      declared = relation.relations;
    }
  }
  return root;
}

function depthOf(selection: Selection): number {
  let deepest = 0;
  for (const child of selection.children.values()) deepest = Math.max(deepest, 1 + depthOf(child));
  return deepest;
}

function relationsCost(
  selection: Selection,
  declared: Readonly<Record<string, RelationCost>> | undefined,
  parentItems: number,
): number {
  let cost = 0;
  for (const [name, child] of selection.children) {
    const relation = declared?.[name];
    if (!relation) continue;
    const items = relation.connection ? (child.first ?? DEFAULT_ITEMS) : 1;
    cost += parentItems * ((relation.baseCost ?? 1) + Math.ceil(items / 10));
    cost += relationsCost(child, relation.relations, Math.min(parentItems * items, 1e12));
  }
  return cost;
}

export type QueryCostOptions = {
  /** The items a list really returned: the estimate becomes the actual cost (`X-Query-Cost`). */
  returnedItems?: number | undefined;
};

/**
 * `query_cost` of 8.5. Reads cost 1, mutations 10, bulk mutations 10 + 2 per item of `input.items`,
 * a list adds 1 per 10 items requested (`first`/`last`, default 20), every expanded relation adds
 * `parent items × (base + 1 per 10 items)`, a full-text `search` adds 5 and a synchronous extension 5.
 * Throws `QUERY_TOO_COMPLEX` when the selection is deeper than the surface allows.
 */
export function queryCost(
  operation: Operation,
  input: Record<string, unknown>,
  options: QueryCostOptions = {},
): number {
  const limits = QUERY_LIMITS[operation.surface];
  const selection = selectionOf(operation, input);
  const depth = depthOf(selection);
  if (depth > limits.maxDepth) {
    throw new ApiError({
      code: 'QUERY_TOO_COMPLEX',
      details: { depth, max_depth: limits.maxDepth },
    });
  }

  const reads = READ_KINDS.includes(operation.kind);
  const bulkItems = Array.isArray(input['items']) ? (input['items'] as unknown[]).length : 0;
  let cost =
    operation.cost.base ??
    (reads ? 1 : operation.bulk ? MUTATION_COST + BULK_ITEM_COST * bulkItems : MUTATION_COST);

  let parentItems = 1;
  if (operation.kind === 'list') {
    const requested = positiveInt(input['first']) ?? positiveInt(input['last']) ?? DEFAULT_ITEMS;
    parentItems = options.returnedItems === undefined ? requested : options.returnedItems;
    cost += Math.ceil(parentItems / 10);
  }
  cost += relationsCost(selection, operation.cost.relations, parentItems);

  const search = input['search'];
  if (typeof search === 'string' && search !== '') cost += SEARCH_COST;
  if (operation.cost.callsSyncExtension) cost += SYNC_EXTENSION_COST;
  return Math.min(Math.ceil(cost), Number.MAX_SAFE_INTEGER);
}

/**
 * The estimate, or `QUERY_COST_EXCEEDED` (400, `details.cost`/`max`) when one request costs more
 * than the surface allows. Call it before anything is charged: a refused request consumes nothing.
 */
export function estimateQueryCost(operation: Operation, input: Record<string, unknown>): number {
  const cost = queryCost(operation, input);
  const max = QUERY_LIMITS[operation.surface].maxCost;
  if (cost > max) throw new ApiError({ code: 'QUERY_COST_EXCEEDED', details: { cost, max } });
  return cost;
}

/** The cost after the run, from what a list really returned. Never below 1. */
export function actualQueryCost(
  operation: Operation,
  input: Record<string, unknown>,
  output: unknown,
): number {
  const items = (output as { items?: unknown } | null)?.items;
  const returnedItems =
    operation.kind === 'list' && Array.isArray(items) ? (items as unknown[]).length : undefined;
  return Math.max(1, queryCost(operation, input, { returnedItems }));
}
