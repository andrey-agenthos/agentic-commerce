import type { ApiClientOptions } from '@commerce/api-client';
import type { ComparisonOp, Operation, PermissionExpression, SortKey } from '@commerce/contracts';
import type { MessageDescriptor } from '../i18n';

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
  | 'country';

import type { StatusTone } from '../ui/status-badge';
export type { StatusTone };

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
};

export type FilterEditorKind =
  'multi_select' | 'text' | 'boolean' | 'number_range' | 'date_range' | 'entity_picker';

export type FilterFieldDef = {
  /** The path the list operation filters on. */
  key: string;
  label: MessageDescriptor;
  editor: FilterEditorKind;
  options?: readonly { value: string; label: MessageDescriptor }[];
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
  run: (request: BulkRequest, context: { api: ApiClientOptions }) => Promise<BulkOutcome>;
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
  statusTabs?: { field: string };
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
