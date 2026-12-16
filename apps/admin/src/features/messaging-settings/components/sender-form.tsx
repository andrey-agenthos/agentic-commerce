import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { SENDER_CHANNEL_VALUES, senderIdentityCreate } from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select } from '../../../shared/ui';
import { channelConfigsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';

type Channel = (typeof SENDER_CHANNEL_VALUES)[number];
const ANY = 'any';

type Values = {
  channel: Channel;
  from_email: string;
  from_name: string;
  reply_to_email: string;
  sms_sender: string;
  viber_sender_name: string;
  config: string;
  is_default: boolean;
};

type Props = { client: ApiClientOptions; environmentId: string; onClose: () => void };

/** F19 §12.14 "Add sender": a from address, SMS sender or Viber sender name (§9.8 create). */
export function SenderForm({ client, environmentId, onClose }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const { data: configs } = useSuspenseQuery(channelConfigsQuery(client, environmentId));
  const { control, register, handleSubmit } = useForm<Values>({
    defaultValues: {
      channel: 'email',
      from_email: '',
      from_name: '',
      reply_to_email: '',
      sms_sender: '',
      viber_sender_name: '',
      config: ANY,
      is_default: false,
    },
  });
  const channel = useWatch({ control, name: 'channel' });
  const text = (value: string) => (value.trim() === '' ? undefined : value.trim());
  const save = useMutation({
    mutationFn: (values: Values) => {
      const fromEmail = text(values.from_email);
      const fromName = text(values.from_name);
      const replyTo = text(values.reply_to_email);
      const smsSender = text(values.sms_sender);
      const viberName = text(values.viber_sender_name);
      return callOperation({ ...client, environmentId }, senderIdentityCreate, {
        channel: values.channel,
        ...(values.channel === 'email' && fromEmail ? { from_email: fromEmail } : {}),
        ...(fromName ? { from_name: fromName } : {}),
        ...(values.channel === 'email' && replyTo ? { reply_to_email: replyTo } : {}),
        ...((values.channel === 'sms' || values.channel === 'whatsapp') && smsSender
          ? { sms_sender: smsSender }
          : {}),
        ...(values.channel === 'viber' && viberName ? { viber_sender_name: viberName } : {}),
        ...(values.config === ANY ? {} : { channel_config_id: values.config }),
        ...(values.is_default ? { is_default: true } : {}),
      });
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
  const providerOptions = [
    { value: ANY, label: t(m.senders.form.anyProvider) },
    ...configs.items
      .filter((item) => item.channel === channel)
      .map((item) => ({ value: item.id, label: item.name })),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.senders.form.title)}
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
          <span>{t(m.senders.form.channel)}</span>
          <Controller
            control={control}
            name="channel"
            render={({ field }) => (
              <Select
                aria-label={t(m.senders.form.channel)}
                value={field.value}
                onValueChange={field.onChange}
                options={SENDER_CHANNEL_VALUES.map((value) => ({
                  value,
                  label: t(m.channel[value]),
                }))}
              />
            )}
          />
        </div>
        {channel === 'email' ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.senders.form.fromEmail)}
              <Input type="email" required maxLength={254} {...register('from_email')} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.senders.form.replyTo)}
              <Input type="email" maxLength={254} {...register('reply_to_email')} />
            </label>
          </>
        ) : null}
        {channel === 'sms' || channel === 'whatsapp' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.senders.form.smsSender)}
            <Input className="num" required maxLength={34} {...register('sms_sender')} />
          </label>
        ) : null}
        {channel === 'viber' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.senders.form.viberName)}
            <Input required maxLength={28} {...register('viber_sender_name')} />
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.senders.form.fromName)}
          <Input maxLength={80} {...register('from_name')} />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.senders.form.provider)}</span>
          <Controller
            control={control}
            name="config"
            render={({ field }) => (
              <Select
                aria-label={t(m.senders.form.provider)}
                value={field.value}
                onValueChange={field.onChange}
                options={providerOptions}
              />
            )}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_default"
            render={({ field }) => (
              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.senders.form.isDefault)}
        </label>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t(m.senders.form.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
