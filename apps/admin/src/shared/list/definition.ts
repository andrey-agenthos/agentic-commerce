import type { ApiClientOptions } from '@commerce/api-client';
import type { ComparisonOp, Operation, PermissionExpression, SortKey } from '@commerce/contracts';
import type { ReactNode } from 'react';
import type { MessageDescriptor, Translate } from '../i18n';
import type { FilterChip } from './list-state';

/** The column types and their default renderers (F25 8.3). */
export type ColumnType =
  | 'text'
  | 'link'
  | 'number'
  | 'money'
  | 'percent'
  | 'date'
  | 'datetime'
  | 'status'
  | 'tags'
  | 'person'
  | 'channel'
  | 'image'
  | 'boolean'
  | 'progress'
  | 'country'
  /** Rendered by the column's `render` (composite cells such as thumbnail + name). */
  | 'custom';

import type { StatusTone } from '../ui/status-badge';
export type { StatusTone };

/** What a custom cell renderer gets besides the row. */
export type CellContext = {
  formatting: Formatting;
  now: number;
  /** The row's detail link. */
  href: string;
  onOpen: (href: string) => void;
  /** The channel the list is scoped to (first slug), when there is one. */
  channel: string | undefined;
  /** The id of that channel, as rows name it. */
  channelId: string | undefined;
};

export type ListColumn = {
  /** Dotted path into the row; `metadata.<key>` for a metadata column. */
  key: string;
  label: MessageDescriptor;
  /** Replaces `label` for columns the user adds at runtime (`metadata.<key>`). */
  labelText?: string;
  type: ColumnType;
  sortable?: boolean;
  /** Shown until the user chooses columns. */
  default?: boolean;
  align?: 'right';
  minWidth?: number;
  /** The module's status map for `status` columns. */
  statuses?: Readonly<Record<string, { label: MessageDescriptor; tone: StatusTone }>>;
  /** Renders a `custom` column; the row is the list's row type. */
  render?: (row: ListRow, context: CellContext) => ReactNode;
};

/** The merchant's own name of a column, filter field or option, else its message. */
export function labelOf(
  t: Translate,
  item: { label: MessageDescriptor; labelText?: string | undefined },
): string {
  return item.labelText ?? t(item.label);
}

export type FilterEditorKind =
  'multi_select' | 'text' | 'boolean' | 'number_range' | 'date_range' | 'entity_picker';

export type FilterFieldDef = {
  /** The path the list operation filters on. */
  key: string;
  label: MessageDescriptor;
  /** Replaces `label` for a field named by the merchant (an attribute). */
  labelText?: string;
  editor: FilterEditorKind;
  options?: readonly { value: string; label: MessageDescriptor; labelText?: string }[];
  /** Operators a `text` editor offers; default `contains` and `eq`. */
  ops?: readonly ComparisonOp[];
};

/** What a bulk action receives: the selected ids, or "everything matching the current filters". */
export type BulkRequest =
  | { kind: 'ids'; ids: readonly string[] }
  | {
      kind: 'all_matching';
      filter: string | undefined;
      search: string | undefined;
      channel: string | undefined;
      /** Extra list input of the module's `filterMapping` (e.g. `catalog_filter`). */
      extra: Readonly<Record<string, unknown>> | undefined;
    };

/** What a bulk action's own dialog gets: the request, the selected rows of the page and the way out. */
export type BulkDialogProps = {
  request: BulkRequest;
  /** The selected rows that are on the current page (all of them for an `ids` request). */
  rows: readonly ListRow[];
  /** Selected or matching count. */
  count: number;
  api: ApiClientOptions;
  /** Closes the dialog without refreshing. */
  onClose: () => void;
  /** Closes it, clears the selection and refreshes the list. */
  onDone: () => void;
};

/** `job`: more than `maxSync` items or "all matching" runs as an F23 bulk operation (12.5). */
export type BulkOutcome = { status: 'done' } | { status: 'job'; jobId?: string };

export type BulkActionDef = {
  key: string;
  label: MessageDescriptor;
  permission: PermissionExpression;
  destructive?: boolean;
  /** Up to this many selected rows run synchronously; default 100. */
  maxSync?: number;
  /** The action cannot run on "all matching" (it needs ids). */
  idsOnly?: boolean;
  /** Runs without a dialog (a destructive one gets the framework's confirmation). */
  run?: (request: BulkRequest, context: { api: ApiClientOptions }) => Promise<BulkOutcome>;
  /** The module's own dialog (inputs, per-item results); replaces `run`. */
  dialog?: (props: BulkDialogProps) => ReactNode;
};

export type RowActionDef<Row> = {
  key: string;
  label: MessageDescriptor;
  permission: PermissionExpression;
  run: (row: Row, context: { api: ApiClientOptions }) => Promise<void> | void;
};

export type InlineEditDef<Row> = {
  column: string;
  kind: 'text' | 'number';
  permission: PermissionExpression;
  /** Sends the update operation with `expected_version` (BR-F25-50); a rejection is shown in the cell. */
  save: (row: Row, value: string, context: { api: ApiClientOptions }) => Promise<void>;
};

/** A definition whatever its row type: for code that never reads a row (contravariant `never`). */
export type AnyListDefinition = ListDefinition<never>;

export type ListRow = { id: string } & Readonly<Record<string, unknown>>;

/** What the module fulfils for each list screen (F25 8.3). */
export type ListDefinition<Row extends ListRow = ListRow> = {
  resourceKey: string;
  /** A `*.list` operation (`listInput`/`listOutput`). */
  operation: Operation;
  title: MessageDescriptor;
  /** The resource name in the count and the table label, e.g. "orders". */
  resourceName: MessageDescriptor;
  /** `{count} orders`. */
  countLabel: MessageDescriptor;
  columns: readonly ListColumn[];
  filterFields: readonly FilterFieldDef[];
  /** The column that renders the row link (a `link` column), by key. */
  rowLabel: (row: Row) => string;
  /** Detail route of a row; `base` is `/{org}/{store}/{env}`. */
  rowHref: (row: Row, base: string) => string;
  defaultSort?: readonly Pick<SortKey, 'field' | 'direction'>[];
  pageSizes?: readonly number[];
  /** Pages with more rows than this render a window of them (FE-72, default 100). */
  virtualizeAfter?: number;
  /**
   * Status tabs under the title (design README §2): All plus one tab per option of this
   * `multi_select` filter field. A tab is a filter on that field, so it lives in the URL.
   */
  statusTabs?: {
    field: string;
    /** More tabs that are a filter of their own (e.g. "Missing info"). */
    extra?: readonly { value: string; label: MessageDescriptor; chips: readonly FilterChip[] }[];
  };
  /**
   * Splits the chips into the operation's `filter` and extra inputs (`catalog_filter`); without it
   * every chip is a predicate. `channel` is the first channel slug of the list.
   */
  filterMapping?: (
    chips: readonly FilterChip[],
    context: { channel: string | undefined },
  ) => { filter: readonly FilterChip[]; extra: Readonly<Record<string, unknown>> };
  /** Input sent with every request of this list (the Trash view's `include_deleted`). */
  fixedInput?: Readonly<Record<string, unknown>>;
  /** Users can add `metadata.<key>` columns. */
  metadataColumns?: boolean;
  bulkActions?: readonly BulkActionDef[];
  rowActions?: readonly RowActionDef<Row>[];
  inlineEdit?: readonly InlineEditDef<Row>[];
  primaryAction?: {
    label: MessageDescriptor;
    href: (base: string) => string;
    permission: PermissionExpression;
  };
  /** Links beside the primary action (Trash, Import). */
  secondaryActions?: readonly {
    label: MessageDescriptor;
    href: (base: string) => string;
    permission: PermissionExpression;
  }[];
  export?: { entity: string; permission: PermissionExpression };
  emptyState: {
    title: MessageDescriptor;
    body: MessageDescriptor;
    cta?: {
      label: MessageDescriptor;
      href: (base: string) => string;
      permission: PermissionExpression;
    };
  };
};

/** What the export modal of F23 is opened with: the current filter, columns and sort (12.5). */
export type ExportRequest = {
  entity: string;
  filter: string | undefined;
  search: string | undefined;
  channel: string | undefined;
  sort: string | undefined;
  columns: readonly string[];
};

export type Formatting = { locale: string; timeZone: string };

export const DEFAULT_PAGE_SIZES = [20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 50;
export const VIRTUALIZE_AFTER = 100;
