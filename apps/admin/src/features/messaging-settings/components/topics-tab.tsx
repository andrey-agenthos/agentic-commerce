import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  subscriptionTopicArchive,
  subscriptionTopicReorder,
  type SubscriptionTopic,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { DataTable, DataTableBar } from '../../../shared/list';
import { Button, ConfirmDialog, EmptyPanel, StatusBadge } from '../../../shared/ui';
import { subscriptionTopicsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';
import { TopicForm } from './topic-form';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  adding: boolean;
  onAdding: (open: boolean) => void;
};

/** F19 §12.14 Topics & preference center (slice F19.8). */
export function TopicsTab(props: Props) {
  const { client, environmentId, writable } = props;
  const t = useT();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const { data } = useSuspenseQuery(subscriptionTopicsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<SubscriptionTopic | null>(null);
  const [archiving, setArchiving] = useState<SubscriptionTopic | null>(null);
  const topics = data.items;

  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const run = useMutation({
    mutationFn: async (
      action: { kind: 'move'; ids: string[] } | { kind: 'archive'; topic: SubscriptionTopic },
    ) => {
      setProblem(null);
      if (action.kind === 'move') {
        await callOperation(scoped, subscriptionTopicReorder, { ids: action.ids });
        return;
      }
      await callOperation(scoped, subscriptionTopicArchive, {
        id: action.topic.id,
        archived: action.topic.status === 'active',
      });
    },
    onSuccess: () => queryClient.invalidateQueries(),
    onError: failed,
  });
  const move = (index: number, by: -1 | 1) => {
    const ids = topics.map((topic) => topic.id);
    const target = index + by;
    const moved = ids[index];
    const other = ids[target];
    if (moved === undefined || other === undefined) return;
    ids[index] = other;
    ids[target] = moved;
    run.mutate({ kind: 'move', ids });
  };

  return (
    <>
      {problem !== null ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      <DataTable
        label={t(m.tabs.topics)}
        count={topics.length}
        empty={<EmptyPanel title={t(m.topics.empty)} />}
      >
        <thead>
          <tr>
            <th>{t(m.topics.column.name)}</th>
            <th>{t(m.topics.column.channels)}</th>
            <th>{t(m.topics.column.defaultStatus)}</th>
            <th>{t(m.topics.column.flags)}</th>
            {writable ? <th className="text-right">{t(m.topics.column.actions)}</th> : null}
          </tr>
        </thead>
        <tbody>
          {topics.map((topic, index) => (
            <tr key={topic.id}>
              <td>
                <div className="font-medium">{topic.name}</div>
                <div className="num text-muted-fg text-xs">{topic.key}</div>
              </td>
              <td>{topic.channels.map((channel) => t(m.channel[channel])).join(', ')}</td>
              <td>{t(m.topics.defaultStatus[topic.default_status])}</td>
              <td>
                <span className="inline-flex flex-wrap gap-1">
                  {topic.is_system ? (
                    <StatusBadge tone="info">{t(m.topics.system)}</StatusBadge>
                  ) : null}
                  {topic.status === 'archived' ? (
                    <StatusBadge tone="neutral">{t(m.topics.archived)}</StatusBadge>
                  ) : null}
                  {topic.is_public ? null : (
                    <StatusBadge tone="neutral">{t(m.topics.hidden)}</StatusBadge>
                  )}
                  {topic.requires_double_opt_in ? (
                    <StatusBadge tone="warn">{t(m.topics.doubleOptIn)}</StatusBadge>
                  ) : null}
                </span>
              </td>
              {writable ? (
                <td>
                  <span className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(m.topics.moveUp, { name: topic.name })}
                      disabled={run.isPending || index === 0}
                      onClick={() => {
                        move(index, -1);
                      }}
                    >
                      <ArrowUp aria-hidden="true" className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(m.topics.moveDown, { name: topic.name })}
                      disabled={run.isPending || index === topics.length - 1}
                      onClick={() => {
                        move(index, 1);
                      }}
                    >
                      <ArrowDown aria-hidden="true" className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(topic);
                      }}
                    >
                      {t(m.topics.edit)}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={run.isPending}
                      onClick={() => {
                        if (topic.status === 'archived') run.mutate({ kind: 'archive', topic });
                        else setArchiving(topic);
                      }}
                    >
                      {t(topic.status === 'archived' ? m.topics.restore : m.topics.archive)}
                    </Button>
                  </span>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </DataTable>
      {props.adding || editing ? (
        <TopicForm
          key={editing?.id ?? 'new'}
          client={client}
          environmentId={environmentId}
          topic={editing}
          onClose={() => {
            setEditing(null);
            props.onAdding(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) setArchiving(null);
        }}
        title={t(m.topics.archiveTitle, { name: archiving?.name ?? '' })}
        body={t(m.topics.archiveBody)}
        confirmLabel={t(m.topics.archive)}
        onConfirm={() => {
          if (archiving) run.mutate({ kind: 'archive', topic: archiving });
          setArchiving(null);
        }}
      />
    </>
  );
}
