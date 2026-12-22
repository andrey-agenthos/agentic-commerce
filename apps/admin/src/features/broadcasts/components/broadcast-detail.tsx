import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  broadcastCancel,
  broadcastPause,
  broadcastResume,
  broadcastUnschedule,
  type Broadcast,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AttributionRule, ResultsSummary } from '../../results';
import { useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, ErrorPanel } from '../../../shared/ui';
import { broadcastStatsQuery } from '../api/queries';
import { broadcastMessages as m } from '../lib/messages';
import { toStoreTime } from '../lib/time';
import { BroadcastStatus } from './status';
import { useProblem } from './use-problem';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  timeZone: string;
  canSend: boolean;
  broadcast: Broadcast;
};

const ACTIONS = {
  pause: broadcastPause,
  resume: broadcastResume,
  change: broadcastUnschedule,
  cancel: broadcastCancel,
} as const;

/** A scheduled or sent one-time email: what can still be done, and its results. */
export function BroadcastDetail({ client, environmentId, timeZone, canSend, broadcast }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const { problem, report, clear } = useProblem();
  const running = broadcast.status === 'sending';
  const stats = useQuery({
    ...broadcastStatsQuery(client, environmentId, broadcast.id),
    enabled: broadcast.status !== 'scheduled',
    refetchInterval: running ? 5000 : false,
  });
  const act = useMutation({
    mutationFn: (action: keyof typeof ACTIONS) =>
      callOperation({ ...client, environmentId }, ACTIONS[action], { id: broadcast.id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: report,
  });
  const button = (action: keyof typeof ACTIONS) => (
    <Button
      disabled={act.isPending}
      onClick={() => {
        clear();
        act.mutate(action);
      }}
    >
      {t(m[action])}
    </Button>
  );
  const at = broadcast.send_at ? toStoreTime(new Date(broadcast.send_at), timeZone) : null;
  const cancellable = ['scheduled', 'sending', 'paused'].includes(broadcast.status);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold break-words">{broadcast.name}</h2>
        <BroadcastStatus status={broadcast.status} />
      </div>
      {broadcast.status === 'scheduled' && at ? (
        <p className="text-sm">{t(m.sendTime, { date: at.date, time: at.time })}</p>
      ) : null}
      {canSend && cancellable ? (
        <div className="flex flex-wrap gap-2">
          {broadcast.status === 'scheduled' ? button('change') : null}
          {broadcast.status === 'sending' ? button('pause') : null}
          {broadcast.status === 'paused' ? button('resume') : null}
          <Button
            disabled={act.isPending}
            onClick={() => {
              clear();
              setCancelling(true);
            }}
          >
            {t(m.cancel)}
          </Button>
        </div>
      ) : null}
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {stats.isError ? <ErrorPanel error={stats.error} /> : null}
      {stats.data ? (
        <>
          <AttributionRule rule={stats.data.attribution} />
          <ResultsSummary counts={stats.data} audience="customers" />
        </>
      ) : null}
      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={t(m.cancelTitle, { name: broadcast.name })}
        body={t(m.cancelBody)}
        confirmLabel={t(m.cancel)}
        destructive
        onConfirm={() => {
          act.mutate('cancel');
        }}
      />
    </div>
  );
}
