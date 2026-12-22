// F19 §8.8 the graph interpreter (EP-1). Pure: no I/O, no clock, no randomness. The same graph,
// state and input always give the same command. In Temporal terms this is the workflow code.
import { durationSeconds, type DelayConfig, type JourneyGraph } from '@commerce/contracts';

export const MAX_STEPS = 1000;
export const MAX_LIFETIME_SECONDS = 400 * 86_400;

export type EngineState = {
  /** The step the enrollment is at; null before it began. */
  node_id: string | null;
  step_count: number;
  entered_at: string;
};

export type EngineEvent = { type: 'begin' } | { type: 'step_completed'; port: string };

export type Command =
  | { type: 'run_step'; node_id: string; visit: number }
  | { type: 'wait_until'; node_id: string; until: string }
  | { type: 'finish'; reason: 'completed' | 'error'; detail?: 'max_steps' | 'max_lifetime' };

/** Ports that mean "carry on" when nothing is connected to them. */
const FALLBACK_TO_NEXT = new Set(['not_sent', 'failure', 'limited']);

export function decide(
  graph: JourneyGraph,
  state: EngineState,
  input: { now: string; event: EngineEvent },
): Command {
  if (state.step_count >= MAX_STEPS) {
    return { type: 'finish', reason: 'error', detail: 'max_steps' };
  }
  if (Date.parse(input.now) - Date.parse(state.entered_at) > MAX_LIFETIME_SECONDS * 1000) {
    return { type: 'finish', reason: 'error', detail: 'max_lifetime' };
  }
  const from = input.event.type === 'begin' ? 'start' : (state.node_id ?? 'start');
  const port = input.event.type === 'begin' ? 'next' : input.event.port;
  const edge = (name: string) => graph.edges.find((e) => e.from === from && e.port === name);
  const followed = edge(port) ?? (FALLBACK_TO_NEXT.has(port) ? edge('next') : undefined);
  const node = followed ? graph.nodes.find((n) => n.id === followed.to) : undefined;
  if (!node) return { type: 'finish', reason: 'completed' };
  if (node.type === 'delay') {
    const { duration } = node.config as DelayConfig;
    const until = new Date(Date.parse(input.now) + durationSeconds(duration) * 1000);
    return { type: 'wait_until', node_id: node.id, until: until.toISOString() };
  }
  return { type: 'run_step', node_id: node.id, visit: 1 };
}
