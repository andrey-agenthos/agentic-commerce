import { JOURNEY_NODE_PORTS, type JourneyGraph, type JourneyNode } from '@commerce/contracts';

/** The steps the editor can add (§12.0.3). */
export const STEP_TYPES = ['send_email', 'delay', 'condition', 'issue_coupon'] as const;
export type StepType = (typeof STEP_TYPES)[number];

/** The way on through a step: where the path continues when a step is put in or taken out. */
export const mainPort = (type: string) => (type === 'condition' ? 'true' : 'next');

export const targetOf = (graph: JourneyGraph, from: string, port: string): string | undefined =>
  graph.edges.find((edge) => edge.from === from && edge.port === port)?.to;

/** The ports drawn as separate paths under a step; more than one makes it branch. */
export function shownPorts(graph: JourneyGraph, node: JourneyNode): string[] {
  if (node.type === 'condition') return ['true', 'false'];
  if (node.type === 'issue_coupon') return ['next', 'limited'];
  // A path set through the API stays visible.
  if (node.type === 'send_email' && targetOf(graph, node.id, 'not_sent')) {
    return ['next', 'not_sent'];
  }
  return ['next'];
}

const DEFAULT_CONFIG: Record<StepType, Record<string, unknown>> = {
  send_email: {},
  delay: { mode: 'duration', duration: { amount: 1, unit: 'day' } },
  condition: {},
  issue_coupon: { validity_days: 7 },
};

function freeId(graph: JourneyGraph): string {
  const used = new Set(graph.nodes.map((node) => node.id));
  let n = 1;
  while (used.has(`s${String(n)}`)) n += 1;
  return `s${String(n)}`;
}

/** The ports that lead the same way as the one asked for: *No code this time* covers failures. */
const together = (port: string) => (port === 'limited' ? ['limited', 'failure'] : [port]);

/** One output of a step. */
export type Output = { from: string; port: string };

const newNode = (id: string, type: StepType): JourneyNode => ({
  id,
  type,
  config: { ...DEFAULT_CONFIG[type] },
});

const without = (edges: JourneyGraph['edges'], from: string, ports: readonly string[]) =>
  edges.filter((edge) => !(edge.from === from && ports.includes(edge.port)));

/** A new step on the line under `from`; what followed there now follows the new step. */
export function insertStep(
  graph: JourneyGraph,
  from: string,
  port: string,
  type: StepType,
): { graph: JourneyGraph; id: string } {
  const id = freeId(graph);
  const next = targetOf(graph, from, port);
  const ports = together(port);
  const edges = without(graph.edges, from, ports);
  for (const source of ports) edges.push({ from, port: source, to: id });
  if (next) edges.push({ from: id, port: mainPort(type), to: next });
  return { id, graph: { ...graph, nodes: [...graph.nodes, newNode(id, type)], edges } };
}

/** A step nothing leads to yet, to be connected by hand. */
export function addLooseStep(
  graph: JourneyGraph,
  type: StepType,
): { graph: JourneyGraph; id: string } {
  const id = freeId(graph);
  return { id, graph: { ...graph, nodes: [...graph.nodes, newNode(id, type)] } };
}

/** Whether `to` is `from`, or some path leads from `to` back to it. */
function leadsTo(graph: JourneyGraph, to: string, from: string): boolean {
  const seen = new Set<string>();
  const queue = [to];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (current === from) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...graph.edges.filter((edge) => edge.from === current).map((edge) => edge.to));
  }
  return false;
}

/** A path may join another one, but never go back up: nobody may run in a circle. */
export function canConnect(graph: JourneyGraph, from: string, to: string): boolean {
  const target = graph.nodes.find((node) => node.id === to);
  return target !== undefined && target.type !== 'trigger' && !leadsTo(graph, to, from);
}

/** Points the output at another step, or at nothing (`null`: the path ends there). */
export function connect(
  graph: JourneyGraph,
  from: string,
  port: string,
  to: string | null,
): JourneyGraph {
  if (to !== null && !canConnect(graph, from, to)) return graph;
  if ((targetOf(graph, from, port) ?? null) === to) return graph;
  const ports = together(port);
  const edges = without(graph.edges, from, ports);
  if (to !== null) for (const source of ports) edges.push({ from, port: source, to });
  return { ...graph, edges };
}

/** Outputs with nothing after them, in the order the steps are numbered. */
export function openEnds(graph: JourneyGraph): Output[] {
  const numbers = stepNumbers(graph);
  return [...graph.nodes]
    .sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
    .flatMap((node) =>
      shownPorts(graph, node)
        .filter((port) => targetOf(graph, node.id, port) === undefined)
        .map((port) => ({ from: node.id, port })),
    );
}

/**
 * Where a step goes when it is added without saying where: after the selected step (its first
 * open path, else the line under it), else at the last open end.
 */
export function placeAfter(graph: JourneyGraph, selected: string | null): Output | null {
  const node = graph.nodes.find((candidate) => candidate.id === selected);
  if (node) {
    const open = shownPorts(graph, node).find(
      (port) => port !== 'limited' && targetOf(graph, node.id, port) === undefined,
    );
    return { from: node.id, port: open ?? mainPort(node.type) };
  }
  // *No code this time* left open means "the same steps": not an end to add to.
  return openEnds(graph).findLast((end) => end.port !== 'limited') ?? null;
}

/** Steps some path from the start reaches. */
function reachable(graph: Pick<JourneyGraph, 'nodes' | 'edges'>): Set<string> {
  const seen = new Set<string>();
  const queue = graph.nodes.filter((n) => n.type === 'trigger').map((n) => n.id);
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...graph.edges.filter((edge) => edge.from === current).map((edge) => edge.to));
  }
  return seen;
}

/**
 * Takes a step out. With at most one step after it, the path is joined again; a step that
 * branches takes with it the steps only reached through it. Steps that were not connected
 * before stay.
 */
export function removeStep(graph: JourneyGraph, id: string): JourneyGraph {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node || node.type === 'trigger') return graph;
  const targets = [...new Set(graph.edges.filter((e) => e.from === id).map((e) => e.to))];
  const next = targets.length === 1 ? targets[0] : undefined;
  const edges = graph.edges.flatMap((edge) => {
    if (edge.from === id) return [];
    if (edge.to !== id) return [edge];
    return next ? [{ ...edge, to: next }] : [];
  });
  const nodes = graph.nodes.filter((n) => n.id !== id);
  const before = reachable(graph);
  const after = reachable({ nodes, edges });
  const gone = new Set(nodes.filter((n) => before.has(n.id) && !after.has(n.id)).map((n) => n.id));
  return {
    ...graph,
    nodes: nodes.filter((n) => !gone.has(n.id)),
    edges: edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to)),
  };
}

export function setConfig(
  graph: JourneyGraph,
  id: string,
  config: Record<string, unknown>,
): JourneyGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (node.id === id ? { ...node, config } : node)),
  };
}

/** Step numbers in the order the canvas draws them. */
export function stepNumbers(graph: JourneyGraph): Map<string, number> {
  const numbers = new Map<string, number>();
  const visit = (id: string) => {
    if (numbers.has(id)) return;
    const node = graph.nodes.find((candidate) => candidate.id === id);
    if (!node) return;
    if (node.type !== 'trigger') numbers.set(id, numbers.size + 1);
    const ports = (JOURNEY_NODE_PORTS as Partial<Record<string, readonly string[]>>)[node.type];
    for (const port of ports ?? []) {
      const next = targetOf(graph, id, port);
      if (next) visit(next);
    }
  };
  for (const node of graph.nodes.filter((n) => n.type === 'trigger')) visit(node.id);
  // Steps not connected yet still get a number, after the rest.
  for (const node of graph.nodes) visit(node.id);
  return numbers;
}
