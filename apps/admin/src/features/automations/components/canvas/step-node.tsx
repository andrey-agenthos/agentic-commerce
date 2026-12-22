import { SETTING_TEXTS } from '@commerce/contracts';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Zap } from 'lucide-react';
import { useT } from '../../../../shared/i18n';
import { cn } from '../../../../shared/ui';
import { canvasMessages as c } from '../../lib/canvas-messages';
import { editorMessages as m } from '../../lib/editor-messages';
import { CARD_HEIGHT, CARD_WIDTH, PORTS_HEIGHT, portOffset, STUB_DROP } from '../../lib/geometry';
import { STEP_ICONS } from '../step-icons';
import { useCanvasActions } from './context';
import { InsertMenu } from './insert-menu';

export type StepNodeData = {
  type: string;
  /** Null on the start card. */
  number: number | null;
  label: string;
  summary: string;
  ports: { port: string; label: string | null; open: boolean }[];
  mark: 'error' | 'warning' | undefined;
};

export type StepNode = Node<StepNodeData, 'step'>;

const dot = 'bg-bg! border-border-strong! size-2! border!';

/** A step card; the start card is the only inverse one and says *Starts when*. */
export function StepCard({ id, data, selected }: NodeProps<StepNode>) {
  const t = useT();
  const { readOnly } = useCanvasActions();
  const start = data.type === 'trigger';
  const Icon = (STEP_ICONS as Partial<Record<string, typeof Zap>>)[data.type] ?? Zap;
  const branches = data.ports.length > 1;
  return (
    <div className="relative" style={{ width: CARD_WIDTH }}>
      {start ? (
        <span className="bg-inverse-bg text-inverse-fg absolute -top-4 left-2 rounded-full px-2 text-[0.625rem] leading-4 font-medium uppercase">
          {t(SETTING_TEXTS.starts_when)}
        </span>
      ) : (
        <Handle type="target" position={Position.Top} className={dot} />
      )}
      <div
        className={cn(
          'border-border-strong bg-bg flex flex-col overflow-hidden rounded-lg border shadow-(--lift)',
          data.mark === 'error' && 'border-bad-dot!',
          selected && 'glow-selected border-accent!',
        )}
      >
        <div className="flex items-center gap-2.5 px-2.5" style={{ height: CARD_HEIGHT - 2 }}>
          <span
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-md',
              start ? 'bg-inverse-bg text-inverse-fg' : 'bg-subtle',
            )}
          >
            <Icon aria-hidden="true" className="size-4" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <span className="truncate text-sm font-medium">{data.label}</span>
            <span className="text-muted-fg truncate text-xs">{data.summary}</span>
          </span>
          {data.mark ? (
            <span
              aria-hidden="true"
              className={cn(
                'size-2 shrink-0 self-start rounded-full',
                data.mark === 'error' ? 'bg-bad-dot mt-2' : 'bg-warn-dot mt-2',
              )}
            />
          ) : null}
        </div>
        {branches ? (
          <div className="border-border bg-panel flex border-t" style={{ height: PORTS_HEIGHT }}>
            {data.ports.map(({ port, label }) => (
              <span
                key={port}
                className="border-border text-muted-fg flex-1 truncate px-1 text-center text-[0.6875rem] leading-6 not-first:border-l"
              >
                {label}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {data.ports.map(({ port, label, open }, index) => {
        const left = portOffset(index, data.ports.length);
        return (
          <div key={port}>
            <Handle
              type="source"
              id={port}
              position={Position.Bottom}
              className={dot}
              style={{ left }}
            />
            {open && !readOnly ? (
              <div
                // The line under the dot must not take the press meant for the dot.
                className="pointer-events-none absolute top-full flex -translate-x-1/2 flex-col items-center"
                style={{ left }}
              >
                <span
                  aria-hidden="true"
                  className="border-border-strong block border-l border-dashed"
                  style={{ height: STUB_DROP - 12 }}
                />
                <InsertMenu
                  dashed
                  output={{ from: id, port }}
                  label={label ? t(c.addOnPath, { path: label }) : t(m.addStep)}
                />
              </div>
            ) : null}
            {open && readOnly ? (
              <span
                className="text-muted-fg absolute top-full mt-1.5 -translate-x-1/2 text-[0.6875rem] whitespace-nowrap"
                style={{ left }}
              >
                {t(port === 'limited' ? m.sameSteps : m.ends)}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
