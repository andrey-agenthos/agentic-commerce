import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { PageHeader, Select, StatusBadge, type StatusTone } from '../../../shared/ui';
import { DELIVERABILITY_RANGES, deliverabilityQuery, emailOverviewQuery } from '../api/queries';
import { deliverabilityMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/deliverability');

/** §12.16 complaint thresholds: green < 0.08 %, amber < 0.3 %, red from 0.3 % (Gmail/Yahoo). */
export function complaintTone(rate: number): 'ok' | 'warn' | 'bad' {
  if (rate < 0.0008) return 'ok';
  if (rate < 0.003) return 'warn';
  return 'bad';
}

const VERIFICATION_TONE: Record<string, StatusTone> = {
  verified: 'ok',
  pending: 'info',
  degraded: 'warn',
  failed: 'bad',
};

function Card(props: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="border-border bg-panel flex flex-col gap-1 rounded-lg border p-4">
      <span className="text-muted-fg text-xs">{props.label}</span>
      <span className="num text-xl font-semibold">{props.value}</span>
      {props.children}
    </div>
  );
}

function Panel(props: { title: string; children: ReactNode; className?: string }) {
  return (
    <section
      aria-label={props.title}
      className={`border-border bg-panel flex flex-col gap-2 rounded-lg border overflow-x-auto p-4 ${props.className ?? ''}`}
    >
      <h2 className="text-sm font-medium">{props.title}</h2>
      {props.children}
    </section>
  );
}

const th = 'px-2 py-1 font-medium';
const td = 'num px-2 py-1';

/**
 * F19 §12.16 Marketing › Deliverability: email KPI cards with the complaint thresholds, breakdown
 * by mailbox provider, top bounce codes, suppressions added, sender authentication, daily volume.
 */
export function DeliverabilityPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { api } = router.options.context;
  const [technical] = useTechnicalDetails(api, environmentId);
  const { data: overview } = useSuspenseQuery(emailOverviewQuery(api, environmentId, search.range));
  const { data: report } = useSuspenseQuery(deliverabilityQuery(api, environmentId, search.range));
  const percent = (fraction: number, digits = 1) =>
    format.number(fraction, { style: 'percent', maximumFractionDigits: digits });
  const totals = overview.totals;
  const machineShare =
    totals.opened_unique === 0
      ? 0
      : (totals.opened_unique - totals.opened_human_unique) / totals.opened_unique;
  const complaint = complaintTone(overview.rates.complaint);

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <Select
            aria-label={t(m.range.label)}
            className="w-40!"
            value={search.range}
            onValueChange={(value) => {
              const range = DELIVERABILITY_RANGES.find((item) => item === value) ?? '30d';
              void navigate({ search: { range }, replace: true });
            }}
            options={DELIVERABILITY_RANGES.map((range) => ({
              value: range,
              label: t(m.range[range]),
            }))}
          />
        }
      />
      <div className="flex flex-col gap-4 overflow-auto p-4 md:p-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Card label={t(m.kpi.sent)} value={format.number(totals.sent)} />
          <Card label={t(m.kpi.delivery)} value={percent(overview.rates.delivery)} />
          <Card label={t(m.kpi.bounce)} value={percent(overview.rates.bounce, 2)} />
          <Card label={t(m.kpi.complaint)} value={percent(overview.rates.complaint, 3)}>
            <StatusBadge tone={complaint} className="self-start">
              {t(m.complaintLevel[complaint])}
            </StatusBadge>
          </Card>
          <Card label={t(m.kpi.unsubscribe)} value={percent(overview.rates.unsubscribe, 2)} />
          <Card label={t(m.kpi.openHuman)} value={percent(overview.rates.open_human)} />
          <Card label={t(m.kpi.click)} value={percent(overview.rates.click)} />
          {technical ? <Card label={t(m.kpi.machineOpens)} value={percent(machineShare)} /> : null}
        </div>
        <p className="text-muted-fg text-xs">{t(m.complaintNote)}</p>

        <Panel title={t(m.providers.title)}>
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead className="text-muted-fg text-xs">
              <tr>
                <th scope="col" className={th}>
                  {t(m.providers.provider)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.sent)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.delivered)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.bounced)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.deferred)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.complained)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.bounceRate)}
                </th>
                <th scope="col" className={th}>
                  {t(m.providers.complaintRate)}
                </th>
              </tr>
            </thead>
            <tbody>
              {report.by_provider.map((row) => {
                const tone = complaintTone(row.complaint_rate);
                return (
                  <tr key={row.domain_group} className="border-border border-t">
                    <th scope="row" className="px-2 py-1 font-normal">
                      {t(m.providers.group[row.domain_group])}
                    </th>
                    <td className={td}>{format.number(row.sent)}</td>
                    <td className={td}>{format.number(row.delivered)}</td>
                    <td className={td}>{format.number(row.bounced)}</td>
                    <td className={td}>{format.number(row.deferred)}</td>
                    <td className={td}>{format.number(row.complained)}</td>
                    <td className={td}>{percent(row.bounce_rate, 2)}</td>
                    <td className={td}>
                      <StatusBadge tone={tone}>{percent(row.complaint_rate, 3)}</StatusBadge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>

        <div className="grid gap-4 md:grid-cols-2">
          {technical ? (
            <Panel title={t(m.bounceCodes.title)}>
              {report.top_bounce_codes.length === 0 ? (
                <p className="text-muted-fg text-sm">{t(m.empty)}</p>
              ) : (
                <table className="w-full min-w-[36rem] text-left text-sm">
                  <thead className="text-muted-fg text-xs">
                    <tr>
                      <th scope="col" className={th}>
                        {t(m.bounceCodes.code)}
                      </th>
                      <th scope="col" className={`${th} text-right`}>
                        {t(m.bounceCodes.count)}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.top_bounce_codes.map((row) => (
                      <tr key={row.code} className="border-border border-t">
                        <td className={td}>{row.code}</td>
                        <td className={`${td} text-right`}>{format.number(row.count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>
          ) : null}
          <Panel title={t(m.suppressions.title)}>
            {report.suppressions_added.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.empty)}</p>
            ) : (
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="text-muted-fg text-xs">
                  <tr>
                    <th scope="col" className={th}>
                      {t(m.suppressions.reason)}
                    </th>
                    <th scope="col" className={`${th} text-right`}>
                      {t(m.suppressions.count)}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.suppressions_added.map((row) => {
                    const label = m.suppressions.reasons[row.reason];
                    return (
                      <tr key={row.reason} className="border-border border-t">
                        <td className="px-2 py-1">{label ? t(label) : null}</td>
                        <td className={`${td} text-right`}>{format.number(row.count)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Panel>
        </div>

        <Panel title={t(m.senders.title)}>
          {report.senders.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.senders.none)}</p>
          ) : (
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-muted-fg text-xs">
                <tr>
                  <th scope="col" className={th}>
                    {t(m.senders.sender)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.senders.status)}
                  </th>
                  {technical ? (
                    <th scope="col" className={th}>
                      {t(m.senders.dmarc)}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {report.senders.map((sender) => {
                  const label = Object.entries(m.senders.verification).find(
                    ([key]) => key === sender.verification_status,
                  )?.[1];
                  return (
                    <tr key={sender.id} className="border-border border-t">
                      <td className={td}>{sender.from_email ?? sender.domain}</td>
                      <td className="px-2 py-1">
                        <StatusBadge
                          tone={VERIFICATION_TONE[sender.verification_status] ?? 'neutral'}
                        >
                          {label ? t(label) : sender.verification_status}
                        </StatusBadge>
                      </td>
                      {technical ? <td className={td}>{sender.dmarc_policy ?? ''}</td> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <Link
            className="self-start text-sm underline"
            to="/$orgSlug/$storeSlug/$envSlug/settings/messaging"
            params={params}
            search={{ tab: 'senders' }}
          >
            {t(m.senders.manage)}
          </Link>
        </Panel>

        <Panel title={t(m.daily.title)}>
          {overview.series.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.empty)}</p>
          ) : (
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-muted-fg text-xs">
                <tr>
                  <th scope="col" className={th}>
                    {t(m.daily.day)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.sent)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.delivered)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.bounced)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.opened)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.clicked)}
                  </th>
                  <th scope="col" className={th}>
                    {t(m.daily.complained)}
                  </th>
                </tr>
              </thead>
              <tbody>
                {overview.series.map((day) => (
                  <tr key={day.day} className="border-border border-t">
                    <td className={td}>{format.date(day.day)}</td>
                    <td className={td}>{format.number(day.sent)}</td>
                    <td className={td}>{format.number(day.delivered)}</td>
                    <td className={td}>{format.number(day.bounced)}</td>
                    <td className={td}>{format.number(day.opened_human_unique)}</td>
                    <td className={td}>{format.number(day.clicked_unique)}</td>
                    <td className={td}>{format.number(day.complained)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}
