import type { ReactNode } from 'react';
import { useFormat, useT } from '../i18n';
import { listMessages } from './messages';

/** A page whose data owns the screen: the header row, then a `DataTable` that fills what is left. */
export function DataTablePage({ children }: { children: ReactNode }) {
  return <div className="bg-bg flex h-full min-h-0 flex-col">{children}</div>;
}

/** One line above the table: what the list is for, a notice, or the controls that narrow it. */
export function DataTableBar({ children }: { children: ReactNode }) {
  return (
    <div className="bg-bg border-border text-muted-fg flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm">
      {children}
    </div>
  );
}

type DataTableProps = {
  /** Names the table for screen readers. */
  label: string;
  /** Items in the list, for the footer; 0 shows `empty` instead of the table. */
  count: number;
  empty?: ReactNode;
  /** `<thead>` and `<tbody>`; the table styles their cells. */
  children: ReactNode;
};

/**
 * The standard table for a short list that is loaded whole: edge to edge, as tall as the screen
 * allows, with a fixed head and footer, like `ListPage`. A list that is paged, sorted or filtered by
 * the server uses `ListPage`.
 */
export function DataTable({ label, count, empty, children }: DataTableProps) {
  const t = useT();
  const format = useFormat();
  if (count === 0 && empty !== undefined) {
    return <div className="bg-bg min-h-0 flex-1 overflow-auto">{empty}</div>;
  }
  return (
    <>
      <div className="bg-bg min-h-0 flex-1 overflow-auto">
        <table aria-label={label} className="data-table">
          {children}
        </table>
      </div>
      <p className="border-border bg-panel num text-muted-fg flex h-11 shrink-0 items-center border-t px-4">
        {t(listMessages.items, { total: count, count: format.number(count) })}
      </p>
    </>
  );
}

type DataTableGroupProps = { label: string; columns: number; children: ReactNode };

/** Rows that belong together, under a heading row. */
export function DataTableGroup({ label, columns, children }: DataTableGroupProps) {
  return (
    <tbody aria-label={label}>
      <tr className="data-table-group">
        <th scope="rowgroup" colSpan={columns} className="text-left">
          {label}
        </th>
      </tr>
      {children}
    </tbody>
  );
}

/** The buttons at the end of a row. */
export function RowActions({ children }: { children: ReactNode }) {
  return <span className="flex items-center justify-end gap-1">{children}</span>;
}
