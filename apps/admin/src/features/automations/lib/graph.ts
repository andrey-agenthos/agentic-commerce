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
  const edges = graph.edges.filter((edge) => !(edge.from === from && ports.includes(edge.port)));
  for (const source of ports) edges.push({ from, port: source, to: id });
  if (next) edges.push({ from: id, port: mainPort(type), to: next });
  return {
    id,
    graph: {
      ...graph,
      nodes: [...graph.nodes, { id, type, config: { ...DEFAULT_CONFIG[type] } }],
      edges,
    },
  };
}

/** Takes a step out and joins the path again; steps nothing leads to any more go with it. */
export function removeStep(graph: JourneyGraph, id: string): JourneyGraph {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node || node.type === 'trigger') return graph;
  const next = targetOf(graph, id, mainPort(node.type));
  const edges = graph.edges.flatMap((edge) => {
    if (edge.from === id) return [];
    if (edge.to !== id) return [edge];
    return next ? [{ ...edge, to: next }] : [];
  });
  const kept = new Set<string>();
  const queue = graph.nodes.filter((n) => n.type === 'trigger').map((n) => n.id);
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (kept.has(current)) continue;
    kept.add(current);
    queue.push(...edges.filter((edge) => edge.from === current).map((edge) => edge.to));
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => kept.has(n.id)),
    edges: edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)),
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
