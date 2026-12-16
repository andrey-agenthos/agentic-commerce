import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  CHANNEL_CONFIG_PURPOSE_VALUES,
  MESSAGING_CHANNEL_VALUES,
  messagingChannelConfigCreate,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select } from '../../../shared/ui';
import { messagingConnectionsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';

type Channel = (typeof MESSAGING_CHANNEL_VALUES)[number];
type Purpose = (typeof CHANNEL_CONFIG_PURPOSE_VALUES)[number];

/** F24 category of the connections a channel can use (Slack is the `chat` category). */
const CATEGORY = {
  email: 'email',
  sms: 'sms',
  push: 'push',
  whatsapp: 'whatsapp',
  viber: 'viber',
  slack: 'chat',
} as const satisfies Record<Channel, string>;

type Values = {
  channel: Channel;
  connection: string;
  name: string;
  purpose: Purpose;
  rate: string;
  tracking_domain: string;
  is_default: boolean;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  canListConnections: boolean;
  onClose: () => void;
};

/** F19 §12.14 "Add provider": binds an F24 connection to a channel (§9.8 create). */
export function ProviderForm({ client, environmentId, canListConnections, onClose }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const { control, register, handleSubmit } = useForm<Values>({
    defaultValues: {
      channel: 'email',
      connection: '',
      name: '',
      purpose: 'all',
      rate: '',
      tracking_domain: '',
      is_default: false,
    },
  });
  const channel = useWatch({ control, name: 'channel' });
  const connections = useQuery({
    ...messagingConnectionsQuery(client, environmentId, CATEGORY[channel]),
    enabled: canListConnections,
  });
  const save = useMutation({
    mutationFn: (values: Values) =>
      callOperation({ ...client, environmentId }, messagingChannelConfigCreate, {
        channel: values.channel,
        integration_connection_id: values.connection,
        name: values.name.trim(),
        purpose: values.purpose,
        ...(values.is_default ? { is_default: true } : {}),
        ...(values.rate.trim() === '' ? {} : { rate_limit_per_second: Number(values.rate) }),
        ...(values.channel === 'email' && values.tracking_domain.trim() !== ''
          ? { tracking_domain: values.tracking_domain.trim().toLowerCase() }
          : {}),
      }),
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });
  const options = (connections.data?.items ?? []).map((item) => ({
    value: item.id,
    label: item.name,
  }));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.providers.form.title)}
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
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.providers.form.channel)}</span>
          <Controller
            control={control}
            name="channel"
            render={({ field }) => (
              <Select
                aria-label={t(m.providers.form.channel)}
                value={field.value}
                onValueChange={field.onChange}
                options={MESSAGING_CHANNEL_VALUES.map((value) => ({
                  value,
                  label: t(m.channel[value]),
                }))}
              />
            )}
          />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.providers.form.connection)}</span>
          <Controller
            control={control}
            name="connection"
            render={({ field }) => (
              <Select
                aria-label={t(m.providers.form.connection)}
                value={field.value}
                required
                onValueChange={field.onChange}
                options={options}
                placeholder={t(m.providers.form.noConnections)}
                disabled={options.length === 0}
              />
            )}
          />
          <span className="text-muted-fg text-xs">{t(m.providers.form.connectionHint)}</span>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.providers.form.name)}
          <Input required maxLength={80} {...register('name')} />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.providers.form.purpose)}</span>
          <Controller
            control={control}
            name="purpose"
            render={({ field }) => (
              <Select
                aria-label={t(m.providers.form.purpose)}
                value={field.value}
                onValueChange={field.onChange}
                options={CHANNEL_CONFIG_PURPOSE_VALUES.map((value) => ({
                  value,
                  label: t(m.purpose[value]),
                }))}
              />
            )}
          />
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.providers.form.rate)}
          <Input className="num" inputMode="decimal" {...register('rate')} />
        </label>
        {channel === 'email' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.providers.form.trackingDomain)}
            <Input className="num" maxLength={253} {...register('tracking_domain')} />
          </label>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_default"
            render={({ field }) => (
              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.providers.form.isDefault)}
        </label>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t(m.providers.form.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
