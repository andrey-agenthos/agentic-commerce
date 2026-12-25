import type { SearchQueryStat } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { ErrorPanel, PageHeader, Select, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { can } from '../../dashboard';
import { searchAnalyticsQuery } from '../api/queries';
import { useSearchApi, useSearchContext, useStoreParams } from '../hooks/use-search-api';
import { searchAnalyticsMessages as m } from '../lib/analytics-messages';
import {
  ANALYTICS_PERIODS,
  ANALYTICS_TABS,
  type SearchAnalyticsSearch,
} from '../lib/analytics-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/analytics/search');

const TAB_LABEL = { top: m.tabs.top, zero: m.tabs.zero, low_ctr: m.tabs.lowCtr } as const;
const EMPTY = { top: m.empty.top, zero: m.empty.zero, low_ctr: m.empty.lowCtr } as const;

/**
 * `/analytics/search` (F22 §12.7, F22.10 part 2a): searches of a period with the previous period,
 * then top, zero-result and low-CTR queries with links to fix them in Search settings. CTR,
 * conversion and revenue wait for click attribution (§8.20).
 */
export function SearchAnalyticsPage() {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const { dashboard } = useSearchContext();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const days = search.days ?? 30;
  const channel = search.channel ?? null;
  const summary = useQuery(searchAnalyticsQuery(api, days, channel));
  const setSearch = (patch: Partial<SearchAnalyticsSearch>) => {
    void navigate({ search: (current) => ({ ...current, ...patch }), replace: true });
  };
  const data = summary.data;
  const rows =
    data === undefined
      ? []
      : search.tab === 'zero'
        ? data.zero_result_queries
        : search.tab === 'low_ctr'
          ? data.low_ctr_queries
          : data.top_queries;
  const canFix = can(dashboard.permissions, 'search_settings:write');

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <div className="flex gap-2">
            <Select
              aria-label={t(m.channel)}
              className="w-48"
              value={channel ?? ''}
              onValueChange={(value) => {
                setSearch({ channel: value === '' ? undefined : value });
              }}
              options={[
                { value: '', label: t(m.allChannels) },
                ...dashboard.channels.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
            <Select
              aria-label={t(m.period)}
              className="w-40"
              value={String(days)}
              onValueChange={(value) => {
                setSearch({ days: Number(value) });
              }}
              options={ANALYTICS_PERIODS.map((value) => ({
                value: String(value),
                label: t(m.days, { days: value }),
              }))}
            />
          </div>
        }
      />
      {summary.isError ? <ErrorPanel error={summary.error} /> : null}
      {data === undefined ? null : (
        <div className="flex flex-col gap-6">
          <p className="text-muted-fg text-sm">
            {t(m.range, { from: format.date(data.from), to: format.date(data.to) })}
          </p>
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label={t(m.title)}>
            <Kpi
              label={m.kpi.searches}
              value={format.number(data.totals.searches)}
              previous={format.number(data.previous.searches)}
            />
            <Kpi
              label={m.kpi.sessions}
              value={format.number(data.totals.unique_sessions)}
              previous={format.number(data.previous.unique_sessions)}
            />
            <Kpi
              label={m.kpi.zeroRate}
              value={rate(data.totals.zero_result_rate)}
              previous={rate(data.previous.zero_result_rate)}
            />
            <Kpi
              label={m.kpi.avgResults}
              value={decimal(data.totals.avg_results)}
              previous={decimal(data.previous.avg_results)}
            />
            <Kpi
              label={m.kpi.ctr}
              value={rate(data.totals.ctr)}
              previous={data.totals.ctr === null ? null : rate(data.previous.ctr)}
              note={data.totals.ctr === null ? t(m.kpi.ctrPending) : undefined}
            />
          </ul>
          <Tabs
            value={search.tab}
            onValueChange={(value) => {
              setSearch({ tab: value as SearchAnalyticsSearch['tab'] });
            }}
          >
            <TabsList>
              {ANALYTICS_TABS.map((tab) => (
                <TabsTrigger key={tab} value={tab}>
                  {t(TAB_LABEL[tab])}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {rows.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(EMPTY[search.tab])}</p>
          ) : (
            <QueryTable rows={rows} canFix={canFix} label={t(TAB_LABEL[search.tab])} />
          )}
        </div>
      )}
    </>
  );

  function rate(value: number | null): string {
    return value === null ? t(m.notTracked) : format.percent(value);
  }
  function decimal(value: number | null): string {
    return value === null ? t(m.notTracked) : format.number(Math.round(value * 10) / 10);
  }
}

function Kpi({
  label,
  value,
  previous,
  note,
}: {
  label: MessageDescriptor;
  value: string;
  previous: string | null;
  note?: string | undefined;
}) {
  const t = useT();
  return (
    <li className="border-border flex flex-col gap-1 rounded-md border p-4">
      <span className="text-muted-fg text-xs">{t(label)}</span>
      <span className="num text-2xl font-semibold">{value}</span>
      {previous === null ? null : (
        <span className="text-muted-fg text-xs">{t(m.kpi.previous, { value: previous })}</span>
      )}
      {note === undefined ? null : <span className="text-muted-fg text-xs">{note}</span>}
    </li>
  );
}

function QueryTable({
  rows,
  canFix,
  label,
}: {
  rows: readonly SearchQueryStat[];
  canFix: boolean;
  label: string;
}) {
  const t = useT();
  const format = useFormat();
  const params = useStoreParams();
  return (
    <table className="w-full text-sm" aria-label={label}>
      <thead>
        <tr className="text-muted-fg border-border border-b text-left text-xs">
          <th className="py-2 font-medium">{t(m.column.query)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.searches)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.sessions)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.zeroRate)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.avgResults)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.ctr)}</th>
          <th className="py-2 text-right font-medium">{t(m.column.lastSeen)}</th>
          {canFix ? <th className="py-2 text-right font-medium">{t(m.column.actions)}</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.query} className="border-border border-b">
            <td className="py-2 font-medium">{row.query}</td>
            <td className="num py-2 text-right">{format.number(row.searches)}</td>
            <td className="num py-2 text-right">{format.number(row.unique_sessions)}</td>
            <td className="num py-2 text-right">{format.percent(row.zero_result_rate)}</td>
            <td className="num py-2 text-right">
              {format.number(Math.round(row.avg_results * 10) / 10)}
            </td>
            <td className="num py-2 text-right">
              {row.ctr === null ? t(m.notTracked) : format.percent(row.ctr)}
            </td>
            <td className="py-2 text-right">{format.date(row.last_seen)}</td>
            {canFix ? (
              <td className="py-2 text-right">
                <span className="flex justify-end gap-3">
                  {row.suggested_actions.map((action) => (
                    <Link
                      key={action}
                      className="underline"
                      to={
                        action === 'create_rule'
                          ? '/$orgSlug/$storeSlug/$envSlug/settings/search/rules/new'
                          : '/$orgSlug/$storeSlug/$envSlug/settings/search'
                      }
                      params={params}
                      search={fixSearch(action, row.query)}
                    >
                      {t(m.action[action])}
                    </Link>
                  ))}
                </span>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Where a suggested action opens: the synonyms or redirects list filtered by the query. */
function fixSearch(action: SearchQueryStat['suggested_actions'][number], query: string) {
  if (action === 'create_rule') return {};
  return {
    tab: action === 'add_synonym' ? ('synonyms' as const) : ('redirects' as const),
    q: query,
  };
}
