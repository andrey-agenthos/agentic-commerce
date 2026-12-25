import { callOperation } from '@commerce/api-client';
import {
  MERCHANDISING_JOB_STATUS_VALUES,
  merchandisingJobCancel,
  type MerchandisingJobRun,
} from '@commerce/contracts';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  ErrorPanel,
  Select,
  Sheet,
  StatusBadge,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { jobQuery, jobsQuery } from '../api/rule-queries';
import { ruleMessages as m } from '../lib/rule-messages';
import type { RulesSearch } from '../lib/rule-search';
import { messageOf } from './rule-dialogs';

export const JOB_TONE: Record<MerchandisingJobRun['status'], StatusTone> = {
  queued: 'info',
  running: 'info',
  completed: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
};

/** §12.4 "View runs": the merchandising job log with its status filter and the job panel. */
export function JobsTab({
  environmentId,
  search,
  onSearch,
  canWrite,
}: {
  environmentId: string;
  search: RulesSearch;
  onSearch: (patch: Partial<RulesSearch>) => void;
  canWrite: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const jobs = useInfiniteQuery(
    jobsQuery(api, environmentId, { status: search.job_status, rule: search.rule }),
  );
  const rows = jobs.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-40 flex-col gap-1 text-xs">
          {t(m.filter.jobStatus)}
          <Select
            value={search.job_status ?? ''}
            onValueChange={(value) => {
              onSearch({
                job_status: value === '' ? undefined : (value as RulesSearch['job_status']),
              });
            }}
            options={[
              { value: '', label: t(m.any) },
              ...MERCHANDISING_JOB_STATUS_VALUES.map((value) => ({
                value,
                label: t(m.jobs.status[value]),
              })),
            ]}
          />
        </label>
        {search.rule === undefined ? null : (
          <Button
            size="sm"
            onClick={() => {
              onSearch({ rule: undefined });
            }}
          >
            <span className="num">{search.rule}</span>
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      {jobs.isError ? (
        <ErrorPanel
          error={jobs.error}
          onRetry={() => {
            void jobs.refetch();
          }}
        />
      ) : jobs.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.jobs.empty)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t(m.tab.jobs)}>
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.jobs.column.type)}</th>
                <th className="py-1 font-normal">{t(m.jobs.column.rule)}</th>
                <th className="py-1 font-normal">{t(m.jobs.column.trigger)}</th>
                <th className="py-1 font-normal">{t(m.jobs.column.status)}</th>
                <th className="py-1 text-right font-normal">{t(m.jobs.column.progress)}</th>
                <th className="py-1 font-normal">{t(m.jobs.column.created)}</th>
                <th className="py-1 font-normal">{t(m.jobs.column.completed)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((job) => (
                <tr key={job.id} className="border-border hover:bg-subtle border-t">
                  <td className="py-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(m.jobs.open, { id: job.id })}
                      onClick={() => {
                        onSearch({ job: job.id });
                      }}
                    >
                      {t(m.jobs.type[job.job_type])}
                    </Button>
                  </td>
                  <td className="num py-1.5 text-xs">{job.rule_id}</td>
                  <td className="py-1.5">{t(m.jobs.trigger[job.trigger])}</td>
                  <td className="py-1.5">
                    <StatusBadge tone={JOB_TONE[job.status]}>
                      {t(m.jobs.status[job.status])}
                    </StatusBadge>
                  </td>
                  <td className="num py-1.5 text-right">{format.percent(job.progress)}</td>
                  <td className="py-1.5">{format.dateTime(job.created_at)}</td>
                  <td className="py-1.5">
                    {job.completed_at === null ? null : format.dateTime(job.completed_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {jobs.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void jobs.fetchNextPage();
            }}
          >
            {t(m.loadMore)}
          </Button>
        </div>
      ) : null}
      <Sheet
        open={search.job !== undefined}
        onOpenChange={(open) => {
          if (!open) onSearch({ job: undefined });
        }}
        title={t(m.jobs.detailTitle)}
        size="md"
      >
        {search.job === undefined ? null : (
          <JobPanel
            key={search.job}
            environmentId={environmentId}
            jobId={search.job}
            canWrite={canWrite}
          />
        )}
      </Sheet>
    </div>
  );
}

const STAT_KEYS = Object.keys(m.jobs.stat) as (keyof typeof m.jobs.stat)[];

function JobPanel({
  environmentId,
  jobId,
  canWrite,
}: {
  environmentId: string;
  jobId: string;
  canWrite: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const { api } = router.options.context;
  const job = useQuery(jobQuery(api, environmentId, jobId));
  const [cancelling, setCancelling] = useState(false);

  if (job.isError) {
    return (
      <ErrorPanel
        error={job.error}
        onRetry={() => {
          void job.refetch();
        }}
      />
    );
  }
  if (job.data === undefined) return null;
  const run = job.data;
  const stats = Object.entries(run.stats);

  const cancel = async () => {
    try {
      await callOperation({ ...api, environmentId }, merchandisingJobCancel, { id: run.id });
      show({ message: t(m.jobs.cancelled) });
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
    }
    await queryClient.invalidateQueries();
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-2">
        <span className="font-medium">{t(m.jobs.type[run.job_type])}</span>
        <StatusBadge tone={JOB_TONE[run.status]}>{t(m.jobs.status[run.status])}</StatusBadge>
        <span className="num text-muted-fg ml-auto text-xs">{run.id}</span>
      </div>
      <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-fg">{t(m.jobs.column.rule)}</dt>
        <dd className="num">{run.rule_id}</dd>
        <dt className="text-muted-fg">{t(m.jobs.column.trigger)}</dt>
        <dd>{t(m.jobs.trigger[run.trigger])}</dd>
        <dt className="text-muted-fg">{t(m.jobs.scope)}</dt>
        <dd>
          {run.scope.product_ids === undefined
            ? t(m.jobs.scopeFull)
            : t(m.jobs.scopeProducts, { count: run.scope.product_ids.length })}
        </dd>
        <dt className="text-muted-fg">{t(m.jobs.column.progress)}</dt>
        <dd className="num">{format.percent(run.progress)}</dd>
        <dt className="text-muted-fg">{t(m.jobs.column.created)}</dt>
        <dd>{format.dateTime(run.created_at)}</dd>
        <dt className="text-muted-fg">{t(m.jobs.started)}</dt>
        <dd>{run.started_at === null ? null : format.dateTime(run.started_at)}</dd>
        <dt className="text-muted-fg">{t(m.jobs.column.completed)}</dt>
        <dd>{run.completed_at === null ? null : format.dateTime(run.completed_at)}</dd>
      </dl>
      {run.error === null ? null : (
        <div role="alert" className="bg-bad-bg text-bad-fg flex gap-2 rounded-md px-3 py-2">
          <span className="font-medium">{t(m.jobs.error)}</span>
          <span className="num">{run.error}</span>
        </div>
      )}
      <section aria-label={t(m.jobs.stats)} className="flex flex-col gap-1">
        <h3 className="font-semibold">{t(m.jobs.stats)}</h3>
        {stats.length === 0 ? (
          <p className="text-muted-fg">{t(m.jobs.noStats)}</p>
        ) : (
          <dl className="grid grid-cols-[14rem_1fr] gap-x-3 gap-y-1">
            {stats.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-fg">
                  {(STAT_KEYS as string[]).includes(key) ? (
                    t(m.jobs.stat[key as keyof typeof m.jobs.stat])
                  ) : (
                    // An F11 job stat this build has no label for: the key is data.
                    <span className="num">{key}</span>
                  )}
                </dt>
                <dd className="num">{format.number(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      {canWrite && (run.status === 'queued' || run.status === 'running') ? (
        <div>
          <Button
            variant="danger-outline"
            onClick={() => {
              setCancelling(true);
            }}
          >
            {t(m.jobs.cancel)}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={cancelling}
        destructive
        onOpenChange={setCancelling}
        title={t(m.jobs.cancelTitle)}
        body={t(m.jobs.cancelBody)}
        confirmLabel={t(m.jobs.cancel)}
        onConfirm={() => {
          void cancel();
        }}
      />
    </div>
  );
}
