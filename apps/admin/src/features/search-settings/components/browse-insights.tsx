import type { SearchAnalyticsBrowse } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { ErrorPanel } from '../../../shared/ui';
import { searchBrowseQuery, type AnalyticsRange } from '../api/queries';
import { useFilterName } from '../hooks/use-filter-name';
import { useSearchApi } from '../hooks/use-search-api';
import { searchAnalyticsMessages as m } from '../lib/analytics-messages';

type Context = Pick<SearchAnalyticsBrowse['contexts'][number], 'type' | 'id' | 'name'>;

/** F22 §12.7 Browse: the listings opened, their filters, and the combinations that found nothing. */
export function BrowseInsights({ range }: { range: AnalyticsRange }) {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const filterName = useFilterName();
  const browse = useQuery(searchBrowseQuery(api, range));
  const data = browse.data;
  const nameOf = (row: Context) =>
    row.type === 'all' ? t(m.browse.all) : (row.name ?? t(m.browse.unknown));
  const keyOf = (row: Context) => `${row.type}:${row.id ?? ''}`;
  if (browse.isError) return <ErrorPanel error={browse.error} />;
  if (data === undefined) return null;
  return (
    <div className="flex flex-col gap-6">
      {data.sample_rate >= 1 ? null : (
        <p className="text-muted-fg text-sm">
          {data.sample_rate === 0
            ? t(m.browse.off)
            : t(m.browse.sampled, { rate: format.percent(data.sample_rate) })}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t(m.browse.contexts)}</h2>
        {data.contexts.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.browse.empty)}</p>
        ) : (
          <table className="w-full text-sm" aria-label={t(m.browse.contexts)}>
            <thead>
              <tr className="text-muted-fg border-border border-b text-left text-xs">
                <th className="py-2 font-medium">{t(m.browse.listing)}</th>
                <th className="py-2 text-right font-medium">{t(m.browse.views)}</th>
                <th className="py-2 text-right font-medium">{t(m.browse.filtered)}</th>
                <th className="py-2 text-right font-medium">{t(m.browse.zero)}</th>
                <th className="py-2 pl-6 font-medium">{t(m.browse.topFilters)}</th>
              </tr>
            </thead>
            <tbody>
              {data.contexts.map((row) => (
                <tr key={keyOf(row)} className="border-border border-b">
                  <td className="py-2 font-medium">{nameOf(row)}</td>
                  <td className="num py-2 text-right">{format.number(row.views)}</td>
                  <td className="num py-2 text-right">{format.number(row.filtered_views)}</td>
                  <td className="num py-2 text-right">{format.number(row.zero_result_views)}</td>
                  <td className="py-2 pl-6">
                    {row.top_filters
                      .map((entry) =>
                        t(m.browse.use, { filter: filterName(entry.key), count: entry.searches }),
                      )
                      .join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t(m.browse.zeroFilters)}</h2>
        {data.zero_result_filters.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.browse.zeroEmpty)}</p>
        ) : (
          <table className="w-full text-sm" aria-label={t(m.browse.zeroFilters)}>
            <thead>
              <tr className="text-muted-fg border-border border-b text-left text-xs">
                <th className="py-2 font-medium">{t(m.browse.listing)}</th>
                <th className="py-2 font-medium">{t(m.browse.filters)}</th>
                <th className="py-2 text-right font-medium">{t(m.browse.views)}</th>
                <th className="py-2 text-right font-medium">{t(m.browse.lastSeen)}</th>
              </tr>
            </thead>
            <tbody>
              {data.zero_result_filters.map((row) => (
                <tr
                  key={`${keyOf(row)}:${JSON.stringify(row.filters)}`}
                  className="border-border border-b"
                >
                  <td className="py-2 font-medium">{nameOf(row)}</td>
                  <td className="py-2">
                    {row.filters
                      .map((entry) =>
                        entry.values.length === 1 && entry.values[0] === 'true'
                          ? filterName(entry.key)
                          : t(m.browse.filter, {
                              filter: filterName(entry.key),
                              values: entry.values.join(', '),
                            }),
                      )
                      .join(' · ')}
                  </td>
                  <td className="num py-2 text-right">{format.number(row.views)}</td>
                  <td className="py-2 text-right">{format.date(row.last_seen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
