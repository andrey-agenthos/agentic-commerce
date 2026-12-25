import type { Order } from '@commerce/contracts';

type Line = Order['lines'][number];

/**
 * The lines staff works on: a bundle is a parent line and its components (F18 §8.4), and units are
 * fulfilled, cancelled, returned and refunded on the components.
 */
export function workLines(order: Pick<Order, 'lines'>): Line[] {
  const parents = new Set(order.lines.map((line) => line.bundle_parent_line_id));
  return order.lines.filter((line) => !parents.has(line.id));
}

/** The name of the bundle a component belongs to. */
export function bundleName(order: Pick<Order, 'lines'>, line: Line): string | null {
  if (line.bundle_parent_line_id === null) return null;
  return order.lines.find((entry) => entry.id === line.bundle_parent_line_id)?.product_name ?? null;
}

/**
 * The units of every component when `line` gets `quantity`, in bundle quantities: for a bundle
 * that only comes back whole (BR-F11-24).
 */
export function wholeBundleQuantities(
  order: Pick<Order, 'lines'>,
  line: Line,
  quantity: number,
): Record<string, number> {
  const parent = order.lines.find((entry) => entry.id === line.bundle_parent_line_id);
  if (!parent) return { [line.id]: quantity };
  const perBundle = (entry: Line) => Math.max(1, Math.round(entry.quantity / parent.quantity));
  const bundles = Math.ceil(quantity / perBundle(line));
  return Object.fromEntries(
    order.lines
      .filter((entry) => entry.bundle_parent_line_id === parent.id)
      .map((entry) => [entry.id, bundles * perBundle(entry)]),
  );
}
