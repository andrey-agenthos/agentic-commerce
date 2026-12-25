import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { ColumnChart, ErrorPanel, Sheet } from '../../../shared/ui';
import { searchQueryDetailQuery, type AnalyticsRange } from '../api/queries';
import { useSearchApi, useStoreParams } from '../hooks/use-search-api';
import { searchAnalyticsMessages as m } from '../lib/analytics-messages';
import { useFilterName } from '../hooks/use-filter-name';

/** F22 §12.7: one query of Search insights: searches per day, filters, rules, corrections. */
export function QueryDetail({
  query,
  range,
  onClose,
}: {
  query: string;
  range: AnalyticsRange;
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const params = useStoreParams();
  const filterName = useFilterName();
  const detail = useQuery(searchQueryDetailQuery(api, range, query));
  const data = detail.data;
  return (
    <Sheet
      open
      size="lg"
      title={t(m.detail.title, { query })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {detail.isError ? <ErrorPanel error={detail.error} /> : null}
      {data === undefined ? null : (
        <div className="flex flex-col gap-6">
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <Fact label={t(m.kpi.searches)}>{format.number(data.totals.searches)}</Fact>
            <Fact label={t(m.kpi.sessions)}>{format.number(data.totals.unique_sessions)}</Fact>
            <Fact label={t(m.kpi.zeroRate)}>
              {data.totals.zero_result_rate === null
                ? t(m.notTracked)
                : format.percent(data.totals.zero_result_rate)}
            </Fact>
          </dl>
          <Block title={t(m.detail.perDay)}>
            <ColumnChart
              label={t(m.detail.perDay)}
              series={[
                { key: 'found', label: t(m.detail.found) },
                { key: 'zero', label: t(m.detail.zero) },
              ]}
              buckets={data.days.map((day) => ({
                key: day.date,
                label: format.date(`${day.date}T12:00:00Z`),
                values: {
                  found: day.searches - day.zero_result_searches,
                  zero: day.zero_result_searches,
                },
              }))}
              formatValue={(value) => format.number(value)}
            />
          </Block>
          {data.corrected_to.length === 0 ? null : (
            <Block title={t(m.detail.corrected)}>
              <CountList
                rows={data.corrected_to.map((row) => ({
                  key: row.query,
                  label: row.query,
                  count: row.searches,
                }))}
              />
            </Block>
          )}
          <Block title={t(m.detail.filters)}>
            {data.filters.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.detail.noFilters)}</p>
            ) : (
              <CountList
                rows={data.filters.map((row) => ({
                  key: row.key,
                  label: filterName(row.key),
                  count: row.searches,
                }))}
              />
            )}
          </Block>
          <Block title={t(m.detail.rules)}>
            {data.rules.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.detail.noRules)}</p>
            ) : (
              <CountList
                rows={data.rules.map((row) => ({
                  key: row.id,
                  label:
                    row.name === null ? (
                      t(m.detail.deletedRule)
                    ) : (
                      <Link
                        className="underline"
                        to="/$orgSlug/$storeSlug/$envSlug/settings/search/rules/$ruleId"
                        params={{ ...params, ruleId: row.id }}
                      >
                        {row.name}
                      </Link>
                    ),
                  count: row.searches,
                }))}
              />
            )}
          </Block>
        </div>
      )}
    </Sheet>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-fg text-xs">{label}</dt>
      <dd className="num text-lg font-semibold">{children}</dd>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function CountList({
  rows,
}: {
  rows: readonly { key: string; label: ReactNode; count: number }[];
}) {
  const format = useFormat();
  return (
    <ul className="flex flex-col text-sm">
      {rows.map((row) => (
        <li key={row.key} className="border-border flex justify-between gap-3 border-b py-1.5">
          <span>{row.label}</span>
          <span className="num">{format.number(row.count)}</span>
        </li>
      ))}
    </ul>
  );
}
