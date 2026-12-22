import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { broadcastDelete } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, EmptyPanel, ErrorPanel } from '../../../shared/ui';
import { broadcastsQuery } from '../api/queries';
import { broadcastMessages as m } from '../lib/messages';
import { BroadcastStatus } from './status';
import { useProblem } from './use-problem';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  canSend: boolean;
  onSelect: (selected: string) => void;
};

export function BroadcastList({ client, environmentId, canSend, onSelect }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const list = useQuery(broadcastsQuery(client, environmentId));
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const { problem, report, clear } = useProblem();
  const remove = useMutation({
    mutationFn: (id: string) =>
      callOperation({ ...client, environmentId }, broadcastDelete, { id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: report,
  });

  if (list.isError) return <ErrorPanel error={list.error} />;
  if (list.data === undefined) {
    return (
      <p role="status" className="text-muted-fg text-sm">
        {t(m.loading)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {canSend ? (
        <Button
          variant="primary"
          className="self-start"
          onClick={() => {
            onSelect('new');
          }}
        >
          {t(m.add)}
        </Button>
      ) : (
        <p className="text-muted-fg text-sm">{t(m.noPermission)}</p>
      )}
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {list.data.items.length === 0 ? (
        <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
      ) : (
        <ul className="flex flex-col gap-2">
          {list.data.items.map((item) => (
            <li
              key={item.id}
              aria-label={item.name}
              className="border-border bg-panel flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium break-words">{item.name}</span>
                  <BroadcastStatus status={item.status} />
                </span>
                {item.status === 'draft' || item.status === 'scheduled' ? null : (
                  <span className="text-muted-fg text-xs">
                    {t(m.summary, {
                      sent: item.summary.sent,
                      clicked: item.summary.clicked,
                      orders: item.summary.orders,
                    })}
                    {item.summary.revenue.length > 0
                      ? ` · ${format.list(
                          item.summary.revenue.map((money) =>
                            format.money(money.net, money.currency),
                          ),
                        )}`
                      : null}
                  </span>
                )}
              </div>
              <span className="flex gap-2">
                <Button
                  onClick={() => {
                    onSelect(item.id);
                  }}
                >
                  {t(m.open)}
                </Button>
                {item.status === 'draft' && canSend ? (
                  <Button
                    onClick={() => {
                      clear();
                      setRemoving(item);
                    }}
                  >
                    {t(m.remove)}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.removeTitle, { name: removing?.name ?? '' })}
        body={t(m.removeBody)}
        confirmLabel={t(m.remove)}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
      />
    </div>
  );
}
