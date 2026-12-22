import type { JourneyGraph, JourneyLayout } from '@commerce/contracts';

/** What the canvas shows and can take back: the steps and where their cards stand. */
export type CanvasDocument = { graph: JourneyGraph; layout: JourneyLayout | null };

export type History = { past: CanvasDocument[]; future: CanvasDocument[] };

export const EMPTY_HISTORY: History = { past: [], future: [] };

const LIMIT = 50;

/** A change was made: `current` can be brought back, and there is nothing to redo. */
export const record = (history: History, current: CanvasDocument): History => ({
  past: [...history.past, current].slice(-LIMIT),
  future: [],
});

export function undo(history: History, current: CanvasDocument) {
  const previous = history.past.at(-1);
  if (!previous) return null;
  return {
    document: previous,
    history: { past: history.past.slice(0, -1), future: [current, ...history.future] },
  };
}

export function redo(history: History, current: CanvasDocument) {
  const [next, ...rest] = history.future;
  if (!next) return null;
  return { document: next, history: { past: [...history.past, current], future: rest } };
}
