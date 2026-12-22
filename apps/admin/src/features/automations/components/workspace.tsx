import type { JourneyGraph, TRIGGER_TEXTS } from '@commerce/contracts';
import { useReactFlow } from '@xyflow/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, cn } from '../../../shared/ui';
import { useAutoLayout } from '../hooks/use-auto-layout';
import { canvasMessages as c } from '../lib/canvas-messages';
import { editorMessages as m } from '../lib/editor-messages';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  dropTarget,
  makeRoom,
  resolvePositions,
  toLayout,
  type Positions,
} from '../lib/geometry';
import {
  addLooseStep,
  connect,
  insertStep,
  placeAfter,
  type Output,
  type StepType,
} from '../lib/graph';
import type { CanvasDocument } from '../lib/history';
import { cardTexts, stepLabel, type CanvasNames } from '../lib/step-texts';
import { Canvas } from './canvas/canvas';
import { StepList, type ListDrag } from './step-list';
import { STEP_ICONS } from './step-icons';

export type CanvasEdit = { graph?: JourneyGraph; layout?: CanvasDocument['layout'] };

export type WorkspaceProps = {
  graph: JourneyGraph;
  layout: CanvasDocument['layout'];
  startsWhen: keyof typeof TRIGGER_TEXTS | null;
  names: CanvasNames;
  marks: ReadonlyMap<string, 'error' | 'warning'>;
  /** Steps cannot be added, connected or removed. */
  readOnly: boolean;
  /** Cards can be moved. */
  movable: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** A change made on the canvas; `applied` runs once it has been made. */
  onEdit: (change: CanvasEdit, applied?: () => void) => void;
  onRemove: (id: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** The panel at the right, always there. */
  panel: ReactNode;
  /** A short message over the canvas. */
  notice?: ReactNode;
};

/** Where typing, or an open menu or dialog, keeps the keys for itself. */
const KEEPS_KEYS =
  'input, textarea, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * The editor of design README §6: steps to add on the left, the canvas, the panel on the right.
 * Needs a `ReactFlowProvider` around it. Under 900 px the list hides and the panel moves below.
 */
export function Workspace(props: WorkspaceProps) {
  const t = useT();
  const { graph, layout, readOnly, selected, onSelect, onEdit } = props;
  const flow = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<ListDrag | null>(null);
  const [highlight, setHighlight] = useState<Output | null>(null);
  const automatic = useAutoLayout(graph);
  const shown = automatic?.graph ?? graph;
  const positions: Positions = automatic
    ? resolvePositions(shown, layout, automatic.positions)
    : new Map<string, never>();
  // Whether the merchant (or the API) has placed cards, so new ones have to fit among them.
  const arranged = layout
    ? Object.keys(layout).length > 0
    : graph.nodes.some((node) => node.position !== undefined);

  const insert = (output: Output, type: StepType) => {
    const next = insertStep(graph, output.from, output.port, type);
    onEdit(
      {
        graph: next.graph,
        ...(arranged ? { layout: makeRoom(graph, toLayout(positions), output, next.id) } : {}),
      },
      () => {
        onSelect(next.id);
      },
    );
  };
  const addLoose = (type: StepType, at?: { x: number; y: number }) => {
    const next = addLooseStep(graph, type);
    onEdit(
      {
        graph: next.graph,
        ...(at
          ? {
              layout: {
                ...toLayout(positions),
                [next.id]: {
                  x: Math.round(at.x - CARD_WIDTH / 2),
                  y: Math.round(at.y - CARD_HEIGHT / 2),
                },
              },
            }
          : {}),
      },
      () => {
        onSelect(next.id);
      },
    );
  };
  const add = (type: StepType) => {
    const output = placeAfter(graph, selected);
    if (output) insert(output, type);
    else addLoose(type);
  };
  /** The point of the canvas under the pointer, or null beside it. */
  const under = ({ x, y }: ListDrag) => {
    const box = canvasRef.current?.getBoundingClientRect();
    if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    return flow.screenToFlowPosition({ x, y });
  };

  // Keys that work wherever the focus is on the page (design README §6).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest(KEEPS_KEYS)) return;
      const key = event.key.toLowerCase();
      const command = event.metaKey || event.ctrlKey;
      if (command && (key === 'z' || key === 'y')) {
        if (readOnly && key !== 'z') return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) props.onRedo();
        else props.onUndo();
        return;
      }
      if (command || event.altKey) return;
      if (event.key === '/' && !readOnly) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selected && !readOnly) {
        if (graph.nodes.find((node) => node.id === selected)?.type === 'trigger') return;
        event.preventDefault();
        props.onRemove(selected);
      }
      if (event.key === 'Escape') onSelect(null);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  });

  const Ghost = drag ? STEP_ICONS[drag.type] : null;
  return (
    <div className="flex min-h-0 flex-1 max-[900px]:flex-col max-[900px]:overflow-y-auto">
      {readOnly ? null : (
        <StepList
          searchRef={searchRef}
          onAdd={add}
          onDrag={(next) => {
            setDrag(next);
            const point = next ? under(next) : null;
            setHighlight(point ? dropTarget(graph, positions, point) : null);
          }}
          onDrop={(drop) => {
            setHighlight(null);
            const point = under(drop);
            if (!point) return;
            const output = dropTarget(graph, positions, point);
            if (output) insert(output, drop.type);
            else addLoose(drop.type, point);
          }}
        />
      )}
      <div
        ref={canvasRef}
        role="group"
        aria-label={t(m.canvas)}
        className="bg-panel relative min-w-0 flex-1 max-[900px]:h-[60vh] max-[900px]:flex-none"
      >
        {automatic ? (
          <Canvas
            graph={shown}
            positions={positions}
            cards={cardTexts(t, shown, props.startsWhen, props.names, props.marks)}
            selected={selected}
            readOnly={readOnly}
            movable={props.movable}
            highlight={highlight}
            onInsert={insert}
            onSelect={onSelect}
            onMove={(moved) => {
              onEdit({ layout: toLayout(moved) });
            }}
            onConnect={(from, port, to) => {
              const next = connect(graph, from, port, to);
              if (next !== graph) onEdit({ graph: next });
            }}
          />
        ) : null}
        {props.notice ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-14">
            {props.notice}
          </div>
        ) : readOnly ? null : (
          <div className="pointer-events-none absolute right-56 bottom-3 left-14 z-10 flex justify-center max-xl:hidden">
            <p className="border-border bg-bg text-muted-fg min-w-0 truncate rounded-full border px-3 py-1 text-xs">
              {t(c.hint)}
            </p>
          </div>
        )}
      </div>
      <aside
        aria-label={t(c.panel)}
        className="border-border w-80 shrink-0 overflow-y-auto border-l p-4 max-[900px]:w-full max-[900px]:overflow-visible max-[900px]:border-t max-[900px]:border-l-0"
      >
        {props.panel}
      </aside>
      {drag && Ghost ? (
        <div
          aria-hidden="true"
          className={cn(
            'border-border-strong bg-bg pointer-events-none fixed z-50 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm shadow-lg',
            highlight && 'glow-selected border-accent!',
          )}
          style={{ left: drag.x + 12, top: drag.y + 12 }}
        >
          <Ghost className="size-4" />
          {stepLabel(t, drag.type)}
        </div>
      ) : null}
    </div>
  );
}

/** The notice after a step was removed, with the way back. */
export function RemovedNotice({ count, onUndo }: { count: number; onUndo: () => void }) {
  const t = useT();
  return (
    <div
      role="status"
      className="bg-inverse-bg text-inverse-fg pointer-events-auto flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm shadow-lg"
    >
      {t(c.removed, { count })}
      <Button variant="ghost" size="sm" className="text-inverse-fg hover:text-fg" onClick={onUndo}>
        {t(c.undo)}
      </Button>
    </div>
  );
}
