import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { channelPriceRuleRunDiff, type ChannelPriceRuleRun } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, StatusBadge, type StatusTone } from '../../../shared/ui';
import { channelPriceRuleRunsQuery } from '../api/queries';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';
import { downloadText } from '../lib/download';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  ruleId: string;
  run: (action: () => Promise<unknown>) => Promise<void>;
};

export const RUN_TONE: Record<ChannelPriceRuleRun['status'], StatusTone> = {
  queued: 'neutral',
  running: 'info',
  completed: 'ok',
  completed_with_warnings: 'warn',
  failed: 'bad',
  cancelled: 'neutral',
};

const cell = 'border-border border-b px-2 py-1.5 text-left';

/** The Runs sub-tab (F12 §12.10): run history with counts, trigger, duration, diff, errors. */
export function RuleRuns({ client, environmentId, ruleId, run }: Props) {
  const t = useT();
  const format = useFormat();
  const { data } = useQuery(channelPriceRuleRunsQuery(client, environmentId, ruleId));
  const runs = data?.items ?? [];
  const scoped = { ...client, environmentId };

  if (runs.length === 0) return <p className="text-muted-fg text-sm">{t(m.runs.empty)}</p>;
  return (
    <table className="w-full text-sm">
      <thead className="text-muted-fg text-xs">
        <tr>
          <th className={cell}>{t(m.runs.started)}</th>
          <th className={cell}>{t(m.runs.trigger)}</th>
          <th className={cell}>{t(m.runs.status)}</th>
          <th className={cell}>{t(m.runs.counts)}</th>
          <th className={cell}>{t(m.runs.duration)}</th>
          <th className={cell}>{t(m.runs.errors)}</th>
          <th className={cell} />
        </tr>
      </thead>
      <tbody>
        {runs.map((item) => {
          const seconds =
            item.started_at && item.finished_at
              ? (Date.parse(item.finished_at) - Date.parse(item.started_at)) / 1000
              : null;
          return (
            <tr key={item.id}>
              <td className={`${cell} num`}>
                {format.dateTime(item.started_at ?? item.created_at)}
              </td>
              <td className={cell}>
                {t(m.runs.triggers[item.trigger])}
                {item.dry_run ? (
                  <span className="ml-2">
                    <StatusBadge tone="neutral">{t(m.runs.dry)}</StatusBadge>
                  </span>
                ) : null}
              </td>
              <td className={cell}>
                <StatusBadge tone={RUN_TONE[item.status]}>
                  {t(m.runs.statuses[item.status])}
                </StatusBadge>
              </td>
              <td className={`${cell} num`}>
                {t(m.runCounts, {
                  updated: item.counts.updated,
                  locked: item.counts.skipped_locked,
                  margin: item.counts.flagged_margin + item.counts.skipped_margin,
                })}
              </td>
              <td className={`${cell} num`}>
                {seconds === null ? t(m.none) : format.duration(seconds)}
              </td>
              <td className={`${cell} num`}>
                {item.errors.length === 0
                  ? t(m.none)
                  : item.errors
                      .slice(0, 3)
                      .map((error) => error.code)
                      .join(', ')}
              </td>
              <td className={cell}>
                {item.has_diff ? (
                  <Button
                    onClick={() => {
                      void run(async () => {
                        const file = await callOperation(scoped, channelPriceRuleRunDiff, {
                          id: item.id,
                        });
                        downloadText(file.filename, file.content, file.content_type);
                      });
                    }}
                  >
                    {t(m.runs.download)}
                  </Button>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
