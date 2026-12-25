'use no memo';
// FE-70: TanStack Table's instance is not memoizable; this file opts out of the React Compiler, as
// the Virtual call below does.

import type { ApiClientOptions } from '@commerce/api-client';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type RowSelectionState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, MoreHorizontal } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { Checkbox, cn } from '../ui';
import { Cell, textOf, valueAt } from './cells';
import {
  VIRTUALIZE_AFTER,
  type Formatting,
  type ListColumn,
  type ListDefinition,
  type ListRow,
} from './definition';
import { InlineCell } from './inline-cell';
import { listMessages } from './messages';

export type Density = 'comfortable' | 'compact';

/** Compact 44 px (default), comfortable 56 px (design README §2). */
const ROW_HEIGHT: Record<Density, number> = { comfortable: 56, compact: 44 };

/** Elements inside a row that handle their own click. */
const INTERACTIVE =
  'a,button,input,select,textarea,label,[role="checkbox"],[role="switch"],[role="menuitem"],[contenteditable="true"]';

type ListTableProps<Row extends ListRow> = {
  definition: ListDefinition<Row>;
  columns: readonly ListColumn[];
  rows: readonly Row[];
  /** The effective sort: the URL's, or the operation's default. */
  sort: readonly { field: string; direction: 'asc' | 'desc' }[];
  onSort: (field: string) => void;
  selected: ReadonlySet<string>;
  onSelectionChange: (selected: ReadonlySet<string>) => void;
  density: Density;
  base: string;
  formatting: Formatting;
  now: number;
  api: ApiClientOptions;
  channel?: string | undefined;
  channelId?: string | undefined;
  onOpen: (href: string) => void;
};

function ariaSort(
  sort: ListTableProps<ListRow>['sort'],
  column: ListColumn,
): 'ascending' | 'descending' | 'none' | undefined {
  if (!column.sortable) return undefined;
  const key = sort[0];
  if (key?.field !== column.key) return 'none';
  return key.direction === 'asc' ? 'ascending' : 'descending';
}

/**
 * The DataTable of the design (TanStack Table, headless): edge to edge, no card, a fixed column
 * header (the body scrolls under it), row selection with the glowing checkbox, J/K/X/Enter keys,
 * inline edit, a row-actions menu, and a windowed body past `virtualizeAfter` rows (12.5, FE-72).
 */
export function ListTable<Row extends ListRow>({
  definition,
  columns,
  rows,
  sort,
  onSort,
  selected,
  onSelectionChange,
  density,
  base,
  formatting,
  now,
  api,
  channel,
  channelId,
  onOpen,
}: ListTableProps<Row>) {
  const t = useT();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const rowActions = (definition.rowActions ?? []).filter((action) => can(action.permission));
  const resource = t(definition.resourceName);
  const editFor = (column: ListColumn) =>
    definition.inlineEdit?.find((edit) => edit.column === column.key && can(edit.permission));

  const rowSelection: RowSelectionState = Object.fromEntries([...selected].map((id) => [id, true]));
  const columnDefs: ColumnDef<Row>[] = [
    { id: 'select' },
    ...columns.map((column): ColumnDef<Row> => ({
      id: column.key,
      accessorFn: (row) => valueAt(row, column.key),
      header: column.labelText ?? t(column.label),
    })),
  ];

  /** The display, or the inline editor, of one cell. */
  const renderCell = (row: Row, column: ListColumn) => {
    const value = valueAt(row, column.key);
    const label = definition.rowLabel(row);
    const display = column.render ? (
      column.render(row, {
        formatting,
        now,
        href: definition.rowHref(row, base),
        onOpen,
        channel,
        channelId,
      })
    ) : (
      <Cell
        column={column}
        value={value}
        formatting={formatting}
        now={now}
        href={definition.rowHref(row, base)}
        onOpen={onOpen}
      />
    );
    const edit = editFor(column);
    return edit ? (
      <InlineCell
        edit={edit}
        row={row}
        rowLabel={label}
        columnLabel={column.labelText ?? t(column.label)}
        current={textOf(value)}
        display={display}
        api={api}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: [definition.operation.name] });
        }}
      />
    ) : (
      display
    );
  };

  // Sorting, paging and filtering are server-driven (URL state): the table only models columns,
  // rows and the selection.
  // eslint-disable-next-line react-hooks/incompatible-library -- FE-70: TanStack Table's instance is not memoizable; documented at the top of the file
  const table = useReactTable({
    data: rows as Row[],
    columns: columnDefs,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    enableRowSelection: true,
    state: {
      rowSelection,
      sorting: sort.map((key) => ({ id: key.field, desc: key.direction === 'desc' })),
    },
    onRowSelectionChange: (updater) => {
      const next = typeof updater === 'function' ? updater(rowSelection) : updater;
      onSelectionChange(new Set(Object.keys(next).filter((id) => next[id])));
    },
  });
  const tableRows = table.getRowModel().rows;
  const focusedIndex = tableRows.findIndex((row) => row.id === focusedId);
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = !allSelected && rows.some((row) => selected.has(row.id));

  const virtualize = rows.length > (definition.virtualizeAfter ?? VIRTUALIZE_AFTER);
  const virtualizer = useVirtualizer({
    count: virtualize ? rows.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT[density],
    overscan: 8,
  });
  const items = virtualize
    ? virtualizer.getVirtualItems()
    : tableRows.map((_, index) => ({ index, start: 0, end: 0 }));
  const padTop = virtualize ? (items[0]?.start ?? 0) : 0;
  const padBottom = virtualize ? virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0) : 0;
  const span = columns.length + 2;

  const focusRow = (index: number) => {
    const row = tableRows[Math.max(0, Math.min(tableRows.length - 1, index))];
    if (!row) return;
    setFocusedId(row.id);
    if (virtualize) virtualizer.scrollToIndex(tableRows.indexOf(row));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    // Keys typed inside a cell editor or on a link belong to that control.
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey)
      return;
    const key = event.key.toLowerCase();
    if (key === 'j' || key === 'arrowdown') focusRow(focusedIndex + 1);
    else if (key === 'k' || key === 'arrowup') focusRow(focusedIndex < 0 ? 0 : focusedIndex - 1);
    else if (key === 'x' && focusedId)
      tableRows.find((row) => row.id === focusedId)?.toggleSelected();
    else if (key === 'enter' && focusedIndex >= 0) {
      const row = tableRows[focusedIndex];
      if (row) onOpen(definition.rowHref(row.original, base));
    } else return;
    event.preventDefault();
  };

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-auto"
      data-virtualized={virtualize ? 'true' : undefined}
    >
      <table
        role="grid"
        tabIndex={0}
        aria-label={t(listMessages.tableLabel, { resource })}
        aria-activedescendant={focusedId ? `row-${focusedId}` : undefined}
        aria-rowcount={rows.length + 1}
        className="w-full border-separate border-spacing-0 text-left text-sm outline-none focus-visible:shadow-none"
        onKeyDown={onKeyDown}
      >
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                if (header.column.id === 'select') {
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      className="border-border bg-panel sticky top-0 z-10 w-10 border-b py-2 pr-0 pl-4"
                    >
                      <Checkbox
                        aria-label={t(listMessages.selectAllRows)}
                        checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                        onCheckedChange={(checked) => {
                          table.toggleAllPageRowsSelected(checked);
                        }}
                      />
                    </th>
                  );
                }
                const column = columns.find((item) => item.key === header.column.id);
                if (!column) return null;
                const direction = ariaSort(sort, column);
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={direction}
                    className={cn(
                      'text-muted-fg border-border bg-panel sticky top-0 z-10 border-b px-3 py-2 text-xs font-medium whitespace-nowrap',
                      column.align === 'right' && 'text-right',
                    )}
                    {...(column.minWidth ? { style: { minWidth: column.minWidth } } : {})}
                  >
                    {column.sortable ? (
                      <button
                        type="button"
                        className="hover:text-fg inline-flex items-center gap-1"
                        onClick={() => {
                          onSort(column.key);
                        }}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        <span aria-hidden="true" className="inline-block size-3">
                          {direction === 'ascending' ? (
                            <ArrowUp className="size-3" />
                          ) : direction === 'descending' ? (
                            <ArrowDown className="size-3" />
                          ) : null}
                        </span>
                      </button>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </th>
                );
              })}
              {rowActions.length > 0 ? (
                <th
                  scope="col"
                  className="border-border bg-panel sticky top-0 z-10 w-px border-b px-3 py-2"
                >
                  <span className="sr-only">{t(listMessages.actions)}</span>
                </th>
              ) : null}
            </tr>
          ))}
        </thead>
        <tbody>
          {padTop > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: padTop }} colSpan={span} />
            </tr>
          ) : null}
          {items.map(({ index }) => {
            const row = tableRows[index];
            if (!row) return null;
            const label = definition.rowLabel(row.original);
            const isSelected = row.getIsSelected();
            return (
              <tr
                key={row.id}
                id={`row-${row.id}`}
                aria-rowindex={index + 2}
                aria-selected={isSelected}
                data-focused={row.id === focusedId ? 'true' : undefined}
                className="hover:bg-row-hover aria-selected:row-selected group data-[focused=true]:bg-subtle cursor-pointer"
                style={{ height: ROW_HEIGHT[density] }}
                onClick={(event) => {
                  // A click on the row itself opens it (F25 §12.8.1); controls inside keep their own click.
                  const target = event.target as HTMLElement;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  if (target.closest(INTERACTIVE) || window.getSelection()?.toString()) return;
                  onOpen(definition.rowHref(row.original, base));
                }}
              >
                <td className="border-border w-10 border-b py-0 pr-0 pl-4">
                  <Checkbox
                    aria-label={t(listMessages.selectRow, { row: label })}
                    checked={isSelected}
                    onCheckedChange={(checked) => {
                      row.toggleSelected(checked);
                    }}
                  />
                </td>
                {row.getVisibleCells().map((cell) => {
                  if (cell.column.id === 'select') return null;
                  const column = columns.find((item) => item.key === cell.column.id);
                  return (
                    <td
                      key={cell.id}
                      className={cn(
                        'border-border border-b px-3 py-0 whitespace-nowrap',
                        column?.align === 'right' && 'num text-right',
                        (column?.type === 'money' ||
                          column?.type === 'number' ||
                          column?.type === 'percent') &&
                          'num',
                      )}
                    >
                      {column ? renderCell(row.original, column) : null}
                    </td>
                  );
                })}
                {rowActions.length > 0 ? (
                  <td className="border-border border-b px-3 py-0 text-right whitespace-nowrap">
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger
                        aria-label={t(listMessages.rowActions, { row: label })}
                        className="text-muted-fg hover:bg-subtle hover:text-fg rounded-md p-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                      >
                        <MoreHorizontal aria-hidden="true" className="size-4" />
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="end"
                          sideOffset={4}
                          className="bg-bg border-border z-50 min-w-40 rounded-lg border p-1 shadow-lg"
                        >
                          {rowActions.map((action) => (
                            <DropdownMenu.Item
                              key={action.key}
                              onSelect={() => {
                                void action.run(row.original, { api });
                              }}
                              className="data-[highlighted]:bg-subtle flex cursor-pointer items-center rounded-md px-2 py-1.5 text-sm outline-none"
                            >
                              {t(action.label)}
                            </DropdownMenu.Item>
                          ))}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </td>
                ) : null}
              </tr>
            );
          })}
          {padBottom > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: padBottom }} colSpan={span} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
