import { type schema } from '@commerce/db';

// Bundles in an order (F18 §8.4 "Bundle parent line quantities", BR-F18-41, F11 BR-F11-24): a
// bundle is a parent line and its component lines. Stock, fulfillments, returns and refunds work on
// the components; the parent only shows how many whole bundles they make up.

type LineRow = schema.OrderLineRow;

const QUANTITIES = [
  'quantity_fulfilled',
  'quantity_in_pending_fulfillments',
  'quantity_returned',
  'quantity_refunded',
  'quantity_cancelled',
] as const;

/** The lines that are bundle parents. */
export function bundleParents(lines: readonly LineRow[]): Set<string> {
  return new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
}

/** Component units in one bundle. */
const perBundle = (child: LineRow, parent: LineRow) =>
  Math.max(1, Math.round(child.quantity / Math.max(1, parent.quantity)));

/** §8.4: a parent's quantities are the whole bundles its components make up (display only). */
export function withParentQuantities(lines: readonly LineRow[]): LineRow[] {
  const parents = bundleParents(lines);
  if (parents.size === 0) return [...lines];
  return lines.map((line) => {
    if (!parents.has(line.id)) return line;
    const children = lines.filter((child) => child.bundle_parent_line_id === line.id);
    const whole = (key: (typeof QUANTITIES)[number]) =>
      Math.min(...children.map((child) => Math.floor(child[key] / perBundle(child, line))));
    return { ...line, ...Object.fromEntries(QUANTITIES.map((key) => [key, whole(key)])) };
  });
}

export type BundleShortfall = { parent: LineRow; line: LineRow; required: number; given: number };

/**
 * The first component whose units do not match the others: when `wanted` holds units of a bundle,
 * every component must come in the quantity of the same number of whole bundles, or all it has
 * left (`left`). Null when every bundle is whole. `parentsOf` limits the check to some bundles,
 * `counts` to some components.
 */
export function bundleShortfall(
  lines: readonly LineRow[],
  wanted: ReadonlyMap<string, number>,
  left: (line: LineRow) => number,
  options: {
    parentsOf?: (parent: LineRow) => boolean;
    counts?: (child: LineRow) => boolean;
  } = {},
): BundleShortfall | null {
  const parents = bundleParents(lines);
  for (const parent of lines) {
    if (!parents.has(parent.id) || options.parentsOf?.(parent) === false) continue;
    const children = lines.filter(
      (child) => child.bundle_parent_line_id === parent.id && options.counts?.(child) !== false,
    );
    const given = (child: LineRow) => wanted.get(child.id) ?? 0;
    const bundles = Math.max(
      0,
      ...children.map((child) => Math.ceil(given(child) / perBundle(child, parent))),
    );
    for (const child of children) {
      const required = Math.min(left(child), bundles * perBundle(child, parent));
      if (given(child) !== required) {
        return { parent, line: child, required, given: given(child) };
      }
    }
  }
  return null;
}
