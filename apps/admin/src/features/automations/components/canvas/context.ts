import { createContext, useContext } from 'react';
import type { Output, StepType } from '../../lib/graph';

export type CanvasActions = {
  /** Steps cannot be added or connected. */
  readOnly: boolean;
  /** The line or open end a step being dragged would go to. */
  highlight: Output | null;
  onInsert: (output: Output, type: StepType) => void;
};

export const CanvasContext = createContext<CanvasActions>({
  readOnly: true,
  highlight: null,
  onInsert: () => undefined,
});

export const useCanvasActions = () => useContext(CanvasContext);
