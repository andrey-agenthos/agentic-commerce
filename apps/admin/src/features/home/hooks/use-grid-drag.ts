import { useRef, type PointerEvent, type RefObject } from 'react';
import { HOME_GRID_COLUMNS } from '@commerce/contracts';
import { place, type LayoutWidget } from '../lib/grid';

const ROW = 80;
const GAP = 16;

type Drag = {
  id: string;
  mode: 'move' | 'resize';
  /** The layout when the drag began: every step starts from it, so nothing drifts. */
  from: readonly LayoutWidget[];
  widget: LayoutWidget;
  x: number;
  y: number;
};

/** Pointer handlers for the handle and the corner of a card; the cards make room while it moves. */
export function useGridDrag(
  grid: RefObject<HTMLDivElement | null>,
  widgets: readonly LayoutWidget[],
  onChange: (widgets: LayoutWidget[]) => void,
) {
  const drag = useRef<Drag | null>(null);

  return (id: string, mode: Drag['mode']) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const widget = widgets.find((item) => item.instance_id === id);
      if (!widget || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id, mode, from: widgets, widget, x: event.clientX, y: event.clientY };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const active = drag.current;
      if (active?.id !== id || !grid.current) return;
      const column = (grid.current.clientWidth + GAP) / HOME_GRID_COLUMNS;
      const dx = Math.round((event.clientX - active.x) / column);
      const dy = Math.round((event.clientY - active.y) / (ROW + GAP));
      const { widget } = active;
      onChange(
        place(
          active.from,
          id,
          active.mode === 'move'
            ? { x: widget.x + dx, y: widget.y + dy }
            : { w: widget.w + dx, h: widget.h + dy },
        ),
      );
    },
    onPointerUp: () => {
      drag.current = null;
    },
    onPointerCancel: () => {
      drag.current = null;
    },
  });
}
