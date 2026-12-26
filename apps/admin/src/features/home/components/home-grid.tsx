import { Ellipsis, GripVertical, Info, MoveDiagonal2 } from 'lucide-react';
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tooltip,
} from '../../../shared/ui';
import { useGridDrag } from '../hooks/use-grid-drag';
import { nudge, place, type LayoutWidget } from '../lib/grid';
import { homeMessages as m } from '../lib/messages';
import { WidgetBody } from './widget-body';
import type { WidgetProps } from './widget-parts';

const ARROWS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

type HomeGridProps = Omit<WidgetProps, 'config'> & {
  widgets: readonly LayoutWidget[];
  editing: boolean;
  onChange: (widgets: LayoutWidget[]) => void;
  onConfigure: (id: string) => void;
};

/** §12.4: 12 columns with rows of 80 px on a wide screen, one card under the other on a small one. */
export function HomeGrid({ widgets, editing, onChange, onConfigure, ...shared }: HomeGridProps) {
  const t = useT();
  const hint = useId();
  const grid = useRef<HTMLDivElement>(null);
  const handlers = useGridDrag(grid, widgets, onChange);
  const [said, setSaid] = useState('');

  const keys = (widget: LayoutWidget) => (event: KeyboardEvent<HTMLElement>) => {
    const step = ARROWS[event.key];
    if (!step) return;
    event.preventDefault();
    const id = widget.instance_id;
    const next = event.shiftKey
      ? place(widgets, id, { w: widget.w + step.x, h: widget.h + step.y })
      : nudge(widgets, id, step);
    const now = next.find((item) => item.instance_id === id) ?? widget;
    onChange(next);
    setSaid(
      t(m.customize.place, {
        name: t(m.widgets[widget.widget_key].title),
        x: now.x + 1,
        y: now.y + 1,
        w: now.w,
        h: now.h,
      }),
    );
  };

  // Reading order: also the order of the cards on a small screen and for the Tab key.
  const ordered = [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);
  return (
    <>
      {editing ? (
        <p id={hint} className="text-muted-fg text-sm">
          {t(m.customize.hint)}
        </p>
      ) : null}
      <div role="status" className="sr-only">
        {said}
      </div>
      <div ref={grid} className="flex flex-col gap-4 lg:grid lg:auto-rows-[5rem] lg:grid-cols-12">
        {ordered.map((widget) => {
          const name = t(m.widgets[widget.widget_key].title);
          const id = widget.instance_id;
          return (
            <section
              key={id}
              aria-label={name}
              style={
                {
                  '--column': `${String(widget.x + 1)} / span ${String(widget.w)}`,
                  '--row': `${String(widget.y + 1)} / span ${String(widget.h)}`,
                } as CSSProperties
              }
              className="surface-card relative flex min-h-0 min-w-0 flex-col lg:[grid-column:var(--column)] lg:[grid-row:var(--row)]"
            >
              <header className="flex items-center gap-1 px-4 pt-3 pb-2">
                {editing ? (
                  // The handle takes the arrow keys too (WCAG 2.5.7, AC-F25-23).
                  <button
                    type="button"
                    aria-label={t(m.customize.move, { name })}
                    aria-describedby={hint}
                    className="text-muted-fg -ml-1.5 cursor-grab touch-none rounded p-0.5"
                    onKeyDown={keys(widget)}
                    {...handlers(id, 'move')}
                  >
                    <GripVertical aria-hidden="true" className="size-4" />
                  </button>
                ) : null}
                <h2 className="min-w-0 truncate text-sm font-semibold">{name}</h2>
                {editing ? null : (
                  <Tooltip content={t(m.widgets[widget.widget_key].about)}>
                    <button
                      type="button"
                      aria-label={t(m.widgets[widget.widget_key].about)}
                      className="text-muted-fg rounded p-0.5"
                    >
                      <Info aria-hidden="true" className="size-3.5" />
                    </button>
                  </Tooltip>
                )}
                {editing ? (
                  <span className="ml-auto">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t(m.customize.menu, { name })}
                        >
                          <Ellipsis aria-hidden="true" className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {Object.keys(widget.config).length > 0 ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              onConfigure(id);
                            }}
                          >
                            {t(m.customize.configure)}
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                          onSelect={() => {
                            onChange(widgets.filter((item) => item.instance_id !== id));
                          }}
                        >
                          {t(m.customize.remove)}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                ) : null}
              </header>
              <div
                className="min-h-0 flex-1 overflow-auto px-4 pb-4"
                // While the cards are arranged their links are out of the way.
                inert={editing}
              >
                <WidgetBody widgetKey={widget.widget_key} config={widget.config} {...shared} />
              </div>
              {editing ? (
                <span
                  aria-hidden="true"
                  className="text-muted-fg absolute right-1 bottom-1 cursor-nwse-resize touch-none p-0.5"
                  {...handlers(id, 'resize')}
                >
                  <MoveDiagonal2 className="size-3.5" />
                </span>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
