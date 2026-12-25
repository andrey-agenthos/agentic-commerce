import {
  searchRedirectList,
  searchSynonymList,
  type SearchQueryStat,
  type SearchRedirect,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DatePicker,
  ErrorPanel,
  PageHeader,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { can } from '../../dashboard';
import { searchSummaryQuery, type AnalyticsRange } from '../api/queries';
import { BrowseInsights } from '../components/browse-insights';
import { QueryDetail } from '../components/query-detail';
import { useSearchApi, useSearchContext, useStoreParams } from '../hooks/use-search-api';
import { searchAnalyticsMessages as m } from '../lib/analytics-messages';
import {
  ANALYTICS_PERIODS,
  ANALYTICS_TABS,
  type SearchAnalyticsSearch,
} from '../lib/analytics-search';
import { RedirectSheet } from './redirects-tab';
import { SynonymDialog } from './synonyms-tab';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/analytics/search');

const TAB_LABEL = {
  top: m.tabs.top,
  zero: m.tabs.zero,
  low_ctr: m.tabs.lowCtr,
  browse: m.tabs.browse,
} as const;
const CUSTOM = 'custom';
const EMPTY = { top: m.empty.top, zero: m.empty.zero, low_ctr: m.empty.lowCtr } as const;

/**
 * `/analytics/search` (F22 §12.7, F22.10): searches of a period with the previous period, then
 * top, zero-result and low-CTR queries, each with its details and the synonym or redirect that
 * fixes it in place, and the browsed listings. CTR, conversion and revenue wait for click
 * attribution (§8.20).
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
  const range: AnalyticsRange = {
    ...(search.from !== undefined && search.to !== undefined
      ? { from: search.from, to: search.to }
      : { days }),
    ...(channel === null ? {} : { channel }),
    ...(search.locale === undefined ? {} : { locale: search.locale }),
  };
  const summary = useQuery(searchSummaryQuery(api, range));
  const custom = search.from !== undefined && search.to !== undefined;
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
      <PageHeader title={t(m.title)} />
      <div className="flex flex-col gap-6 p-4 lg:p-6">
        <div className="flex flex-wrap gap-2">
          <div className="w-48">
            <Select
              aria-label={t(m.channel)}
              value={channel ?? ''}
              onValueChange={(value) => {
                setSearch({ channel: value === '' ? undefined : value });
              }}
              options={[
                { value: '', label: t(m.allChannels) },
                ...dashboard.channels.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </div>
          <div className="w-40">
            <Select
              aria-label={t(m.locale)}
              value={search.locale ?? ''}
              onValueChange={(value) => {
                setSearch({ locale: value === '' ? undefined : value });
              }}
              options={[
                { value: '', label: t(m.allLocales) },
                ...dashboard.content_locales.map((code) => ({ value: code, label: code })),
              ]}
            />
          </div>
          <div className="w-40">
            <Select
              aria-label={t(m.period)}
              value={custom ? CUSTOM : String(days)}
              onValueChange={(value) => {
                setSearch(
                  value === CUSTOM
                    ? { from: data?.from, to: data?.to }
                    : { days: Number(value), from: undefined, to: undefined },
                );
              }}
              options={[
                ...ANALYTICS_PERIODS.map((value) => ({
                  value: String(value),
                  label: t(m.days, { days: value }),
                })),
                { value: CUSTOM, label: t(m.customPeriod) },
              ]}
            />
          </div>
          {custom ? (
            <>
              <div className="w-36">
                <DatePicker
                  aria-label={t(m.from)}
                  value={search.from ?? ''}
                  onChange={(from) => {
                    if (from !== '') setSearch({ from });
                  }}
                />
              </div>
              <div className="w-36">
                <DatePicker
                  aria-label={t(m.to)}
                  value={search.to ?? ''}
                  onChange={(to) => {
                    if (to !== '') setSearch({ to });
                  }}
                />
              </div>
            </>
          ) : null}
        </div>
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
            {search.tab === 'browse' ? (
              <BrowseInsights range={range} />
            ) : rows.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(EMPTY[search.tab])}</p>
            ) : (
              <QueryTable
                key={search.tab}
                rows={rows}
                canFix={canFix}
                selectable={search.tab === 'zero' ? canFix : false}
                label={t(TAB_LABEL[search.tab])}
                onOpen={(query) => {
                  setSearch({ query });
                }}
              />
            )}
          </div>
        )}
      </div>
      {search.query === undefined ? null : (
        <QueryDetail
          key={search.query}
          query={search.query}
          range={range}
          onClose={() => {
            setSearch({ query: undefined });
          }}
        />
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

type Fix = {
  kind: 'synonym' | 'redirect';
  queries: readonly string[];
  /** The redirect that already has the query, opened from the conflict message. */
  redirect?: SearchRedirect;
};

function QueryTable({
  rows,
  canFix,
  selectable,
  label,
  onOpen,
}: {
  rows: readonly SearchQueryStat[];
  canFix: boolean;
  /** Rows can be selected for one set of synonyms. */
  selectable: boolean;
  label: string;
  onOpen: (query: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const params = useStoreParams();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [fix, setFix] = useState<Fix | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const close = (kind: Fix['kind'], done: boolean) => {
    setFix(null);
    if (!done) return;
    setSelected([]);
    setSaved(t(kind === 'synonym' ? m.synonymSaved : m.redirectSaved));
    const list = kind === 'synonym' ? searchSynonymList : searchRedirectList;
    void queryClient.invalidateQueries({ queryKey: [list.name] });
  };
  const start = (next: Fix) => {
    setSaved(null);
    setFix(next);
  };
  return (
    <div className="flex flex-col gap-3">
      {selected.length === 0 ? null : (
        <Button
          className="self-start"
          onClick={() => {
            start({ kind: 'synonym', queries: selected });
          }}
        >
          {t(m.createSynonyms, { count: selected.length })}
        </Button>
      )}
      {saved === null ? null : (
        <p role="status" className="text-sm">
          {saved}
        </p>
      )}
      <table className="w-full text-sm" aria-label={label}>
        <thead>
          <tr className="text-muted-fg border-border border-b text-left text-xs">
            {selectable ? <th className="w-8 py-2" /> : null}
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
              {selectable ? (
                <td className="py-2">
                  <Checkbox
                    aria-label={t(m.select, { query: row.query })}
                    checked={selected.includes(row.query)}
                    onCheckedChange={(checked) => {
                      setSelected(
                        checked
                          ? [...selected, row.query]
                          : selected.filter((entry) => entry !== row.query),
                      );
                    }}
                  />
                </td>
              ) : null}
              <td className="py-2 font-medium">
                <button
                  type="button"
                  className="text-left underline"
                  aria-label={t(m.open, { query: row.query })}
                  onClick={() => {
                    onOpen(row.query);
                  }}
                >
                  {row.query}
                </button>
              </td>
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
                    {row.suggested_actions.map((action) =>
                      action === 'create_rule' ? (
                        <Link
                          key={action}
                          className="underline"
                          to="/$orgSlug/$storeSlug/$envSlug/settings/search/rules/new"
                          params={params}
                        >
                          {t(m.action[action])}
                        </Link>
                      ) : (
                        <button
                          key={action}
                          type="button"
                          className="underline"
                          onClick={() => {
                            start({
                              kind: action === 'add_synonym' ? 'synonym' : 'redirect',
                              queries: [row.query],
                            });
                          }}
                        >
                          {t(m.action[action])}
                        </button>
                      ),
                    )}
                  </span>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {fix?.kind === 'synonym' ? (
        <SynonymDialog
          synonym={null}
          queries={fix.queries}
          onClose={(done) => {
            close('synonym', done);
          }}
        />
      ) : null}
      {fix?.kind === 'redirect' ? (
        <RedirectSheet
          key={fix.redirect?.id ?? 'new'}
          redirect={fix.redirect ?? null}
          queries={fix.queries}
          onOpen={(redirect) => {
            setFix({ ...fix, redirect });
          }}
          onClose={(done) => {
            close('redirect', done);
          }}
        />
      ) : null}
    </div>
  );
}
