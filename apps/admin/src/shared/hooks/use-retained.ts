import { useState } from 'react';

type Retained<T> = {
  /** The last value that was set; kept while the surface plays its exit motion. */
  value: T | undefined;
  /** Whether the surface is open right now. */
  open: boolean;
  /** Changes whenever the surface opens or shows another value: use it as `key` so a form starts fresh. */
  gen: number;
};

/**
 * Keeps the last value of a URL-driven surface mounted while it closes, so the Radix sheet or dialog
 * can slide or fade out instead of vanishing (the surface is open when `value` is set).
 */
export function useRetained<T>(value: T | undefined): Retained<T> {
  const [state, setState] = useState<Retained<T>>({
    value,
    open: value !== undefined,
    gen: 0,
  });
  if (value !== undefined && (!state.open || value !== state.value)) {
    setState({ value, open: true, gen: state.gen + 1 });
  } else if (value === undefined && state.open) {
    setState({ ...state, open: false });
  }
  return state;
}
