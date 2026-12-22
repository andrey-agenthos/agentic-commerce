import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { useT } from '../../../../shared/i18n';
import { editorMessages as m } from '../../lib/editor-messages';
import { useCanvasActions } from './context';
import { InsertMenu } from './insert-menu';

export type StepEdge = Edge<{ from: string; port: string; active: boolean }, 'step'>;

/** A smooth line between two cards with a "+" in the middle. */
export function StepLine(props: EdgeProps<StepEdge>) {
  const t = useT();
  const { readOnly, highlight } = useCanvasActions();
  const [path, x, y] = getSmoothStepPath({ ...props, borderRadius: 14 });
  const { from, port, active } = props.data ?? { from: props.source, port: 'next', active: false };
  const target = highlight?.from === from && highlight.port === port;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        {...(props.markerEnd ? { markerEnd: props.markerEnd } : {})}
        style={{
          stroke: active || target ? 'var(--accent)' : 'var(--border-strong)',
          strokeWidth: active || target ? 2 : 1.5,
        }}
      />
      {readOnly ? null : (
        <EdgeLabelRenderer>
          <div
            className="absolute"
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
          >
            <InsertMenu output={{ from, port }} label={t(m.addStep)} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
