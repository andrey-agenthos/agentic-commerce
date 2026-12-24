import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  automationSettingsUpdate,
  subscriptionTopicArchive,
  subscriptionTopicReorder,
  type AutomationSettings,
  type SubscriptionTopic,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, ConfirmDialog, Input, Select, StatusBadge } from '../../../shared/ui';
import { automationSettingsQuery, subscriptionTopicsQuery } from '../api/queries';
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
    <div className="flex flex-col gap-4 p-6">
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {topics.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.topics.empty)}</p>
      ) : (
        <div className="surface-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="px-4 py-2 font-medium">{t(m.topics.column.name)}</th>
                <th className="px-4 py-2 font-medium">{t(m.topics.column.channels)}</th>
                <th className="px-4 py-2 font-medium">{t(m.topics.column.defaultStatus)}</th>
                <th className="px-4 py-2 font-medium">{t(m.topics.column.flags)}</th>
                {writable ? (
                  <th className="px-4 py-2 text-right font-medium">{t(m.topics.column.actions)}</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {topics.map((topic, index) => (
                <tr key={topic.id} className="border-border border-t">
                  <td className="px-4 py-2">
                    <div className="font-medium">{topic.name}</div>
                    <div className="num text-muted-fg text-xs">{topic.key}</div>
                  </td>
                  <td className="px-4 py-2">
                    {topic.channels.map((channel) => t(m.channel[channel])).join(', ')}
                  </td>
                  <td className="px-4 py-2">{t(m.topics.defaultStatus[topic.default_status])}</td>
                  <td className="px-4 py-2">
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
                    <td className="px-4 py-2">
                      <span className="flex justify-end gap-2">
                        <Button
                          aria-label={t(m.topics.moveUp, { name: topic.name })}
                          disabled={run.isPending || index === 0}
                          onClick={() => {
                            move(index, -1);
                          }}
                        >
                          <ArrowUp aria-hidden="true" className="size-3.5" />
                        </Button>
                        <Button
                          aria-label={t(m.topics.moveDown, { name: topic.name })}
                          disabled={run.isPending || index === topics.length - 1}
                          onClick={() => {
                            move(index, 1);
                          }}
                        >
                          <ArrowDown aria-hidden="true" className="size-3.5" />
                        </Button>
                        <Button
                          onClick={() => {
                            setEditing(topic);
                          }}
                        >
                          {t(m.topics.edit)}
                        </Button>
                        <Button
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
          </table>
        </div>
      )}
      <PreferenceCenterForm client={client} environmentId={environmentId} writable={writable} />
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
    </div>
  );
}

type CenterValues = {
  mode: 'hosted' | 'headless';
  headless_url: string;
  show_global_unsubscribe: boolean;
  one_click_unsubscribe_scope: 'topic' | 'all_marketing';
};

/** Preference center mode and one-click unsubscribe scope (§5.1 `automation_settings`). */
function PreferenceCenterForm(props: {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
}) {
  const { client, environmentId, writable } = props;
  const t = useT();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(automationSettingsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const center: AutomationSettings['preference_center'] = settings.preference_center;
  const { control, register, handleSubmit } = useForm<CenterValues>({
    defaultValues: {
      mode: center.mode,
      headless_url: center.headless_url ?? '',
      show_global_unsubscribe: center.show_global_unsubscribe,
      one_click_unsubscribe_scope: settings.one_click_unsubscribe_scope,
    },
  });
  const mode = useWatch({ control, name: 'mode' });
  const save = useMutation({
    mutationFn: (values: CenterValues) =>
      callOperation({ ...client, environmentId }, automationSettingsUpdate, {
        preference_center: {
          ...center,
          mode: values.mode,
          headless_url: values.headless_url.trim() === '' ? null : values.headless_url.trim(),
          show_global_unsubscribe: values.show_global_unsubscribe,
        },
        one_click_unsubscribe_scope: values.one_click_unsubscribe_scope,
      }),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  return (
    <section aria-label={t(m.topics.center.title)} className="surface-card flex flex-col gap-3 p-4">
      <h2 className="text-sm font-medium">{t(m.topics.center.title)}</h2>
      <form
        className="flex max-w-xl flex-col gap-3"
        onSubmit={(event) => {
          setProblem(null);
          setSaved(false);
          void handleSubmit((values) => {
            save.mutate(values);
          })(event);
        }}
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-ok-fg text-sm">
            {t(m.topics.center.saved)}
          </p>
        ) : null}
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.topics.center.mode)}</span>
          <Controller
            control={control}
            name="mode"
            render={({ field }) => (
              <Select
                aria-label={t(m.topics.center.mode)}
                value={field.value}
                disabled={!writable}
                onValueChange={field.onChange}
                options={[
                  { value: 'hosted', label: t(m.topics.center.hosted) },
                  { value: 'headless', label: t(m.topics.center.headless) },
                ]}
              />
            )}
          />
        </div>
        {mode === 'headless' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.topics.center.headlessUrl)}
            <Input
              type="url"
              required
              maxLength={2048}
              disabled={!writable}
              {...register('headless_url')}
            />
            <span className="text-muted-fg text-xs">{t(m.topics.center.headlessHint)}</span>
          </label>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="show_global_unsubscribe"
            render={({ field }) => (
              <Checkbox
                checked={field.value}
                disabled={!writable}
                onCheckedChange={field.onChange}
              />
            )}
          />
          {t(m.topics.center.globalUnsubscribe)}
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.topics.center.oneClick)}</span>
          <Controller
            control={control}
            name="one_click_unsubscribe_scope"
            render={({ field }) => (
              <Select
                aria-label={t(m.topics.center.oneClick)}
                value={field.value}
                disabled={!writable}
                onValueChange={field.onChange}
                options={[
                  { value: 'topic', label: t(m.topics.center.oneClickTopic) },
                  { value: 'all_marketing', label: t(m.topics.center.oneClickAll) },
                ]}
              />
            )}
          />
        </div>
        {writable ? (
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {t(m.topics.center.save)}
            </Button>
          </div>
        ) : null}
      </form>
    </section>
  );
}
