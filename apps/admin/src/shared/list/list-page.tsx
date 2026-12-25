import { SAVED_VIEW_RESOURCES, type SavedViewResource } from '@commerce/contracts';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useAccess } from '../access';
import { useChannelFilter } from '../channel-filter';
import { useT } from '../i18n';
import {
  Button,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  Tabs,
  TabsList,
  TabsTrigger,
  useHasAreaTabs,
} from '../ui';
import { preferencesQuery, savePreference } from '../preferences';
import { isPristine, savedViewsQuery, viewToSearch, ViewMenu } from '../views';
import { BulkBar } from './bulk-bar';
import { defaultColumnKeys, resolveColumns } from './columns';
import {
  DEFAULT_PAGE_SIZES,
  labelOf,
  type ExportRequest,
  type Formatting,
  type ListDefinition,
  type ListRow,
} from './definition';
import { listQuery, type ListResult } from './list-query';
import {
  chipsToFilterText,
  encodeFilter,
  type FilterChip,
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
  /** A list that is one tab of an area: the area's title heads the page. */
  area?: { title: string };
  /** The route's validated search (`listSearchSchema`). */
  search: ListSearch;
  /** Merges a patch into the URL's search; a key set to `undefined` is removed. */
  onSearchChange: (patch: Partial<ListSearch>) => void;
  environmentId: string;
  environmentType: string;
  /** `/{org}/{store}/{env}` — the base of every row link. */
  base: string;
  formatting: Formatting;
  channels?: readonly { id: string; slug: string; code: string }[];
  /** A channel-restricted user cannot clear the channel chip (BR-F25-04). */
  channelLocked?: boolean;
  onOpen: (href: string) => void;
  /** Opens the F23 export modal; without it the Export action is not shown. */
  onExport?: (request: ExportRequest) => void;
  /** Extra header actions of the module (a panel opener), before the secondary links. */
  headerActions?: ReactNode;
  /** Extra actions of the empty state, after the call to action (templates). */
  emptyActions?: ReactNode;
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
    search: urlSearch,
    onSearchChange: emitSearch,
    environmentId,
    base,
    formatting,
    channels: channelsProp,
    channelLocked: lockedProp,
    onOpen,
    onExport,
    headerActions,
  } = props;
  const t = useT();
  const areaTabs = useHasAreaTabs();
  const channelFilter = useChannelFilter();
  const channels = channelsProp ?? channelFilter?.channels ?? [];
  const channelLocked = lockedProp ?? channelFilter?.restricted ?? false;
  const { can } = useAccess();
  const router = useRouter();
  const { api } = router.options.context;
  const [now] = useState(() => props.now ?? Date.now());
  // Until the user chooses, the definition's defaults: they can change with a tab.
  const [chosenColumns, setVisibleColumns] = useState<string[] | null>(null);
  const visibleColumns = chosenColumns ?? defaultColumnKeys(definition);
  const [density, setDensity] = useState<Density>('compact');
  const [searchKey, setSearchKey] = useState(0);

  const resource = (
    definition.resourceKey in SAVED_VIEW_RESOURCES ? definition.resourceKey : null
  ) as SavedViewResource | null;
  const viewsQuery = useQuery({
    ...savedViewsQuery(api, environmentId, resource ?? 'orders'),
    enabled: resource !== null,
    retry: false,
  });
  const views = viewsQuery.data?.items ?? [];
  const defaultViewId = viewsQuery.data?.default_view_id ?? null;
  const pinsQuery = useQuery({
    ...preferencesQuery(api, environmentId, ['nav.pinned']),
    enabled: resource !== null,
    retry: false,
  });
  const pins = (pinsQuery.data?.values['nav.pinned'] ?? []) as { type: string; ref: string }[];
  const queryClient = useQueryClient();
  // A view (or the default) supplies the state while the URL has none; "all" opts out (F25.5).
  const wantedViewId = urlSearch.view ?? (isPristine(urlSearch) ? defaultViewId : null);
  const derivedView =
    wantedViewId && wantedViewId !== 'all' && isPristine(urlSearch)
      ? views.find((view) => view.id === wantedViewId)
      : undefined;
  const search: ListSearch = derivedView
    ? { ...urlSearch, ...viewToSearch(derivedView) }
    : urlSearch;
  const activeViewId =
    derivedView?.id ?? (urlSearch.view && urlSearch.view !== 'all' ? urlSearch.view : 'all');
  /** From here on the URL carries the whole state, so a cleared filter stays cleared. */
  const onSearchChange = (patch: Partial<ListSearch>) => {
    if (!derivedView) {
      emitSearch(patch);
      return;
    }
    const materialized: Partial<ListSearch> = { ...viewToSearch(derivedView), ...patch };
    for (const key of ['filter', 'sort', 'q'] as const) materialized[key] ??= '';
    emitSearch(materialized);
  };

  // The header filter is the default channel of the list; removing the chip sets "" (this visit only),
  // and a restricted user always gets their channels (BR-F25-04, AC-F25-04).
  const defaultChannel = channelFilter?.param;
  const channelValue = channelLocked
    ? (defaultChannel ?? search.channel)
    : (search.channel ?? defaultChannel);
  const clearedChannel = channelFilter ? '' : undefined;
  const state = parseListState({ ...search, channel: channelValue }, definition);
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
          // For the plural form; `count` is already formatted.
          total,
          count: t(
            total > PLATEAU || query.data?.total_count_is_estimate
              ? listMessages.countAtLeast
              : listMessages.countExact,
            {
              count: formatNumber(Math.min(total, PLATEAU)),
            },
          ),
        });
  const channelLabel = state.channel
    ? state.channel
        .split(',')
        .map((slug) => channels.find((item) => item.slug === slug)?.code ?? slug)
        .join(', ')
    : null;
  const filtered = state.chips.length > 0 || state.q !== '' || !!state.channel;

  const exportRequest = (): ExportRequest => ({
    entity: definition.export?.entity ?? definition.resourceKey,
    filter: chipsToFilterText(state.chips),
    search: state.q === '' ? undefined : state.q,
    channel: state.channel,
    sort: encodeSort(effectiveSort),
    columns: visibleColumns,
  });

  const tabField = definition.statusTabs
    ? definition.filterFields.find((field) => field.key === definition.statusTabs?.field)
    : undefined;
  const extraTabs = definition.statusTabs?.extra ?? [];
  // One chip set per tab: a status option is `field in [value]`; an extra tab brings its own.
  const tabs = [
    ...(tabField?.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
      labelText: option.labelText,
      chips: [{ field: tabField?.key ?? '', op: 'in', value: [option.value] }] as FilterChip[],
    })),
    ...extraTabs.map((tab) => ({ ...tab, labelText: undefined, chips: [...tab.chips] })),
  ];
  const tabFields = new Set(tabs.flatMap((tab) => tab.chips.map((chip) => chip.field)));
  const otherChips = state.chips.filter((chip) => !tabFields.has(chip.field));
  const sameChip = (a: FilterChip, b: FilterChip) =>
    a.field === b.field && a.op === b.op && JSON.stringify(a.value) === JSON.stringify(b.value);
  const tabChips = state.chips.filter((chip) => tabFields.has(chip.field));
  const activeTab =
    tabs.length > 0 && tabChips.length > 0
      ? tabs.find(
          (tab) =>
            tab.chips.length === tabChips.length &&
            tab.chips.every((chip) => tabChips.some((item) => sameChip(item, chip))),
        )?.value
      : undefined;
  // One cheap query per tab for its count: the current filters with the tab's chips instead.
  const tabCounts = useQueries({
    queries:
      tabs.length > 0
        ? [undefined, ...tabs].map((tab) =>
            listQuery(api, environmentId, definition, {
              ...state,
              after: undefined,
              size: 1,
              chips: tab === undefined ? otherChips : [...otherChips, ...tab.chips],
            }),
          )
        : [],
  });

  const statusTabs =
    tabs.length > 0 ? (
      <Tabs
        value={activeTab ?? 'all'}
        onValueChange={(value) => {
          const tab = tabs.find((item) => item.value === value);
          change({
            filter: encodeFilter(tab ? [...otherChips, ...tab.chips] : otherChips),
          });
        }}
      >
        <TabsList aria-label={t(listMessages.statusTabs)}>
          {[{ value: 'all', label: listMessages.allTab, labelText: undefined }, ...tabs].map(
            (option, index) => {
              const total = tabCounts[index]?.data?.total_count;
              return (
                <TabsTrigger key={option.value} value={option.value}>
                  {labelOf(t, option)}
                  {total === undefined ? null : (
                    <span className="num opacity-70">{formatNumber(total)}</span>
                  )}
                </TabsTrigger>
              );
            },
          )}
        </TabsList>
      </Tabs>
    ) : null;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PageHeader
        title={props.area?.title ?? t(definition.title)}
        count={count}
        actions={
          <>
            {headerActions}
            {definition.export && onExport && can(definition.export.permission) ? (
              <Button
                onClick={() => {
                  onExport(exportRequest());
                }}
              >
                <Download aria-hidden="true" className="size-3.5" />
                {t(listMessages.export)}
              </Button>
            ) : null}
            {(definition.secondaryActions ?? [])
              .filter((action) => can(action.permission))
              .map((action) => (
                <Button key={action.href(base)} asChild>
                  <a
                    href={action.href(base)}
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                      event.preventDefault();
                      onOpen(action.href(base));
                    }}
                  >
                    {t(action.label)}
                  </a>
                </Button>
              ))}
            {definition.primaryAction && can(definition.primaryAction.permission) ? (
              <Button asChild variant="primary">
                <a
                  href={definition.primaryAction.href(base)}
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                    event.preventDefault();
                    onOpen(definition.primaryAction?.href(base) ?? base);
                  }}
                >
                  {t(definition.primaryAction.label)}
                </a>
              </Button>
            ) : null}
          </>
        }
      >
        {areaTabs ? null : statusTabs}
      </PageHeader>
      <ListToolbar
        statusTabs={areaTabs ? statusTabs : null}
        views={
          resource !== null && (views.length > 0 || can('dashboard:read')) ? (
            <ViewMenu
              api={api}
              environmentId={environmentId}
              resourceKey={resource}
              views={views}
              defaultViewId={defaultViewId}
              activeId={activeViewId}
              state={state}
              columns={visibleColumns}
              density={density}
              pinnedIds={pins.filter((pin) => pin.type === 'saved_view').map((pin) => pin.ref)}
              onTogglePin={(view) => {
                const pinned = pins.some((pin) => pin.type === 'saved_view' && pin.ref === view.id);
                const next = pinned
                  ? pins.filter((pin) => !(pin.type === 'saved_view' && pin.ref === view.id))
                  : [...pins, { type: 'saved_view', ref: view.id, label: view.name }];
                // A failed save puts the server's list back through the refetch.
                void savePreference(api, environmentId, queryClient, 'nav.pinned', next)
                  .catch(() => undefined)
                  .then(() => pinsQuery.refetch());
              }}
              onSelect={(view) => {
                if (view === null) {
                  change({
                    view: 'all',
                    filter: undefined,
                    sort: undefined,
                    q: undefined,
                    channel: clearedChannel,
                  });
                  return;
                }
                const viewState = viewToSearch(view);
                change({ ...viewState });
                const keys = view.definition.columns.map((column) => column.key);
                if (keys.length > 0) setVisibleColumns(keys);
                if (view.definition.density) setDensity(view.definition.density);
              }}
            />
          ) : null
        }
        definition={definition}
        state={state}
        channelLabel={channelLabel}
        channelLocked={channelLocked}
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
          change({ channel: clearedChannel });
        }}
        onClearAll={() => {
          setSearchKey((key) => key + 1);
          change({
            q: undefined,
            filter: undefined,
            ...(channelLocked ? {} : { channel: clearedChannel }),
          });
        }}
        onColumns={setVisibleColumns}
        onDensity={setDensity}
      />
      {query.isFetching && query.data ? (
        <div
          role="status"
          aria-label={t(listMessages.refetching)}
          className="bg-accent h-0.5 w-full shrink-0 animate-pulse"
        />
      ) : null}
      {query.isError && query.data ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      <div className="bg-bg flex min-h-0 flex-1 flex-col">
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
          channelId={channels.find((item) => item.slug === state.channel?.split(',')[0])?.id}
          sizes={sizes}
          formatNumber={formatNumber}
          change={change}
          onClearFilters={() => {
            setSearchKey((key) => key + 1);
            change({
              q: undefined,
              filter: undefined,
              ...(channelLocked ? {} : { channel: clearedChannel }),
            });
          }}
          totalText={
            total === undefined
              ? null
              : t(
                  total > PLATEAU || query.data?.total_count_is_estimate
                    ? listMessages.countAtLeast
                    : listMessages.countExact,
                  { count: formatNumber(Math.min(total, PLATEAU)) },
                )
          }
        />
      </div>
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
  channelId: string | undefined;
  sizes: readonly number[];
  formatNumber: (value: number) => string;
  change: (patch: Partial<ListSearch>) => void;
  onClearFilters: () => void;
  totalText: string | null;
};

function SkeletonRows() {
  const t = useT();
  return (
    <div
      role="status"
      aria-label={t(listMessages.refetching)}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {Array.from({ length: 10 }, (_, index) => (
        // Placeholder rows have no identity and never reorder.
        <div
          key={index}
          className="border-border flex h-11 shrink-0 items-center gap-4 border-b px-4"
        >
          <div className="bg-subtle size-4 animate-pulse rounded-sm" />
          <div className="bg-subtle h-3 w-24 animate-pulse rounded" />
          <div className="bg-subtle h-3 w-40 animate-pulse rounded" />
          <div className="bg-subtle h-3 w-20 animate-pulse rounded" />
        </div>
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
  channelId,
  sizes,
  formatNumber,
  change,
  onClearFilters,
  totalText,
  onSearchChange,
  environmentId,
  environmentType,
  base,
  formatting,
  onOpen,
  emptyActions,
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
      <div className="min-h-0 flex-1 overflow-auto p-4">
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
            className="border-border-strong hover:bg-subtle h-8 rounded-md border px-3 text-sm font-medium"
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
          <>
            {cta && can(cta.permission) ? (
              <a
                href={cta.href(base)}
                className="bg-inverse-bg text-inverse-fg glow-primary-hover inline-flex h-8 items-center rounded-md px-3 text-sm font-medium"
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                  event.preventDefault();
                  onOpen(cta.href(base));
                }}
              >
                {t(cta.label)}
              </a>
            ) : null}
            {emptyActions}
          </>
        }
      />
    );
  }

  const changeSelection = (next: ReadonlySet<string>) => {
    setAllMatching(false);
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
  const mapped = definition.filterMapping?.(state.chips, {
    channel: state.channel?.split(',')[0],
  });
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
        onSelectionChange={changeSelection}
        density={density}
        base={base}
        formatting={formatting}
        now={now}
        api={api}
        channel={state.channel?.split(',')[0]}
        channelId={channelId}
        onOpen={onOpen}
      />
      <Pagination
        summary={
          totalText === null
            ? t(listMessages.footerShowingPage, {
                shown: formatNumber(rows.length),
                resource: t(definition.resourceName),
              })
            : t(listMessages.footerShowing, {
                shown: formatNumber(rows.length),
                total: totalText,
                resource: t(definition.resourceName),
              })
        }
        selected={
          selected.size === 0 || allMatching
            ? null
            : t(listMessages.selected, { count: formatNumber(selected.size) })
        }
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
        filterText={chipsToFilterText(mapped?.filter ?? state.chips)}
        extra={mapped?.extra}
        rows={rows.filter((row) => selected.has(row.id))}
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
