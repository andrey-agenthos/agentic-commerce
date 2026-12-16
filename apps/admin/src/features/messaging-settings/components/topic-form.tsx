import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  CONSENT_CHANNEL_VALUES,
  subscriptionTopicCreate,
  subscriptionTopicUpdate,
  type SubscriptionTopic,
} from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { messagingMessages as m } from '../lib/messages';

type Channel = (typeof CONSENT_CHANNEL_VALUES)[number];

type Values = {
  key: string;
  name: string;
  description: string;
  channels: Channel[];
  default_status: 'opted_in' | 'opted_out';
  is_public: boolean;
  requires_double_opt_in: boolean;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  /** The topic to edit; none to create one. */
  topic: SubscriptionTopic | null;
  onClose: () => void;
};

/** F19 §12.14 topic dialog (§9.8 `subscription_topic.create/update`). */
export function TopicForm({ client, environmentId, topic, onClose }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const { control, register, handleSubmit } = useForm<Values>({
    defaultValues: {
      key: topic?.key ?? '',
      name: topic?.name ?? '',
      description: topic?.description ?? '',
      channels: topic?.channels ?? ['email'],
      default_status: topic?.default_status ?? 'opted_out',
      is_public: topic?.is_public ?? true,
      requires_double_opt_in: topic?.requires_double_opt_in ?? false,
    },
  });
  const save = useMutation({
    mutationFn: (values: Values) => {
      const scoped = { ...client, environmentId };
      const fields = {
        name: values.name.trim(),
        description: values.description.trim() === '' ? null : values.description.trim(),
        channels: values.channels,
        default_status: values.default_status,
        is_public: values.is_public,
        requires_double_opt_in: values.requires_double_opt_in,
      };
      return topic
        ? callOperation(scoped, subscriptionTopicUpdate, {
            id: topic.id,
            ...fields,
            expected_version: topic.version,
          })
        : callOperation(scoped, subscriptionTopicCreate, { key: values.key.trim(), ...fields });
    },
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        topic ? t(m.topics.form.editTitle, { name: topic.name }) : t(m.topics.form.createTitle)
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          setProblem(null);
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
        {topic ? null : (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.topics.form.key)}
            <Input
              className="num"
              required
              maxLength={64}
              pattern="[a-z][a-z0-9_]*"
              {...register('key')}
            />
            <span className="text-muted-fg text-xs">{t(m.topics.form.keyHint)}</span>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.topics.form.name)}
          <Input required maxLength={80} {...register('name')} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.topics.form.description)}
          <Textarea maxLength={300} rows={2} {...register('description')} />
        </label>
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t(m.topics.form.channels)}</legend>
          <Controller
            control={control}
            name="channels"
            render={({ field }) => (
              <div className="flex flex-wrap gap-3">
                {CONSENT_CHANNEL_VALUES.map((channel) => (
                  <label key={channel} className="flex items-center gap-2">
                    <Checkbox
                      checked={field.value.includes(channel)}
                      onCheckedChange={(checked) => {
                        const next = checked
                          ? [...field.value, channel]
                          : field.value.filter((value) => value !== channel);
                        if (next.length > 0) field.onChange(next);
                      }}
                    />
                    {t(m.channel[channel])}
                  </label>
                ))}
              </div>
            )}
          />
        </fieldset>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.topics.form.defaultStatus)}</span>
          <Controller
            control={control}
            name="default_status"
            render={({ field }) => (
              <Select
                aria-label={t(m.topics.form.defaultStatus)}
                value={field.value}
                onValueChange={field.onChange}
                options={(['opted_out', 'opted_in'] as const).map((value) => ({
                  value,
                  label: t(m.topics.defaultStatus[value]),
                }))}
              />
            )}
          />
          <span className="text-muted-fg text-xs">{t(m.topics.form.defaultHint)}</span>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_public"
            render={({ field }) => (
              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.topics.form.isPublic)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="requires_double_opt_in"
            render={({ field }) => (
              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.topics.form.doubleOptIn)}
        </label>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t(m.topics.form.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
