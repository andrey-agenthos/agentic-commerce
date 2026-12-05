import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { EmptyPanel, ErrorPanel } from '../ui';
import { BulkBar } from './bulk-bar';
import { defaultColumnKeys, resolveColumns } from './columns';
import {
  DEFAULT_PAGE_SIZES,
  type ExportRequest,
  type Formatting,
  type ListDefinition,
  type ListRow,
} from './definition';
import { listQuery, type ListResult } from './list-query';
import {
  chipsToFilterText,
  encodeFilter,
  encodeSort,
  parseListState,
  stateSignature,
  type ListSearch,
  type ListState,
} from './list-state';
import { ListTable, type Density } from './list-table';
import { ListToolbar } from './list-toolbar';
import { listMessages } from './messages';
import { Pagination } from './pagination';

const PLATEAU = 10_000;

export type ListPageProps<Row extends ListRow> = {
  definition: ListDefinition<Row>;
  /** The route's validated search (`listSearchSchema`). */
  search: ListSearch;
  /** Merges a patch into the URL's search; a key set to `undefined` is removed. */
  onSearchChange: (patch: Partial<ListSearch>) => void;
  environmentId: string;
  environmentType: string;
  /** `/{org}/{store}/{env}` — the base of every row link. */
  base: string;
  formatting: Formatting;
  channels?: readonly { slug: string; code: string }[];
  /** A channel-restricted user cannot clear the channel chip (BR-F25-04). */
  channelLocked?: boolean;
  onOpen: (href: string) => void;
  /** Opens the F23 export modal; without it the Export action is not shown. */
  onExport?: (request: ExportRequest) => void;
  /** Wall clock for relative dates (tests pin it). */
  now?: number;
};

/**
 * The list page pattern of F25 12.5: header, toolbar, table, bulk bar, pagination and the
 * loading, empty and error states. A module fulfils a `ListDefinition` and mounts this.
 */
export function ListPage<Row extends ListRow>(props: ListPageProps<Row>) {
  const {
    definition,
    search,
    onSearchChange,
    environmentId,
    base,
    formatting,
    channels = [],
    channelLocked = false,
    onOpen,
    onExport,
  } = props;
  const t = useT();
  const { can } = useAccess();
  const router = useRouter();
  const { api } = router.options.context;
  const [now] = useState(() => props.now ?? Date.now());
  const [visibleColumns, setVisibleColumns] = useState(() => defaultColumnKeys(definition));
  const [density, setDensity] = useState<Density>('comfortable');
  const [searchKey, setSearchKey] = useState(0);

  const state = parseListState(search, definition);
  const query = useQuery(listQuery(api, environmentId, definition, state));
  const columns = resolveColumns(definition, visibleColumns);
  const effectiveSort = state.sort.length > 0 ? state.sort : (definition.defaultSort ?? []);
  const formatNumber = (value: number) => new Intl.NumberFormat(formatting.locale).format(value);
  const sizes = definition.pageSizes ?? DEFAULT_PAGE_SIZES;

  /** Any change of the result set returns to the first page (cursors are bound to their filter). */
  const change = (patch: Partial<ListSearch>) => {
    onSearchChange({ after: undefined, ...patch });
  };

  const total = query.data?.total_count;
  const count =
    total === undefined
      ? null
      : t(definition.countLabel, {
          count: t(
            total > PLATEAU || query.data?.total_count_is_estimate
              ? listMessages.countAtLeast
              : listMessages.countExact,
            {
              count: formatNumber(Math.min(total, PLATEAU)),
            },
          ),
        });
  const channel = channels.find((item) => item.slug === state.channel);
  const channelLabel = state.channel ? (channel?.code ?? state.channel) : null;
  const filtered = state.chips.length > 0 || state.q !== '' || !!state.channel;

  const exportRequest = (): ExportRequest => ({
    entity: definition.export?.entity ?? definition.resourceKey,
    filter: chipsToFilterText(state.chips),
    search: state.q === '' ? undefined : state.q,
    channel: state.channel,
    sort: encodeSort(effectiveSort),
    columns: visibleColumns,
  });

  return (
    <div className="flex flex-col">
      <header className="flex items-center gap-3 px-4 pt-4">
        <h1 className="text-xl font-semibold">{t(definition.title)}</h1>
        {count ? <span className="text-muted-fg text-sm">{count}</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {definition.export && onExport && can(definition.export.permission) ? (
            <button
              type="button"
              className="border-border rounded border px-3 py-1.5 text-sm"
              onClick={() => {
                onExport(exportRequest());
              }}
            >
              {t(listMessages.export)}
            </button>
          ) : null}
          {definition.primaryAction && can(definition.primaryAction.permission) ? (
            <a
              href={definition.primaryAction.href(base)}
              className="bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium"
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                onOpen(definition.primaryAction?.href(base) ?? base);
              }}
            >
              {t(definition.primaryAction.label)}
            </a>
          ) : null}
        </span>
      </header>
      <ListToolbar
        definition={definition}
        state={state}
        channelLabel={channelLabel}
        channelLocked={channelLocked}
        sortFields={definition.columns.filter((column) => column.sortable)}
        effectiveSort={effectiveSort}
        visibleColumns={visibleColumns}
        density={density}
        searchKey={searchKey}
        onSearch={(q) => {
          change({ q: q === '' ? undefined : q });
        }}
        onChips={(chips) => {
          change({ filter: encodeFilter(chips) });
        }}
        onClearChannel={() => {
          change({ channel: undefined });
        }}
        onClearAll={() => {
          setSearchKey((key) => key + 1);
          change({
            q: undefined,
            filter: undefined,
            ...(channelLocked ? {} : { channel: undefined }),
          });
        }}
        onSortChange={(field, direction) => {
          change({ sort: field ? encodeSort([{ field, direction }]) : undefined });
        }}
        onColumns={setVisibleColumns}
        onDensity={setDensity}
        onRefresh={() => {
          void query.refetch();
        }}
      />
      {query.isFetching && query.data ? (
        <div
          role="status"
          aria-label={t(listMessages.refetching)}
          className="bg-accent h-0.5 w-full animate-pulse"
        />
      ) : null}
      {query.isError && query.data ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      <ListResults
        // Selection and cursor trail belong to one result set.
        key={stateSignature(state)}
        {...props}
        state={state}
        result={query.data}
        pending={query.isPending}
        error={query.isError && !query.data ? query.error : null}
        onRetry={() => {
          void query.refetch();
        }}
        columns={columns}
        effectiveSort={effectiveSort}
        density={density}
        now={now}
        filtered={filtered}
        sizes={sizes}
        formatNumber={formatNumber}
        change={change}
        onClearFilters={() => {
          setSearchKey((key) => key + 1);
          change({
            q: undefined,
            filter: undefined,
            ...(channelLocked ? {} : { channel: undefined }),
          });
        }}
      />
    </div>
  );
}

type ListResultsProps<Row extends ListRow> = ListPageProps<Row> & {
  state: ListState;
  result: ListResult<Row> | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  columns: ReturnType<typeof resolveColumns>;
  effectiveSort: readonly { field: string; direction: 'asc' | 'desc' }[];
  density: Density;
  now: number;
  filtered: boolean;
  sizes: readonly number[];
  formatNumber: (value: number) => string;
  change: (patch: Partial<ListSearch>) => void;
  onClearFilters: () => void;
};

function SkeletonRows() {
  const t = useT();
  return (
    <div
      role="status"
      aria-label={t(listMessages.refetching)}
      className="flex flex-col gap-2 px-4 py-3"
    >
      {Array.from({ length: 10 }, (_, index) => (
        // Placeholder rows have no identity and never reorder.
        <div key={index} className="bg-subtle h-8 animate-pulse rounded" />
      ))}
    </div>
  );
}

function ListResults<Row extends ListRow>({
  definition,
  state,
  result,
  pending,
  error,
  onRetry,
  columns,
  effectiveSort,
  density,
  now,
  filtered,
  sizes,
  formatNumber,
  change,
  onClearFilters,
  onSearchChange,
  environmentId,
  environmentType,
  base,
  formatting,
  onOpen,
}: ListResultsProps<Row>) {
  const t = useT();
  const { can } = useAccess();
  const router = useRouter();
  const queryClient = useQueryClient();
  const api = { ...router.options.context.api, environmentId };
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  // Cursors of the pages already visited, so Previous can go back without a `before` cursor.
  const [trail, setTrail] = useState<readonly (string | undefined)[]>([]);

  if (pending) return <SkeletonRows />;
  if (error)
    return (
      <div className="p-4">
        <ErrorPanel error={error} onRetry={onRetry} />
      </div>
    );
  const rows = result?.items ?? [];

  if (rows.length === 0) {
    const cta = definition.emptyState.cta;
    return filtered ? (
      <EmptyPanel
        title={t(listMessages.emptyFiltered)}
        body={t(listMessages.emptyFilteredBody)}
        actions={
          <button
            type="button"
            className="border-border rounded border px-3 py-1.5 text-sm"
            onClick={onClearFilters}
          >
            {t(listMessages.clearFilters)}
          </button>
        }
      />
    ) : (
      <EmptyPanel
        title={t(definition.emptyState.title)}
        body={t(definition.emptyState.body)}
        actions={
          cta && can(cta.permission) ? (
            <a
              href={cta.href(base)}
              className="bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium"
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                onOpen(cta.href(base));
              }}
            >
              {t(cta.label)}
            </a>
          ) : null
        }
      />
    );
  }

  const toggleRow = (id: string) => {
    setAllMatching(false);
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const togglePage = (select: boolean) => {
    setAllMatching(false);
    const next = new Set(selected);
    for (const row of rows) {
      if (select) next.add(row.id);
      else next.delete(row.id);
    }
    setSelected(next);
  };
  const clearSelection = () => {
    setSelected(new Set());
    setAllMatching(false);
  };

  const sortBy = (field: string) => {
    const current = effectiveSort[0];
    const direction = current?.field === field && current.direction === 'asc' ? 'desc' : 'asc';
    change({ sort: encodeSort([{ field, direction }]) });
  };

  const pageFullySelected = rows.every((row) => selected.has(row.id));
  const pageInfo = result?.page_info;

  return (
    <>
      <ListTable
        definition={definition}
        columns={columns}
        rows={rows}
        sort={effectiveSort}
        onSort={sortBy}
        selected={selected}
        onToggleRow={toggleRow}
        onTogglePage={togglePage}
        density={density}
        base={base}
        formatting={formatting}
        now={now}
        api={api}
        onOpen={onOpen}
      />
      <p className="text-muted-fg px-4 py-1 text-xs">{t(listMessages.keyboardHint)}</p>
      <Pagination
        hasNext={pageInfo?.has_next_page === true}
        canGoBack={state.after !== undefined}
        size={state.size}
        sizes={sizes}
        onPrevious={() => {
          const previous = trail.at(-1);
          setTrail(trail.slice(0, -1));
          onSearchChange({ after: previous });
        }}
        onNext={() => {
          if (!pageInfo?.end_cursor) return;
          setTrail([...trail, state.after]);
          onSearchChange({ after: pageInfo.end_cursor });
        }}
        onSize={(size) => {
          change({ size: String(size) });
        }}
      />
      <BulkBar
        definition={definition}
        selectedIds={[...selected]}
        allMatching={allMatching}
        totalMatching={result?.total_count}
        pageFullySelected={pageFullySelected}
        pageRowCount={rows.length}
        filterText={chipsToFilterText(state.chips)}
        search={state.q === '' ? undefined : state.q}
        channel={state.channel}
        environmentType={environmentType}
        api={api}
        formatNumber={formatNumber}
        onSelectAllMatching={() => {
          setAllMatching(true);
        }}
        onClear={clearSelection}
        onDone={() => {
          clearSelection();
          void queryClient.invalidateQueries({ queryKey: [definition.operation.name] });
        }}
      />
    </>
  );
}
