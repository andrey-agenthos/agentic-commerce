import type { LoyaltyBreakdownReport } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { ColumnChart } from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';

const m = loyaltyMessages;
/** Beyond this many buckets the columns are too thin to read: the table stays. */
const MAX_BUCKETS = 60;

function useBuckets(report: LoyaltyBreakdownReport) {
  const format = useFormat();
  return report.series.map((row) => ({
    key: row.start,
    label: format.date(`${row.start}T12:00:00Z`),
    row,
  }));
}

/** §12.2 points earned above the line, redeemed and expired below it. */
export function PointsFlowChart({ report }: { report: LoyaltyBreakdownReport }) {
  const t = useT();
  const format = useFormat();
  const buckets = useBuckets(report);
  if (buckets.length > MAX_BUCKETS) return null;
  return (
    <ColumnChart
      label={t(m.overview.flow)}
      series={[
        { key: 'earned', label: t(m.reports.column.earned) },
        { key: 'redeemed', label: t(m.reports.column.redeemed), direction: 'down' },
        { key: 'expired', label: t(m.reports.column.expired), direction: 'down' },
      ]}
      buckets={buckets.map(({ key, label, row }) => ({
        key,
        label,
        values: { earned: row.earned, redeemed: row.redeemed, expired: row.expired },
      }))}
      formatValue={(value) => format.number(value)}
    />
  );
}

/** §12.10 breakage trend: expired of expired and redeemed points per bucket. */
export function BreakageChart({ report }: { report: LoyaltyBreakdownReport }) {
  const t = useT();
  const format = useFormat();
  const buckets = useBuckets(report);
  if (
    buckets.length > MAX_BUCKETS ||
    !buckets.some(({ row }) => Number(row.breakage_rate ?? 0) > 0)
  ) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2" data-testid="loyalty-breakage">
      <h3 className="text-sm font-medium">{t(m.reports.breakageTrend)}</h3>
      <ColumnChart
        label={t(m.reports.breakageTrend)}
        series={[{ key: 'rate', label: t(m.reports.breakageTrend) }]}
        buckets={buckets.map(({ key, label, row }) => ({
          key,
          label,
          values: { rate: Number(row.breakage_rate ?? 0) },
        }))}
        formatValue={(value) => format.percent(value / 100)}
      />
    </div>
  );
}
