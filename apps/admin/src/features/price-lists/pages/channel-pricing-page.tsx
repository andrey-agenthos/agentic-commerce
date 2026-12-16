import type { ChannelPriceRule } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, EmptyPanel, PageHeader, StatusBadge, type StatusTone } from '../../../shared/ui';
import { channelPriceRulesQuery } from '../api/queries';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export const RULE_TONE: Record<ChannelPriceRule['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
};

const cell = 'border-border border-b px-3 py-2 text-left';

/** Channel pricing (F12 §12.10): the rules that derive a channel's prices from another channel. */
export function ChannelPricingPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(channelPriceRulesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'price_lists:write');
  const channelName = (id: string) =>
    dashboard.channels.find((channel) => channel.id === id)?.name ?? id;
  const percent = (value: string | null) =>
    value === null ? t(m.none) : t(m.percent, { value: format.number(value) });

  const rate = (rule: ChannelPriceRule) => {
    if (rule.current_rate === null) return t(m.rateMissing);
    const values = {
      source: rule.source_currency,
      target: rule.target_currency,
      rate: rule.current_rate,
    };
    const text = t(rule.rate_source === 'fixed' ? m.rateFixed : m.rateTable, values);
    return Number(rule.rate_adjust_percent) === 0
      ? text
      : `${text} ${t(m.rateAdjust, { percent: format.number(rule.rate_adjust_percent) })}`;
  };
  const create = () => {
    void router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/new',
      params,
    });
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <>
            <Button asChild variant="ghost">
              <Link to="/$orgSlug/$storeSlug/$envSlug/price-lists" params={params} search={{}}>
                {t(m.priceLists)}
              </Link>
            </Button>
            {canWrite ? (
              <Button variant="primary" onClick={create}>
                {t(m.create)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="p-6">
        {data.items.length === 0 ? (
          <EmptyPanel
            title={t(m.emptyTitle)}
            body={t(m.emptyBody)}
            {...(canWrite
              ? {
                  actions: (
                    <Button variant="primary" onClick={create}>
                      {t(m.create)}
                    </Button>
                  ),
                }
              : {})}
          />
        ) : (
          <table className="w-full text-sm">
            <thead className="text-muted-fg text-xs">
              <tr>
                <th className={cell}>{t(m.columns.channels)}</th>
                <th className={cell}>{t(m.columns.rate)}</th>
                <th className={cell}>{t(m.columns.markup)}</th>
                <th className={cell}>{t(m.columns.rounding)}</th>
                <th className={cell}>{t(m.columns.marginFloor)}</th>
                <th className={cell}>{t(m.columns.mode)}</th>
                <th className={cell}>{t(m.columns.status)}</th>
                <th className={cell}>{t(m.columns.lastRun)}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((rule) => (
                <tr key={rule.id}>
                  <td className={cell}>
                    <Link
                      to="/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/$ruleId"
                      params={{ ...params, ruleId: rule.id }}
                      search={{}}
                      className="font-medium hover:underline"
                    >
                      {t(m.channelPair, {
                        target: channelName(rule.target_channel_id),
                        source: channelName(rule.source_channel_id),
                      })}
                    </Link>
                    <div className="text-muted-fg text-xs">{rule.name}</div>
                  </td>
                  <td className={`${cell} num`}>{rate(rule)}</td>
                  <td className={`${cell} num`}>{percent(rule.markup_percent)}</td>
                  <td className={cell}>{t(m.roundings[rule.rounding])}</td>
                  <td className={`${cell} num`}>{percent(rule.min_margin_percent)}</td>
                  <td className={cell}>{t(m.modes[rule.mode])}</td>
                  <td className={cell}>
                    <StatusBadge tone={RULE_TONE[rule.status]}>
                      {t(m.statuses[rule.status])}
                    </StatusBadge>
                    {rule.paused_reason ? (
                      <div className="text-muted-fg text-xs">
                        {pausedReason(rule.paused_reason, t)}
                      </div>
                    ) : null}
                  </td>
                  <td className={`${cell} num`}>
                    {rule.last_run ? (
                      <>
                        <div>
                          {format.dateTime(rule.last_run.finished_at ?? rule.last_run.created_at)}
                        </div>
                        <div className="text-muted-fg text-xs">
                          {t(m.runCounts, {
                            updated: rule.last_run.counts.updated,
                            locked: rule.last_run.counts.skipped_locked,
                            margin:
                              rule.last_run.counts.flagged_margin +
                              rule.last_run.counts.skipped_margin,
                          })}
                        </div>
                      </>
                    ) : (
                      t(m.never)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

/** The paused reason as a message; unknown codes show as they are. */
export function pausedReason(reason: string, t: ReturnType<typeof useT>): string {
  const known = m.pausedReasons[reason as keyof typeof m.pausedReasons] as
    (typeof m.pausedReasons)[keyof typeof m.pausedReasons] | undefined;
  return known ? t(known) : reason;
}
