import type { CategoryNode } from '@commerce/contracts';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  EyeOff,
  GripVertical,
} from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  cn,
  useToast,
} from '../../../shared/ui';
import { MAX_CATEGORY_DEPTH } from '@commerce/contracts';
import { useTreeActions } from '../hooks/use-categories';
import { categoryMessages as m } from '../lib/messages';
import {
  allRows,
  ancestorsOf,
  keyboardPlace,
  placeOf,
  planMoves,
  refusalOf,
  topmost,
  type DropZone,
  type Place,
  type Refusal,
  type TreeRow,
} from '../lib/tree';

/** How long a drag rests on a closed node before it opens (§12.1.1). */
const OPEN_AFTER_MS = 600;

export type NodeAction = 'add' | 'edit' | 'move' | 'delete';

type Drop = { id: string; zone: DropZone; refusal: Refusal | null };

type CategoryTreeProps = {
  nodes: readonly CategoryNode[];
  /** What the search and the open nodes leave on screen. */
  rows: readonly TreeRow[];
  matches: ReadonlySet<string> | null;
  open: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  current: string | undefined;
  onSelect: (id: string) => void;
  checked: ReadonlySet<string>;
  onCheck: (ids: Set<string>) => void;
  canWrite: boolean;
  canDelete: boolean;
  onAction: (action: NodeAction, id: string) => void;
};

/** The zone of a row under the pointer: its upper or lower quarter, or the middle. */
function zoneOf(event: DragEvent<HTMLElement>): DropZone {
  const box = event.currentTarget.getBoundingClientRect();
  if (box.height === 0) return 'inside';
  const at = (event.clientY - box.top) / box.height;
  return at < 0.25 ? 'before' : at > 0.75 ? 'after' : 'inside';
}

export function CategoryTree({
  nodes,
  rows,
  matches,
  open,
  onToggle,
  current,
  onSelect,
  checked,
  onCheck,
  canWrite,
  canDelete,
  onAction,
}: CategoryTreeProps) {
  const t = useT();
  const toast = useToast();
  const actions = useTreeActions();
  const [dragged, setDragged] = useState<readonly string[]>([]);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const items = useRef(new Map<string, HTMLElement>());
  const opening = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const all = allRows(nodes);
  const nameOf = (id: string) => all.find(({ node }) => node.id === id)?.node.name ?? '';
  const active = rows.some(({ node }) => node.id === focused)
    ? focused
    : (rows.find(({ node }) => node.id === current) ?? rows[0])?.node.id;

  const stopOpening = () => {
    if (opening.current) clearTimeout(opening.current.timer);
    opening.current = null;
  };
  useEffect(
    () => () => {
      if (opening.current) clearTimeout(opening.current.timer);
    },
    [],
  );

  const refusalText = (refusal: Refusal) =>
    refusal === 'cycle' ? t(m.move.cycle) : t(m.move.depth, { max: MAX_CATEGORY_DEPTH });

  function moveTo(ids: readonly string[], place: Place) {
    const refusal = refusalOf(all, ids, place.parentId);
    if (refusal !== null) {
      toast.show({ message: refusalText(refusal) });
      return;
    }
    if (place.parentId !== null) onToggle(place.parentId, true);
    void actions.move({ ...planMoves(nodes, ids, place), names: ids.map(nameOf) });
  }

  function step(id: string, way: 'up' | 'down' | 'in' | 'out') {
    const place = keyboardPlace(all, id, way);
    if (place) moveTo([id], place);
  }

  function focusRow(id: string | undefined) {
    if (id === undefined) return;
    setFocused(id);
    items.current.get(id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>, row: TreeRow, at: number) {
    // Keys of the checkbox and the menu inside the row are theirs.
    if (event.target !== event.currentTarget) return;
    const { node } = row;
    const isOpen = open.has(node.id);
    const moving = canWrite && (event.ctrlKey || event.metaKey);
    const keys: Record<string, () => void> = moving
      ? {
          ArrowUp: () => {
            step(node.id, 'up');
          },
          ArrowDown: () => {
            step(node.id, 'down');
          },
          ArrowRight: () => {
            step(node.id, 'in');
          },
          ArrowLeft: () => {
            step(node.id, 'out');
          },
        }
      : {
          ArrowUp: () => {
            focusRow(rows[at - 1]?.node.id);
          },
          ArrowDown: () => {
            focusRow(rows[at + 1]?.node.id);
          },
          Home: () => {
            focusRow(rows[0]?.node.id);
          },
          End: () => {
            focusRow(rows.at(-1)?.node.id);
          },
          ArrowRight: () => {
            if (node.children.length === 0) return;
            if (isOpen) focusRow(node.children[0]?.id);
            else onToggle(node.id, true);
          },
          ArrowLeft: () => {
            if (isOpen && node.children.length > 0) onToggle(node.id, false);
            else if (row.parentId !== null) focusRow(row.parentId);
          },
          Enter: () => {
            onSelect(node.id);
          },
          ' ': () => {
            if (canWrite || canDelete) check(node.id, !checked.has(node.id), event.shiftKey);
          },
          F2: () => {
            if (canWrite) onAction('edit', node.id);
          },
        };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  }

  /** Shift takes the rows between the last one and this. */
  function check(id: string, on: boolean, range: boolean) {
    const from = rows.findIndex(({ node }) => node.id === anchor);
    const to = rows.findIndex(({ node }) => node.id === id);
    const between =
      range && from !== -1
        ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(({ node }) => node.id)
        : [id];
    const next = new Set(checked);
    for (const each of between) {
      if (on) next.add(each);
      else next.delete(each);
    }
    setAnchor(id);
    onCheck(next);
  }

  function onDragOver(event: DragEvent<HTMLElement>, row: TreeRow) {
    if (dragged.length === 0) return;
    const zone = zoneOf(event);
    const refusal = refusalOf(all, dragged, placeOf(row, zone, open).parentId);
    if (refusal === null) event.preventDefault();
    const { id } = row.node;
    if (drop?.id !== id || drop.zone !== zone) setDrop({ id, zone, refusal });
    const opens = zone === 'inside' && row.node.children.length > 0 && !open.has(id);
    if (!opens) stopOpening();
    else if (opening.current?.id !== id) {
      stopOpening();
      opening.current = {
        id,
        timer: setTimeout(() => {
          onToggle(id, true);
        }, OPEN_AFTER_MS),
      };
    }
  }

  function endDrag() {
    stopOpening();
    setDragged([]);
    setDrop(null);
  }

  const hiddenAbove = (id: string) =>
    ancestorsOf(all, id).some(
      (above) => !(all.find(({ node }) => node.id === above)?.node.is_visible ?? true),
    );

  return (
    <div role="tree" aria-label={t(m.tree.label)} aria-multiselectable className="flex flex-col">
      {rows.map((row, at) => {
        const { node } = row;
        const isOpen = open.has(node.id);
        const target = drop?.id === node.id ? drop : null;
        const selectable = canWrite || canDelete;
        return (
          <div
            key={node.id}
            ref={(element) => {
              if (element) items.current.set(node.id, element);
              else items.current.delete(node.id);
            }}
            role="treeitem"
            aria-label={node.name}
            aria-level={node.depth + 1}
            aria-current={current === node.id ? 'true' : undefined}
            aria-selected={checked.has(node.id)}
            {...(node.children.length > 0 ? { 'aria-expanded': isOpen } : {})}
            tabIndex={active === node.id ? 0 : -1}
            draggable={canWrite}
            className={cn(
              'group relative flex min-h-9 cursor-default items-center gap-1 rounded-md pr-1 text-sm select-none',
              current === node.id ? 'bg-subtle glow-selected' : 'hover:bg-subtle',
              dragged.includes(node.id) && 'opacity-50',
              target?.zone === 'inside' &&
                (target.refusal === null ? 'glow-focus' : 'ring-bad-dot ring-1'),
            )}
            style={{ paddingLeft: `${String(node.depth * 18)}px` }}
            onClick={() => {
              onSelect(node.id);
            }}
            onFocus={(event) => {
              if (event.target === event.currentTarget) setFocused(node.id);
            }}
            onKeyDown={(event) => {
              onKeyDown(event, row, at);
            }}
            onContextMenu={(event) => {
              if (!canWrite && !canDelete) return;
              event.preventDefault();
              setMenu(node.id);
            }}
            onDragStart={(event) => {
              const ids = checked.has(node.id) ? topmost(all, checked) : [node.id];
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', node.name);
              setDragged(ids);
            }}
            onDragEnd={endDrag}
            onDragOver={(event) => {
              onDragOver(event, row);
            }}
            onDragLeave={() => {
              if (drop?.id === node.id) setDrop(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              const place = placeOf(row, zoneOf(event), open);
              const ids = dragged;
              endDrag();
              if (ids.length > 0) moveTo(ids, place);
            }}
          >
            {target && target.zone !== 'inside' ? (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute right-0 h-0.5',
                  target.zone === 'before' ? '-top-px' : '-bottom-px',
                  target.refusal === null ? 'bg-accent' : 'bg-bad-dot',
                )}
                style={{ left: `${String(node.depth * 18)}px` }}
              />
            ) : null}
            {target !== null && target.refusal !== null ? (
              <span
                role="status"
                className="bg-inverse-bg text-inverse-fg absolute top-full left-8 z-20 rounded-md px-2 py-1 text-xs"
              >
                {refusalText(target.refusal)}
              </span>
            ) : null}
            {canWrite ? (
              <GripVertical
                aria-hidden="true"
                className="text-muted-fg size-3.5 shrink-0 cursor-grab opacity-0 group-hover:opacity-100"
              />
            ) : null}
            {node.children.length > 0 ? (
              <Button
                size="icon"
                variant="ghost"
                tabIndex={-1}
                className="shrink-0"
                aria-label={t(isOpen ? m.tree.collapse : m.tree.expand, { name: node.name })}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggle(node.id, !isOpen);
                }}
              >
                {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              </Button>
            ) : (
              <span className="w-8 shrink-0" />
            )}
            {selectable ? (
              <Checkbox
                aria-label={t(m.tree.select, { name: node.name })}
                tabIndex={active === node.id ? 0 : -1}
                checked={checked.has(node.id)}
                className={cn(
                  'mr-1',
                  checked.size === 0 && 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                )}
                onClick={(event) => {
                  event.stopPropagation();
                  event.preventDefault();
                  check(node.id, !checked.has(node.id), event.shiftKey);
                }}
              />
            ) : null}
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                matches?.has(node.id) && 'font-semibold',
                hiddenAbove(node.id) && 'italic',
              )}
            >
              {node.name}
            </span>
            {node.is_visible ? null : (
              <Tooltip content={t(m.tree.hidden)}>
                <span role="img" aria-label={t(m.tree.hidden)}>
                  <EyeOff className="text-muted-fg size-3.5" />
                </span>
              </Tooltip>
            )}
            <ProductCount count={node.product_count_total ?? 0} />
            {selectable ? (
              <NodeMenu
                node={node}
                row={row}
                last={
                  all.filter((other) => other.parentId === row.parentId).length === row.index + 1
                }
                tabIndex={active === node.id ? 0 : -1}
                open={menu === node.id}
                onOpenChange={(next) => {
                  setMenu(next ? node.id : null);
                }}
                canWrite={canWrite}
                canDelete={canDelete}
                onStep={(way) => {
                  step(node.id, way);
                }}
                onVisible={(isVisible) => {
                  void actions.setVisible([node.id], isVisible);
                }}
                onAction={onAction}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function ProductCount({ count }: { count: number }) {
  const t = useT();
  const format = useFormat();
  return (
    <Tooltip content={t(m.tree.products, { count })}>
      <span className="num text-muted-fg px-1 text-xs">{format.number(count)}</span>
    </Tooltip>
  );
}

function NodeMenu({
  node,
  row,
  last,
  tabIndex,
  open,
  onOpenChange,
  canWrite,
  canDelete,
  onStep,
  onVisible,
  onAction,
}: {
  node: CategoryNode;
  row: TreeRow;
  last: boolean;
  tabIndex: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canWrite: boolean;
  canDelete: boolean;
  onStep: (way: 'up' | 'down') => void;
  onVisible: (isVisible: boolean) => void;
  onAction: (action: NodeAction, id: string) => void;
}) {
  const t = useT();
  const act = (action: NodeAction) => () => {
    onAction(action, node.id);
  };
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          tabIndex={tabIndex}
          className="shrink-0"
          aria-label={t(m.tree.actions, { name: node.name })}
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onClick={(event) => {
          // The portal still bubbles to the row, which would open the category.
          event.stopPropagation();
        }}
      >
        {canWrite ? (
          <>
            <DropdownMenuItem onSelect={act('add')}>{t(m.actions.add)}</DropdownMenuItem>
            <DropdownMenuItem onSelect={act('edit')}>{t(m.actions.edit)}</DropdownMenuItem>
            <DropdownMenuItem onSelect={act('move')}>{t(m.actions.move)}</DropdownMenuItem>
            <DropdownMenuItem
              disabled={row.index === 0}
              onSelect={() => {
                onStep('up');
              }}
            >
              <ArrowUp aria-hidden="true" className="size-4" />
              {t(m.actions.up)}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={last}
              onSelect={() => {
                onStep('down');
              }}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
              {t(m.actions.down)}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                onVisible(!node.is_visible);
              }}
            >
              {t(node.is_visible ? m.actions.hide : m.actions.show)}
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuItem
          onSelect={() => {
            void navigator.clipboard.writeText(node.id);
          }}
        >
          {t(m.actions.copyId)}
        </DropdownMenuItem>
        {canDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={act('delete')}>
              {t(m.actions.delete)}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
