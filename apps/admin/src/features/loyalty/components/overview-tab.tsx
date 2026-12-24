import type { LoyaltyOverview, LoyaltyProgram } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { ErrorPanel, Select } from '../../../shared/ui';
import {
  loyaltyOverviewQuery,
  loyaltyTierDistributionQuery,
  type LoyaltyOverviewPeriod,
} from '../api/queries';
import { loyaltyMessages } from '../lib/messages';

const m = loyaltyMessages;
const PERIODS = ['7d', '30d', '90d', '12m'] as const;
const MEMBER_STATUSES = ['active', 'suspended', 'opted_out', 'closed'] as const;
const ALERTS = [
  'referrals_on_hold',
  'custom_rewards_pending',
  'members_with_debt',
  'rules_budget_exhausted',
] as const;
const RULE_TYPES = Object.keys(m.rules.type) as (keyof typeof m.rules.type)[];

/** A stat tile: label, value and an optional second line. */
export function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="border-border rounded border p-3">
      <div className="text-muted-fg text-xs">{label}</div>
      <div className="num text-xl font-semibold">{value}</div>
      {hint === undefined ? null : <div className="text-muted-fg text-xs">{hint}</div>}
    </div>
  );
}

/**
 * F20 §12.2 overview: KPI tiles for a period with the period before, outstanding liability, the
 * alerts strip, top earn rules and rewards, the referral funnel and the members per tier. Charts
 * wait for a chart component in shared/ui; the numbers are tiles and tables.
 */
export function OverviewTab({
  environmentId,
  program,
}: {
  environmentId: string;
  program: LoyaltyProgram;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const [period, setPeriod] = useState<LoyaltyOverviewPeriod>('30d');
  const overview = useQuery(loyaltyOverviewQuery(api, environmentId, period));
  const tiers = useQuery(loyaltyTierDistributionQuery(api, environmentId));
  const total = MEMBER_STATUSES.reduce((sum, status) => sum + program.member_counts[status], 0);

  const rate = (value: string | null) =>
    value === null ? t(m.overview.none) : format.percent(Number(value) / 100);
  const ruleLabel = (row: LoyaltyOverview['top_rules'][number]) => {
    if (row.name !== null) return row.name;
    const type = RULE_TYPES.find((key) => key === row.rule_type);
    return type === undefined ? t(m.overview.otherRule) : t(m.rules.type[type]);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="loyalty-overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-fg flex gap-3 text-sm">
          <span>
            {program.launched_at === null
              ? t(m.overview.notLaunched)
              : t(m.overview.launched, { date: format.dateTime(program.launched_at) })}
          </span>
          <span>
            {t(m.overview.channels, {
              count: program.channels.filter((c) => c.is_enabled).length,
            })}
          </span>
        </p>
        <div className="w-48">
          <Select
            aria-label={t(m.overview.period)}
            value={period}
            onValueChange={(value) => {
              setPeriod(value as LoyaltyOverviewPeriod);
            }}
            options={PERIODS.map((value) => ({ value, label: t(m.overview.periods[value]) }))}
          />
        </div>
      </div>
      {overview.isError ? (
        <ErrorPanel
          error={overview.error}
          onRetry={() => {
            void overview.refetch();
          }}
        />
      ) : null}
      {overview.data === undefined ? null : (
        <OverviewNumbers overview={overview.data} rate={rate} ruleLabel={ruleLabel} />
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatTile label={t(m.overview.members)} value={format.number(total)} />
        {MEMBER_STATUSES.map((status) => (
          <StatTile
            key={status}
            label={t(m.overview.memberStatus[status])}
            value={format.number(program.member_counts[status])}
          />
        ))}
      </div>
      {tiers.data === undefined || tiers.data.tiers.length === 0 ? null : (
        <section className="flex flex-col gap-2" data-testid="loyalty-overview-tiers">
          <h2 className="text-sm font-medium">{t(m.overview.tiers)}</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.overview.column.tier)}</th>
                <th className="py-1 text-right font-normal">{t(m.overview.column.members)}</th>
              </tr>
            </thead>
            <tbody>
              {tiers.data.tiers.map((tier) => (
                <tr key={tier.tier_id} className="border-border border-t">
                  <td className="py-1.5">{tier.name}</td>
                  <td className="num py-1.5 text-right">{format.number(tier.members)}</td>
                </tr>
              ))}
              {tiers.data.members_without_tier === 0 ? null : (
                <tr className="border-border border-t">
                  <td className="text-muted-fg py-1.5">{t(m.overview.noTier)}</td>
                  <td className="num py-1.5 text-right">
                    {format.number(tiers.data.members_without_tier)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function OverviewNumbers({
  overview,
  rate,
  ruleLabel,
}: {
  overview: LoyaltyOverview;
  rate: (value: string | null) => string;
  ruleLabel: (row: LoyaltyOverview['top_rules'][number]) => string;
}) {
  const t = useT();
  const format = useFormat();
  const { current, previous } = overview;
  const before = (value: string) => t(m.overview.previous, { value });
  const alerts = ALERTS.filter((key) => overview.alerts[key] > 0);
  return (
    <>
      {overview.is_test_data ? (
        <p className="text-muted-fg text-xs" data-testid="loyalty-sandbox">
          {t(m.overview.sandbox)}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="loyalty-kpis">
        <StatTile
          label={t(m.overview.kpi.members)}
          value={format.number(current.members_total)}
          hint={t(m.overview.kpi.membersNew, { count: current.members_new })}
        />
        <StatTile
          label={t(m.overview.kpi.active)}
          value={format.number(current.active_members)}
          hint={before(format.number(previous.active_members))}
        />
        <StatTile
          label={t(m.overview.kpi.earned)}
          value={format.number(current.points_earned)}
          hint={before(format.number(previous.points_earned))}
        />
        <StatTile
          label={t(m.overview.kpi.redeemed)}
          value={format.number(current.points_redeemed)}
          hint={before(format.number(previous.points_redeemed))}
        />
        <StatTile
          label={t(m.overview.kpi.redemptionRate)}
          value={rate(current.redemption_rate)}
          hint={before(rate(previous.redemption_rate))}
        />
        <StatTile
          label={t(m.overview.kpi.breakageRate)}
          value={rate(current.breakage_rate)}
          hint={before(rate(previous.breakage_rate))}
        />
        {overview.liability === null ? null : (
          <StatTile
            label={t(m.overview.kpi.liability)}
            value={format.money(
              overview.liability.liability.amount,
              overview.liability.liability.currency,
            )}
            {...(overview.liability.expected_liability === null
              ? {}
              : {
                  hint: t(m.overview.kpi.expected, {
                    amount: format.money(
                      overview.liability.expected_liability.amount,
                      overview.liability.expected_liability.currency,
                    ),
                  }),
                })}
          />
        )}
      </div>
      <p className="text-muted-fg text-xs">{t(m.overview.notYet)}</p>
      {alerts.length === 0 ? null : (
        <section
          className="border-border flex flex-col gap-1 rounded border p-3"
          data-testid="loyalty-alerts"
        >
          <h2 className="text-sm font-medium">{t(m.overview.alerts)}</h2>
          <ul className="text-sm">
            {alerts.map((key) => (
              <li key={key}>{t(m.overview.alert[key], { count: overview.alerts[key] })}</li>
            ))}
          </ul>
        </section>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="flex flex-col gap-2" data-testid="loyalty-top-rules">
          <h2 className="text-sm font-medium">{t(m.overview.topRules)}</h2>
          {overview.top_rules.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.overview.noData)}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg text-left">
                  <th className="py-1 font-normal">{t(m.overview.column.name)}</th>
                  <th className="py-1 text-right font-normal">{t(m.overview.column.points)}</th>
                </tr>
              </thead>
              <tbody>
                {overview.top_rules.map((row) => (
                  <tr key={row.rule_id ?? row.rule_type ?? ''} className="border-border border-t">
                    <td className="py-1.5">{ruleLabel(row)}</td>
                    <td className="num py-1.5 text-right">{format.number(row.points)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="flex flex-col gap-2" data-testid="loyalty-top-rewards">
          <h2 className="text-sm font-medium">{t(m.overview.topRewards)}</h2>
          {overview.top_rewards.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.overview.noData)}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg text-left">
                  <th className="py-1 font-normal">{t(m.overview.column.name)}</th>
                  <th className="py-1 text-right font-normal">
                    {t(m.overview.column.redemptions)}
                  </th>
                  <th className="py-1 text-right font-normal">{t(m.overview.column.points)}</th>
                </tr>
              </thead>
              <tbody>
                {overview.top_rewards.map((row) => (
                  <tr key={row.reward_id} className="border-border border-t">
                    <td className="py-1.5">{row.name}</td>
                    <td className="num py-1.5 text-right">{format.number(row.redemptions)}</td>
                    <td className="num py-1.5 text-right">{format.number(row.points)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      {overview.referral_funnel === null ? null : (
        <section className="flex flex-col gap-2" data-testid="loyalty-funnel">
          <h2 className="text-sm font-medium">{t(m.overview.funnel)}</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(['clicks', 'signups', 'qualified', 'rewarded'] as const).map((step) => (
              <StatTile
                key={step}
                label={t(m.overview.funnelStep[step])}
                value={format.number(overview.referral_funnel?.[step] ?? 0)}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
