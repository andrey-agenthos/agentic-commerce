import type { JourneyGraph, JourneyLayout, JourneyNode } from '@commerce/contracts';
import { openEnds, shownPorts, targetOf, type Output } from './graph';

/** Sizes of the cards on the canvas; fixed, so the diagram can be laid out before it is drawn. */
export const CARD_WIDTH = 240;
export const CARD_HEIGHT = 56;
/** The strip with the path names under a step that branches. */
export const PORTS_HEIGHT = 26;
/** Space between a card and the one under it: room for the line and its "+". */
export const ROW_GAP = 72;
/** How far under an open output its "+" stands. */
export const STUB_DROP = 30;
/** How close a dragged step must be to a line or an open end to go there. */
const REACH = 60;

export type Point = { x: number; y: number };
export type Positions = Map<string, Point>;

export const cardHeight = (graph: JourneyGraph, node: JourneyNode) =>
  CARD_HEIGHT + (shownPorts(graph, node).length > 1 ? PORTS_HEIGHT : 0);

type View = { x: number; y: number; zoom: number; width: number; height: number };
type Box = Point & { width: number; height: number };

/**
 * Whether the overview map, in the bottom right corner, only gets in the way: every card is on
 * screen, so there is nowhere to go, and one of them is under it.
 */
export function mapInTheWay(
  cards: readonly Box[],
  view: View,
  map: { width: number; height: number },
) {
  let covered = false;
  for (const card of cards) {
    const left = card.x * view.zoom + view.x;
    const top = card.y * view.zoom + view.y;
    const right = left + card.width * view.zoom;
    const bottom = top + card.height * view.zoom;
    if (left < 0 || top < 0 || right > view.width || bottom > view.height) return false;
    if (right > view.width - map.width && bottom > view.height - map.height) covered = true;
  }
  return covered;
}

/** Where output `index` of `count` leaves a card, from its left edge. */
export const portOffset = (index: number, count: number) => (CARD_WIDTH * (index + 0.5)) / count;

/** The point an output leaves its card from, on the canvas. */
export function portPoint(graph: JourneyGraph, positions: Positions, output: Output): Point | null {
  const node = graph.nodes.find((candidate) => candidate.id === output.from);
  const at = positions.get(output.from);
  if (!node || !at) return null;
  const ports = shownPorts(graph, node);
  const index = Math.max(0, ports.indexOf(output.port));
  return { x: at.x + portOffset(index, ports.length), y: at.y + cardHeight(graph, node) };
}

/**
 * Where every card stands: where the merchant put it, else (never arranged by hand) where the
 * graph says, else where the automatic layout puts it. A step added to an arranged diagram
 * stands to the step before it as the automatic layout would have it.
 */
export function resolvePositions(
  graph: JourneyGraph,
  layout: JourneyLayout | null,
  automatic: Positions,
): Positions {
  const stored = new Map<string, Point>();
  for (const node of graph.nodes) {
    const kept = layout ? layout[node.id] : node.position;
    if (kept) stored.set(node.id, kept);
  }
  if (stored.size === 0) return automatic;
  const positions = new Map(stored);
  const parentOf = (id: string) => graph.edges.find((edge) => edge.to === id)?.from;
  const place = (id: string, seen: Set<string>): Point | undefined => {
    const known = positions.get(id);
    if (known) return known;
    const own = automatic.get(id);
    const parent = parentOf(id);
    if (!own || !parent || seen.has(id)) return own;
    const above = place(parent, seen.add(id));
    const aboveOwn = automatic.get(parent);
    if (!above || !aboveOwn) return own;
    const point = { x: above.x + own.x - aboveOwn.x, y: above.y + own.y - aboveOwn.y };
    positions.set(id, point);
    return point;
  };
  for (const node of graph.nodes) {
    const point = place(node.id, new Set());
    if (point) positions.set(node.id, point);
  }
  return positions;
}

export const toLayout = (positions: Positions): JourneyLayout =>
  Object.fromEntries(
    [...positions].map(([id, { x, y }]) => [id, { x: Math.round(x), y: Math.round(y) }]),
  );

/**
 * A step put on a line of a diagram arranged by hand: it takes the place of the step that
 * followed, which moves down with everything under it.
 */
export function makeRoom(
  graph: JourneyGraph,
  layout: JourneyLayout,
  output: Output,
  id: string,
): JourneyLayout {
  const next = targetOf(graph, output.from, output.port);
  const place = next ? layout[next] : undefined;
  if (!next || !place) return layout;
  const below = new Set<string>();
  const queue = [next];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (below.has(current)) continue;
    below.add(current);
    queue.push(...graph.edges.filter((edge) => edge.from === current).map((edge) => edge.to));
  }
  const shift = CARD_HEIGHT + PORTS_HEIGHT + ROW_GAP;
  const moved: JourneyLayout = { ...layout, [id]: place };
  for (const node of below) {
    const at = layout[node];
    if (at) moved[node] = { x: at.x, y: at.y + shift };
  }
  return moved;
}

function distanceToSegment(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

/**
 * The line or open end a step dropped at `point` goes to: the nearest one within reach, or the
 * card it is dropped on. Null on empty canvas.
 */
export function dropTarget(graph: JourneyGraph, positions: Positions, point: Point): Output | null {
  const on = graph.nodes.find((node) => {
    const at = positions.get(node.id);
    return (
      at !== undefined &&
      point.x >= at.x &&
      point.x <= at.x + CARD_WIDTH &&
      point.y >= at.y &&
      point.y <= at.y + cardHeight(graph, node)
    );
  });
  if (on) return { from: on.id, port: shownPorts(graph, on)[0] as string };
  let best: { output: Output; distance: number } | null = null;
  const consider = (output: Output, distance: number) => {
    if (distance <= REACH && (!best || distance < best.distance)) best = { output, distance };
  };
  for (const node of graph.nodes) {
    for (const port of shownPorts(graph, node)) {
      const output = { from: node.id, port };
      const from = portPoint(graph, positions, output);
      if (!from) continue;
      const next = targetOf(graph, node.id, port);
      const to = next ? positions.get(next) : undefined;
      if (!to) continue;
      const end = { x: to.x + CARD_WIDTH / 2, y: to.y };
      const middle = (from.y + end.y) / 2;
      const corners = [from, { x: from.x, y: middle }, { x: end.x, y: middle }, end];
      for (let i = 1; i < corners.length; i += 1) {
        consider(output, distanceToSegment(point, corners[i - 1] as Point, corners[i] as Point));
      }
    }
  }
  for (const output of openEnds(graph)) {
    const from = portPoint(graph, positions, output);
    if (from) consider(output, Math.hypot(point.x - from.x, point.y - from.y - STUB_DROP));
  }
  return (best as { output: Output } | null)?.output ?? null;
}
