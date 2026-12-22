import { STEP_TEXTS } from '@commerce/contracts';
import { Search } from 'lucide-react';
import { useState, type PointerEvent, type Ref } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input, KEY_SEARCH, Kbd } from '../../../shared/ui';
import { canvasMessages as c } from '../lib/canvas-messages';
import { STEP_TYPES, type StepType } from '../lib/graph';
import { STEP_ICONS } from './step-icons';

/** Where the pointer is while a step is dragged from the list. */
export type ListDrag = { type: StepType; x: number; y: number };

type Props = {
  searchRef: Ref<HTMLInputElement>;
  onAdd: (type: StepType) => void;
  onDrag: (drag: ListDrag | null) => void;
  onDrop: (drop: ListDrag) => void;
};

/** How far the pointer moves before a press counts as a drag, not a click. */
const DRAG_START = 5;

/**
 * The steps to add, left of the canvas: drag one onto a line, or click it. Dragging uses pointer
 * events, so it works with a mouse, a pen and a finger alike.
 */
export function StepList({ searchRef, onAdd, onDrag, onDrop }: Props) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [press, setPress] = useState<{ type: StepType; x: number; y: number; moved: boolean }>();
  const query = search.trim().toLocaleLowerCase();
  const found = STEP_TYPES.filter((type) =>
    `${t(STEP_TEXTS[type])} ${t(c.stepHelp[type])}`.toLocaleLowerCase().includes(query),
  );
  const move = (event: PointerEvent) => {
    if (!press || event.buttons === 0) return;
    if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_START) {
      return;
    }
    if (!press.moved) setPress({ ...press, moved: true });
    onDrag({ type: press.type, x: event.clientX, y: event.clientY });
  };
  const release = (event: PointerEvent) => {
    // A press that did not move is left to the click that follows.
    if (!press?.moved) return;
    onDrag(null);
    onDrop({ type: press.type, x: event.clientX, y: event.clientY });
  };
  return (
    <aside className="border-border flex w-56 shrink-0 flex-col gap-2 overflow-y-auto border-r p-3 max-[900px]:hidden">
      <h2 className="text-muted-fg text-xs font-medium uppercase">{t(c.listTitle)}</h2>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="text-muted-fg pointer-events-none absolute top-2 left-2.5 size-4"
        />
        <Input
          ref={searchRef}
          className="pr-7 pl-8"
          aria-label={t(c.search)}
          placeholder={t(c.search)}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
        <span aria-hidden="true" className="pointer-events-none absolute top-1.5 right-1.5">
          <Kbd>{KEY_SEARCH}</Kbd>
        </span>
      </div>
      {found.length === 0 ? <p className="text-muted-fg text-xs">{t(c.noMatch)}</p> : null}
      <ul className="flex flex-col gap-1">
        {found.map((type) => {
          const Icon = STEP_ICONS[type];
          return (
            <li key={type}>
              <Button
                variant="ghost"
                className="h-auto! w-full cursor-grab touch-none justify-start gap-2.5 p-1.5! text-left whitespace-normal! select-none"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setPress({ type, x: event.clientX, y: event.clientY, moved: false });
                }}
                onPointerMove={move}
                onPointerUp={release}
                onPointerCancel={() => {
                  setPress(undefined);
                  onDrag(null);
                }}
                onClick={() => {
                  // The click the browser sends after a drag adds nothing.
                  if (!press?.moved) onAdd(type);
                  setPress(undefined);
                }}
              >
                <span className="bg-subtle border-border flex size-8 shrink-0 items-center justify-center rounded-md border">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{t(STEP_TEXTS[type])}</span>
                  <span className="text-muted-fg text-xs font-normal">{t(c.stepHelp[type])}</span>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="text-muted-fg mt-auto text-xs">{t(c.listHint)}</p>
    </aside>
  );
}
