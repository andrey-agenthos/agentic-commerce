import { operationQueryOptions } from '@commerce/api-client';
import { giftCardLiabilityReport, type GiftCardLiabilityRow } from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { DatePicker, PageHeader, Select } from '../../../shared/ui';
import { Labeled } from '../components/section';
import { giftCardMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const ALL = '';
const AMOUNTS = [
  ['issued_amount', 'issued'],
  ['redeemed_amount', 'redeemed'],
  ['expired_amount', 'expired'],
  ['outstanding_amount', 'outstanding'],
  ['estimated_breakage', 'breakage'],
] as const;

/** §12.11 liability report: as-of date and currency, rows by source and issue month with totals. */
export function GiftCardLiabilityPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const currencies = [...new Set(dashboard.channels.map((channel) => channel.currency))].sort();
  const [asOf, setAsOf] = useState('');
  const [currency, setCurrency] = useState(ALL);
  const report = useQuery(
    operationQueryOptions({ ...api, environmentId }, giftCardLiabilityReport, {
      ...(asOf === '' ? {} : { as_of: `${asOf}T23:59:59.999Z` }),
      ...(currency === ALL ? {} : { currency }),
    }),
  );
  const rows = report.data?.rows ?? [];
  const byCurrency = new Map<string, GiftCardLiabilityRow[]>();
  for (const row of rows)
    byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);

  return (
    <>
      <PageHeader title={t(m.liability.title)} />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap gap-4">
          <Labeled id="liability-as-of" label={t(m.liability.asOf)} hint={t(m.liability.asOfHint)}>
            <DatePicker id="liability-as-of" value={asOf} onChange={setAsOf} />
          </Labeled>
          <Labeled id="liability-currency" label={t(m.liability.currency)}>
            <Select
              id="liability-currency"
              value={currency}
              onValueChange={setCurrency}
              options={[
                { value: ALL, label: t(m.liability.all) },
                ...currencies.map((value) => ({ value, label: value })),
              ]}
            />
          </Labeled>
        </div>
        <p className="text-muted-fg text-xs">{t(m.liability.breakageHint)}</p>
        {report.isSuccess && rows.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.liability.empty)}</p>
        ) : null}
        {[...byCurrency.entries()].map(([code, group]) => (
          <table key={code} className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left text-xs">
                <th className="py-1 font-medium">{t(m.columns.source)}</th>
                <th className="py-1 font-medium">{t(m.liability.month)}</th>
                <th className="py-1 text-right font-medium">{t(m.liability.cards)}</th>
                {AMOUNTS.map(([, label]) => (
                  <th key={label} className="py-1 text-right font-medium">
                    {t(m.liability[label])}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.map((row) => (
                <tr
                  key={`${row.source}:${String(row.is_promotional)}:${row.issue_month}`}
                  className="border-border border-t"
                >
                  <td className="py-1.5">
                    {t(m.sources[row.source])}
                    {row.is_promotional ? ` · ${t(m.promotional)}` : ''}
                  </td>
                  <td className="num py-1.5">{row.issue_month}</td>
                  <td className="num py-1.5 text-right">{format.number(row.cards_count)}</td>
                  {AMOUNTS.map(([key]) => (
                    <td key={key} className="num py-1.5 text-right">
                      {format.money(row[key], code)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-border border-t font-semibold">
                <td className="py-1.5" colSpan={2}>
                  {t(m.liability.total, { currency: code })}
                </td>
                <td className="num py-1.5 text-right">
                  {format.number(group.reduce((total, row) => total + row.cards_count, 0))}
                </td>
                {AMOUNTS.map(([key]) => (
                  <td key={key} className="num py-1.5 text-right">
                    {format.money(
                      group.reduce((total, row) => total + Number(row[key]), 0),
                      code,
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        ))}
      </div>
    </>
  );
}
