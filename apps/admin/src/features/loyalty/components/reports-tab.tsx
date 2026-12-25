import type {
  LoyaltyBreakdownReport,
  LoyaltyLiabilityReport,
  LoyaltyRuleReport,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { csvText, downloadCsv, toCsv } from '../../../shared/csv';
import { Button, DatePicker, ErrorPanel, Select } from '../../../shared/ui';
import {
  loyaltyBreakdownQuery,
  loyaltyLiabilityQuery,
  loyaltyRuleReportQuery,
  loyaltyTierDistributionQuery,
  type LoyaltyGranularity,
  type LoyaltyLiabilityGroup,
} from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { StatTile } from './overview-tab';
import { BreakageChart, PointsFlowChart } from './points-charts';

const m = loyaltyMessages;
const GROUPS = ['none', 'channel', 'tier'] as const;
const GRANULARITIES = ['day', 'week', 'month'] as const;

const FLOW_COLUMNS = ['earned', 'reversed', 'redeemed', 'expired', 'adjusted'] as const;
const RULE_COLUMNS = [
  'rule',
  'awards',
  'members',
  'points',
  'cost',
  'orders',
  'revenue',
  'perCost',
] as const;
const RULE_TYPES = Object.keys(m.rules.type) as (keyof typeof m.rules.type)[];

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** The first UTC day of the month 11 months before today: a 12-month flow by default. */
function yearAgo(now: Date) {
  return utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)));
}

/**
 * F20 §12.10 reports: the liability at a date (grouped by tier or by the currency of the last
 * purchase) with the points by expiry month, the points flow per day, week or month with the
 * breakage rate, the return of the earn rules, and the tier movements of the last 90 days. Each
 * section downloads its table as CSV, made in the browser.
 */
export function ReportsTab({
  environmentId,
  canSeeLiability,
}: {
  environmentId: string;
  canSeeLiability: boolean;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6" data-testid="loyalty-reports">
      <p className="text-muted-fg text-xs">{t(m.reports.utc)}</p>
      {canSeeLiability ? (
        <LiabilitySection environmentId={environmentId} />
      ) : (
        <p className="text-muted-fg text-sm">{t(m.reports.noAccess)}</p>
      )}
      <FlowSection environmentId={environmentId} />
      <RuleSection environmentId={environmentId} />
      <MovementSection environmentId={environmentId} />
    </div>
  );
}

function ExportButton({ file, rows }: { file: string; rows: () => string[][] }) {
  const t = useT();
  return (
    <Button
      onClick={() => {
        downloadCsv(file, toCsv(rows()));
      }}
    >
      {t(m.reports.exportCsv)}
    </Button>
  );
}

function LiabilitySection({ environmentId }: { environmentId: string }) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const [asOf, setAsOf] = useState('');
  const [groupBy, setGroupBy] = useState<LoyaltyLiabilityGroup>('none');
  const report = useQuery(loyaltyLiabilityQuery(api, environmentId, asOf, groupBy));
  const csv = (data: LoyaltyLiabilityReport) => [
    [t(m.reports.asOf), data.as_of],
    [t(m.reports.outstanding), String(data.outstanding_points)],
    [t(m.reports.available), String(data.available_points)],
    [t(m.reports.pending), String(data.pending_points)],
    [t(m.reports.debt), String(data.debt_points)],
    [t(m.reports.liabilityValue), data.liability.amount, data.liability.currency],
    [],
    ...(data.by_group.length === 0
      ? []
      : [
          [
            t(m.reports.column.group),
            t(m.reports.column.members),
            t(m.reports.column.outstanding),
            t(m.reports.column.liability),
          ],
          ...data.by_group.map((group) => [
            csvText(liabilityGroupLabel(group, groupBy, t)),
            String(group.members),
            String(group.outstanding_points),
            group.liability.amount,
            group.liability.currency,
          ]),
          [],
        ]),
    [t(m.reports.column.month), t(m.reports.column.points), t(m.reports.column.amount)],
    ...data.expiring.map((row) => [row.month, String(row.points), row.amount]),
    [t(m.reports.expiringLater), String(data.expiring_later_points)],
    [t(m.reports.neverExpiring), String(data.never_expiring_points)],
  ];
  return (
    <section className="flex flex-col gap-3" data-testid="loyalty-liability">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-sm font-medium">{t(m.reports.liability)}</h2>
        <div className="flex items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reports.asOf)}
            <DatePicker
              aria-label={t(m.reports.asOf)}
              value={asOf}
              onChange={setAsOf}
              placeholder={utcDay(new Date())}
            />
          </label>
          <label className="flex w-56 flex-col gap-1 text-sm">
            {t(m.reports.groupBy)}
            <Select
              aria-label={t(m.reports.groupBy)}
              value={groupBy}
              onValueChange={(value) => {
                setGroupBy(value as LoyaltyLiabilityGroup);
              }}
              options={GROUPS.map((value) => ({ value, label: t(m.reports.group[value]) }))}
            />
          </label>
          {report.data === undefined ? null : (
            <ExportButton
              file={`loyalty-liability-${report.data.as_of}.csv`}
              rows={() => csv(report.data)}
            />
          )}
        </div>
      </div>
      {report.isError ? <ErrorPanel error={report.error} /> : null}
      {report.data === undefined ? null : (
        <LiabilityNumbers report={report.data} groupBy={groupBy} />
      )}
      {report.data !== undefined && report.data.is_test_data ? (
        <p className="text-muted-fg text-xs">{t(m.overview.sandbox)}</p>
      ) : null}
      {report.data === undefined ? null : (
        <p className="text-muted-fg text-xs">
          {t(m.reports.pointValue, {
            amount: format.money(report.data.point_value.amount, report.data.point_value.currency),
          })}
        </p>
      )}
    </section>
  );
}

function liabilityGroupLabel(
  group: LoyaltyLiabilityReport['by_group'][number],
  groupBy: LoyaltyLiabilityGroup,
  t: ReturnType<typeof useT>,
) {
  if (group.label !== null) return group.label;
  if (group.key !== null) return group.key;
  return groupBy === 'tier' ? t(m.overview.noTier) : t(m.reports.noPurchase);
}

function LiabilityNumbers({
  report,
  groupBy,
}: {
  report: LoyaltyLiabilityReport;
  groupBy: LoyaltyLiabilityGroup;
}) {
  const t = useT();
  const format = useFormat();
  const money = (value: { amount: string; currency: string }) =>
    format.money(value.amount, value.currency);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatTile
          label={t(m.reports.outstanding)}
          value={format.number(report.outstanding_points)}
        />
        <StatTile label={t(m.reports.available)} value={format.number(report.available_points)} />
        <StatTile label={t(m.reports.pending)} value={format.number(report.pending_points)} />
        <StatTile label={t(m.reports.debt)} value={format.number(report.debt_points)} />
        <StatTile
          label={t(m.reports.liabilityValue)}
          value={money(report.liability)}
          {...(report.expected_liability === null || report.expected_breakage_percent === null
            ? {}
            : {
                hint: t(m.reports.expected, {
                  percent: format.number(Number(report.expected_breakage_percent)),
                  amount: money(report.expected_liability),
                }),
              })}
        />
      </div>
      {report.by_group.length === 0 ? null : (
        <table className="w-full text-sm" data-testid="loyalty-liability-groups">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.reports.column.group)}</th>
              <th className="py-1 text-right font-normal">{t(m.reports.column.members)}</th>
              <th className="py-1 text-right font-normal">{t(m.reports.column.outstanding)}</th>
              <th className="py-1 text-right font-normal">{t(m.reports.column.liability)}</th>
            </tr>
          </thead>
          <tbody>
            {report.by_group.map((group) => (
              <tr key={group.key ?? ''} className="border-border border-t">
                <td className="py-1.5">{liabilityGroupLabel(group, groupBy, t)}</td>
                <td className="num py-1.5 text-right">{format.number(group.members)}</td>
                <td className="num py-1.5 text-right">{format.number(group.outstanding_points)}</td>
                <td className="num py-1.5 text-right">{money(group.liability)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3 className="text-sm font-medium">{t(m.reports.expiring)}</h3>
      <table className="w-full text-sm" data-testid="loyalty-expiring">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.reports.column.month)}</th>
            <th className="py-1 text-right font-normal">{t(m.reports.column.points)}</th>
            <th className="py-1 text-right font-normal">{t(m.reports.column.amount)}</th>
          </tr>
        </thead>
        <tbody>
          {report.expiring.map((row) => (
            <tr key={row.month} className="border-border border-t">
              <td className="num py-1.5">{row.month}</td>
              <td className="num py-1.5 text-right">{format.number(row.points)}</td>
              <td className="num py-1.5 text-right">
                {format.money(row.amount, report.liability.currency)}
              </td>
            </tr>
          ))}
          <tr className="border-border border-t">
            <td className="py-1.5">{t(m.reports.expiringLater)}</td>
            <td className="num py-1.5 text-right">{format.number(report.expiring_later_points)}</td>
            <td />
          </tr>
          <tr className="border-border border-t">
            <td className="py-1.5">{t(m.reports.neverExpiring)}</td>
            <td className="num py-1.5 text-right">{format.number(report.never_expiring_points)}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </>
  );
}

function FlowSection({ environmentId }: { environmentId: string }) {
  const t = useT();
  const router = useRouter();
  const { api } = router.options.context;
  const [from, setFrom] = useState(() => yearAgo(new Date()));
  const [to, setTo] = useState(() => utcDay(new Date()));
  const [granularity, setGranularity] = useState<LoyaltyGranularity>('month');
  const report = useQuery(loyaltyBreakdownQuery(api, environmentId, from, to, granularity));
  return (
    <section className="flex flex-col gap-3" data-testid="loyalty-flow">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-sm font-medium">{t(m.reports.flow)}</h2>
        <div className="flex items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reports.from)}
            <DatePicker
              aria-label={t(m.reports.from)}
              value={from}
              onChange={(value) => {
                if (value !== '') setFrom(value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reports.to)}
            <DatePicker
              aria-label={t(m.reports.to)}
              value={to}
              onChange={(value) => {
                if (value !== '') setTo(value);
              }}
            />
          </label>
          <label className="flex w-32 flex-col gap-1 text-sm">
            {t(m.reports.granularity)}
            <Select
              aria-label={t(m.reports.granularity)}
              value={granularity}
              onValueChange={(value) => {
                setGranularity(value as LoyaltyGranularity);
              }}
              options={GRANULARITIES.map((value) => ({
                value,
                label: t(m.reports.granularities[value]),
              }))}
            />
          </label>
          {report.data === undefined ? null : (
            <ExportButton
              file={`loyalty-points-${from}-${to}.csv`}
              rows={() => [
                [
                  t(m.reports.column.start),
                  ...FLOW_COLUMNS.map((column) => t(m.reports.column[column])),
                  t(m.reports.column.breakage),
                  t(m.reports.column.active),
                ],
                ...report.data.series.map((row) => [
                  row.start,
                  ...FLOW_COLUMNS.map((column) => String(row[column])),
                  row.breakage_rate ?? '',
                  String(row.active_members),
                ]),
              ]}
            />
          )}
        </div>
      </div>
      {report.isError ? <ErrorPanel error={report.error} /> : null}
      {report.data === undefined ? null : (
        <>
          <PointsFlowChart report={report.data} />
          <FlowTable report={report.data} />
          <BreakageChart report={report.data} />
        </>
      )}
    </section>
  );
}

function FlowTable({ report }: { report: LoyaltyBreakdownReport }) {
  const t = useT();
  const format = useFormat();
  const rate = (value: string | null) =>
    value === null ? t(m.overview.none) : format.percent(Number(value) / 100);
  const cells = (row: LoyaltyBreakdownReport['totals']) => (
    <>
      <td className="num py-1.5 text-right">{format.number(row.earned)}</td>
      <td className="num py-1.5 text-right">{format.number(row.reversed)}</td>
      <td className="num py-1.5 text-right">{format.number(row.redeemed)}</td>
      <td className="num py-1.5 text-right">{format.number(row.expired)}</td>
      <td className="num py-1.5 text-right">{format.number(row.adjusted)}</td>
      <td className="num py-1.5 text-right">{rate(row.breakage_rate)}</td>
      <td className="num py-1.5 text-right">{format.number(row.active_members)}</td>
    </>
  );
  return (
    <table className="w-full text-sm" data-testid="loyalty-flow-table">
      <thead>
        <tr className="text-muted-fg text-left">
          <th className="py-1 font-normal">{t(m.reports.column.start)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.earned)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.reversed)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.redeemed)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.expired)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.adjusted)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.breakage)}</th>
          <th className="py-1 text-right font-normal">{t(m.reports.column.active)}</th>
        </tr>
      </thead>
      <tbody>
        {report.series.map((row) => (
          <tr key={row.start} className="border-border border-t">
            <td className="num py-1.5">{format.date(`${row.start}T12:00:00Z`)}</td>
            {cells(row)}
          </tr>
        ))}
        <tr className="border-border border-t font-medium">
          <td className="py-1.5">{t(m.reports.total)}</td>
          {cells(report.totals)}
        </tr>
      </tbody>
    </table>
  );
}

/** §12.10 rule return: points and cost per earn rule against the orders it influenced. */
function RuleSection({ environmentId }: { environmentId: string }) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const [to, setTo] = useState(() => utcDay(new Date()));
  const [from, setFrom] = useState(() => utcDay(new Date(Date.now() - 89 * 86_400_000)));
  const report = useQuery(loyaltyRuleReportQuery(api, environmentId, from, to));
  const money = (value: { amount: string; currency: string }) =>
    format.money(value.amount, value.currency);
  const nameOf = (row: LoyaltyRuleReport['rules'][number]) => {
    const type = RULE_TYPES.find((key) => key === row.rule_type);
    return row.name ?? (type === undefined ? t(m.overview.otherRule) : t(m.rules.type[type]));
  };
  return (
    <section className="flex flex-col gap-3" data-testid="loyalty-rule-return">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-sm font-medium">{t(m.reports.rules)}</h2>
        <div className="flex items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reports.from)}
            <DatePicker
              aria-label={t(m.reports.from)}
              value={from}
              onChange={(value) => {
                if (value !== '') setFrom(value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reports.to)}
            <DatePicker
              aria-label={t(m.reports.to)}
              value={to}
              onChange={(value) => {
                if (value !== '') setTo(value);
              }}
            />
          </label>
          {report.data === undefined || report.data.rules.length === 0 ? null : (
            <ExportButton
              file={`loyalty-rules-${from}-${to}.csv`}
              rows={() => [
                RULE_COLUMNS.map((column) => t(m.reports.column[column])),
                ...report.data.rules.map((row) => [
                  csvText(nameOf(row)),
                  String(row.awards),
                  String(row.members),
                  String(row.points),
                  row.cost.amount,
                  String(row.orders),
                  row.revenue.amount,
                  row.revenue_per_cost ?? '',
                  row.cost.currency,
                ]),
              ]}
            />
          )}
        </div>
      </div>
      <p className="text-muted-fg text-xs">{t(m.reports.rulesHint)}</p>
      {report.isError ? <ErrorPanel error={report.error} /> : null}
      {report.data === undefined ? null : report.data.rules.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.reports.noRules)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              {RULE_COLUMNS.map((column) => (
                <th
                  key={column}
                  className={`py-1 font-normal ${column === 'rule' ? '' : 'text-right'}`}
                >
                  {t(m.reports.column[column])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.data.rules.map((row) => (
              <tr key={row.rule_id ?? row.rule_type} className="border-border border-t">
                <td className="py-1.5">{nameOf(row)}</td>
                <td className="num py-1.5 text-right">{format.number(row.awards)}</td>
                <td className="num py-1.5 text-right">{format.number(row.members)}</td>
                <td className="num py-1.5 text-right">{format.number(row.points)}</td>
                <td className="num py-1.5 text-right">{money(row.cost)}</td>
                <td className="num py-1.5 text-right">{format.number(row.orders)}</td>
                <td className="num py-1.5 text-right">{money(row.revenue)}</td>
                <td className="num py-1.5 text-right">
                  {row.revenue_per_cost === null
                    ? t(m.overview.none)
                    : t(m.reports.perCost, { value: format.number(Number(row.revenue_per_cost)) })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.data === undefined || report.data.currencies_without_rate.length === 0 ? null : (
        <p className="text-muted-fg text-xs">
          {t(m.overview.noRate, {
            currencies: format.list(report.data.currencies_without_rate),
            target: report.data.rules[0]?.cost.currency ?? '',
          })}
        </p>
      )}
    </section>
  );
}

function MovementSection({ environmentId }: { environmentId: string }) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const report = useQuery(loyaltyTierDistributionQuery(api, environmentId));
  const movement = report.data?.movements.find((row) => row.days === 90);
  if (report.data === undefined || report.data.tiers.length === 0 || movement === undefined) {
    return null;
  }
  const names = new Map(report.data.tiers.map((tier) => [tier.tier_id, tier.name]));
  const nameOf = (id: string | null) =>
    id === null ? t(m.reports.firstTier) : (names.get(id) ?? id);
  return (
    <section className="flex flex-col gap-2" data-testid="loyalty-movements">
      <div className="flex items-end justify-between gap-3">
        <h2 className="text-sm font-medium">{t(m.reports.movements)}</h2>
        {movement.matrix.length === 0 ? null : (
          <ExportButton
            file={`loyalty-tier-changes-${report.data.as_of}.csv`}
            rows={() => [
              [t(m.reports.column.from), t(m.reports.column.to), t(m.reports.column.count)],
              ...movement.matrix.map((cell) => [
                csvText(nameOf(cell.from_tier_id)),
                csvText(nameOf(cell.to_tier_id)),
                String(cell.count),
              ]),
            ]}
          />
        )}
      </div>
      <p className="text-muted-fg text-xs">
        {t(m.reports.movementsSummary, { up: movement.upgrades, down: movement.downgrades })}
      </p>
      {movement.matrix.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.overview.noData)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.reports.column.from)}</th>
              <th className="py-1 font-normal">{t(m.reports.column.to)}</th>
              <th className="py-1 text-right font-normal">{t(m.reports.column.count)}</th>
            </tr>
          </thead>
          <tbody>
            {movement.matrix.map((cell) => (
              <tr
                key={`${cell.from_tier_id ?? ''}>${cell.to_tier_id}`}
                className="border-border border-t"
              >
                <td className="py-1.5">{nameOf(cell.from_tier_id)}</td>
                <td className="py-1.5">{nameOf(cell.to_tier_id)}</td>
                <td className="num py-1.5 text-right">{format.number(cell.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
