import type { ApiClientOptions } from '@commerce/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { Cell, textOf, valueAt } from './cells';
import {
  VIRTUALIZE_AFTER,
  type Formatting,
  type ListColumn,
  type ListDefinition,
  type ListRow,
} from './definition';
import { GLYPH_ASC, GLYPH_DESC } from './glyphs';
import { InlineCell } from './inline-cell';
import { listMessages } from './messages';

export type Density = 'comfortable' | 'compact';

const ROW_HEIGHT: Record<Density, number> = { comfortable: 52, compact: 36 };
const CELL_PADDING: Record<Density, string> = { comfortable: 'px-3 py-3', compact: 'px-3 py-1.5' };

type ListTableProps<Row extends ListRow> = {
  definition: ListDefinition<Row>;
  columns: readonly ListColumn[];
  rows: readonly Row[];
  /** The effective sort: the URL's, or the operation's default. */
  sort: readonly { field: string; direction: 'asc' | 'desc' }[];
  onSort: (field: string) => void;
  selected: ReadonlySet<string>;
  onToggleRow: (id: string) => void;
  onTogglePage: (select: boolean) => void;
  density: Density;
  base: string;
  formatting: Formatting;
  now: number;
  api: ApiClientOptions;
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
 * The table of a list page: sticky header, sortable columns, row selection, J/K/X/Enter keys,
 * inline edit, and a windowed body past `virtualizeAfter` rows (12.5, FE-72).
 */
export function ListTable<Row extends ListRow>({
  definition,
  columns,
  rows,
  sort,
  onSort,
  selected,
  onToggleRow,
  onTogglePage,
  density,
  base,
  formatting,
  now,
  api,
  onOpen,
}: ListTableProps<Row>) {
  const t = useT();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIndex = rows.findIndex((row) => row.id === focusedId);

  const virtualize = rows.length > (definition.virtualizeAfter ?? VIRTUALIZE_AFTER);
  // eslint-disable-next-line react-hooks/incompatible-library -- FE-70: TanStack Virtual returns unmemoizable functions; the page opts out of compilation for this call
  const virtualizer = useVirtualizer({
    count: virtualize ? rows.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT[density],
    overscan: 8,
  });
  const items = virtualize
    ? virtualizer.getVirtualItems()
    : rows.map((_, index) => ({ index, start: 0, end: 0 }));
  const padTop = virtualize ? (items[0]?.start ?? 0) : 0;
  const padBottom = virtualize ? virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0) : 0;

  const rowActions = (definition.rowActions ?? [])
    .filter((action) => can(action.permission))
    .slice(0, 3);
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const resource = t(definition.resourceName);
  const editFor = (column: ListColumn) =>
    definition.inlineEdit?.find((edit) => edit.column === column.key && can(edit.permission));

  const focusRow = (index: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    setFocusedId(row.id);
    if (virtualize) virtualizer.scrollToIndex(rows.indexOf(row));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    // Keys typed inside a cell editor or on a link belong to that control.
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey)
      return;
    const key = event.key.toLowerCase();
    if (key === 'j' || key === 'arrowdown') focusRow(focusedIndex + 1);
    else if (key === 'k' || key === 'arrowup') focusRow(focusedIndex < 0 ? 0 : focusedIndex - 1);
    else if (key === 'x' && focusedId) onToggleRow(focusedId);
    else if (key === 'enter' && focusedIndex >= 0) {
      const row = rows[focusedIndex];
      if (row) onOpen(definition.rowHref(row, base));
    } else return;
    event.preventDefault();
  };

  return (
    <div
      ref={scroller}
      className={virtualize ? 'max-h-[70vh] overflow-auto' : 'overflow-x-auto'}
      data-virtualized={virtualize ? 'true' : undefined}
    >
      <table
        role="grid"
        tabIndex={0}
        aria-label={t(listMessages.tableLabel, { resource })}
        aria-activedescendant={focusedId ? `row-${focusedId}` : undefined}
        aria-rowcount={rows.length + 1}
        className="w-full border-collapse text-left text-sm"
        onKeyDown={onKeyDown}
      >
        <thead className="bg-panel sticky top-0 z-10">
          <tr className="border-border border-b">
            <th scope="col" className="w-10 px-3 py-2">
              <input
                type="checkbox"
                aria-label={t(listMessages.selectAllRows)}
                checked={allSelected}
                onChange={(event) => {
                  onTogglePage(event.target.checked);
                }}
              />
            </th>
            {columns.map((column) => {
              const label = column.labelText ?? t(column.label);
              const direction = ariaSort(sort, column);
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={direction}
                  className={`text-muted-fg px-3 py-2 text-xs font-medium ${column.align === 'right' ? 'text-right' : ''}`}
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
                      {label}
                      <span aria-hidden="true">
                        {direction === 'ascending'
                          ? GLYPH_ASC
                          : direction === 'descending'
                            ? GLYPH_DESC
                            : ''}
                      </span>
                    </button>
                  ) : (
                    label
                  )}
                </th>
              );
            })}
            {rowActions.length > 0 ? (
              <th scope="col" className="w-px px-3 py-2">
                <span className="sr-only">{t(listMessages.actions)}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {padTop > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: padTop }} colSpan={columns.length + 2} />
            </tr>
          ) : null}
          {items.map(({ index }) => {
            const row = rows[index];
            if (!row) return null;
            const href = definition.rowHref(row, base);
            const label = definition.rowLabel(row);
            const isSelected = selected.has(row.id);
            return (
              <tr
                key={row.id}
                id={`row-${row.id}`}
                aria-rowindex={index + 2}
                aria-selected={isSelected}
                data-focused={row.id === focusedId ? 'true' : undefined}
                className="border-border hover:bg-subtle group data-[focused=true]:bg-subtle aria-selected:bg-info-bg border-b data-[focused=true]:outline-2 data-[focused=true]:-outline-offset-2"
                {...(virtualize ? { style: { height: ROW_HEIGHT[density] } } : {})}
              >
                <td className={`${CELL_PADDING[density]} w-10`}>
                  <input
                    type="checkbox"
                    aria-label={t(listMessages.selectRow, { row: label })}
                    checked={isSelected}
                    onChange={() => {
                      onToggleRow(row.id);
                    }}
                  />
                </td>
                {columns.map((column) => {
                  const value = valueAt(row, column.key);
                  const display = (
                    <Cell
                      column={column}
                      value={value}
                      formatting={formatting}
                      now={now}
                      href={href}
                      onOpen={onOpen}
                    />
                  );
                  const edit = editFor(column);
                  return (
                    <td
                      key={column.key}
                      className={`${CELL_PADDING[density]} ${column.align === 'right' ? 'text-right' : ''}`}
                    >
                      {edit ? (
                        <InlineCell
                          edit={edit}
                          row={row}
                          rowLabel={label}
                          columnLabel={column.labelText ?? t(column.label)}
                          current={textOf(value)}
                          display={display}
                          api={api}
                          onSaved={() => {
                            void queryClient.invalidateQueries({
                              queryKey: [definition.operation.name],
                            });
                          }}
                        />
                      ) : (
                        display
                      )}
                    </td>
                  );
                })}
                {rowActions.length > 0 ? (
                  <td className={`${CELL_PADDING[density]} whitespace-nowrap`}>
                    <span className="flex gap-1 opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                      {rowActions.map((action) => (
                        <button
                          key={action.key}
                          type="button"
                          aria-label={`${t(action.label)}: ${label}`}
                          className="border-border rounded border px-2 py-0.5 text-xs"
                          onClick={() => {
                            void action.run(row, { api });
                          }}
                        >
                          {t(action.label)}
                        </button>
                      ))}
                    </span>
                  </td>
                ) : null}
              </tr>
            );
          })}
          {padBottom > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: padBottom }} colSpan={columns.length + 2} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
