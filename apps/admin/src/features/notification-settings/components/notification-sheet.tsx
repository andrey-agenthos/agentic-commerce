import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  notificationSendManual,
  notificationSettingUpdate,
  type NotificationChannelSetting,
  type NotificationSetting,
} from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Sheet, Switch, useToast } from '../../../shared/ui';
import { notificationMessages as m } from '../lib/messages';

type Values = {
  is_enabled: boolean;
  delay_minutes: string;
  bcc: string;
  staff_emails: string;
  min_total: string;
  attach_invoice_pdf: boolean;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  setting: NotificationSetting;
  channel: NotificationChannelSetting;
  name: string;
  writable: boolean;
  canResend: boolean;
  /** Asks for the BR-F19-103 confirmation before saving a disabled order confirmation. */
  onConfirmDisable: (save: () => void) => void;
  onClose: () => void;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const splitEmails = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
const MONEY = /^(\d+(?:\.\d{1,4})?)\s+([A-Z]{3})$/;

/** F19 §12.15 detail drawer of one notification and channel. */
export function NotificationSheet(props: Props) {
  const { client, environmentId, setting, channel, name, writable, canResend } = props;
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const staff = setting.audience === 'staff';
  const threshold = channel.conditions.min_order_total?.[0];
  const { control, register, handleSubmit } = useForm<Values>({
    defaultValues: {
      is_enabled: channel.is_enabled,
      delay_minutes: String(Math.round(channel.delay_seconds / 60)),
      bcc: channel.bcc_emails.join(', '),
      staff_emails: (channel.staff_recipients?.emails ?? []).join(', '),
      min_total: threshold ? `${threshold.amount} ${threshold.currency}` : '',
      attach_invoice_pdf: channel.attach_invoice_pdf,
    },
  });

  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const target = { notification_key: setting.notification_key, channel: channel.channel };
  const save = useMutation({
    mutationFn: (input: Parameters<typeof callOperation<typeof notificationSettingUpdate>>[2]) =>
      callOperation(scoped, notificationSettingUpdate, input),
    onSuccess: async () => {
      toast.show({ message: t(m.saved) });
      props.onClose();
      await queryClient.invalidateQueries();
    },
    onError: failed,
  });
  const resend = useMutation({
    mutationFn: () =>
      callOperation(scoped, notificationSendManual, {
        notification_key: setting.notification_key,
        subject_id: subject.trim(),
        ...(channel.channel === 'sms' ? { channel: 'sms' as const } : {}),
      }),
    onSuccess: () => {
      toast.show({ message: t(m.sheet.resendDone) });
    },
    onError: failed,
  });

  const submit = (values: Values) => {
    setProblem(null);
    const bcc = splitEmails(values.bcc);
    const emails = splitEmails(values.staff_emails);
    if ([...bcc, ...emails].some((email) => !EMAIL.test(email)) || bcc.length > 5) {
      setProblem(t(m.sheet.invalidEmails));
      return;
    }
    const money = values.min_total.trim() === '' ? null : MONEY.exec(values.min_total.trim());
    if (values.min_total.trim() !== '' && money === null) {
      setProblem(t(m.sheet.invalidAmount));
      return;
    }
    const minutes = Math.max(0, Math.min(10080, Number(values.delay_minutes) || 0));
    const input = {
      ...target,
      is_enabled: values.is_enabled,
      delay_seconds: minutes * 60,
      conditions: {
        ...channel.conditions,
        min_order_total: money ? [{ amount: money[1] ?? '0', currency: money[2] ?? '' }] : [],
      },
      ...(staff
        ? {
            staff_recipients: {
              ...(channel.staff_recipients ?? {}),
              emails,
            },
          }
        : { bcc_emails: bcc }),
      ...(setting.invoice_attachable && !staff
        ? { attach_invoice_pdf: values.attach_invoice_pdf }
        : {}),
    };
    if (
      setting.notification_key === 'order.confirmation' &&
      channel.is_enabled &&
      !values.is_enabled
    ) {
      props.onConfirmDisable(() => {
        save.mutate({ ...input, confirm_disable: true });
      });
      return;
    }
    save.mutate(input);
  };

  const formId = `notification-${setting.notification_key}-${channel.channel}`;
  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t(m.sheet.title, { name, channel: t(m.channel[channel.channel] ?? m.title) })}
      footerStart={
        writable && !channel.is_default ? (
          <Button
            disabled={save.isPending}
            onClick={() => {
              setProblem(null);
              save.mutate({ ...target, reset: true });
            }}
          >
            {t(m.sheet.reset)}
          </Button>
        ) : undefined
      }
      footer={
        writable ? (
          <Button type="submit" form={formId} variant="primary" disabled={save.isPending}>
            {t(m.sheet.save)}
          </Button>
        ) : undefined
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSubmit(submit)(event);
        }}
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_enabled"
            render={({ field }) => (
              <Switch checked={field.value} disabled={!writable} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.sheet.enabled)}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.sheet.delay)}
          <Input
            className="num w-32"
            inputMode="numeric"
            pattern="[0-9]*"
            disabled={!writable}
            {...register('delay_minutes')}
          />
          <span className="text-muted-fg text-xs">{t(m.sheet.delayHint)}</span>
        </label>
        {setting.channels.length > 0 &&
        (setting.notification_key.startsWith('order.') ||
          setting.notification_key.endsWith('_order')) ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.sheet.minTotal)}
            <Input className="num w-40" disabled={!writable} {...register('min_total')} />
            <span className="text-muted-fg text-xs">{t(m.sheet.minTotalHint)}</span>
          </label>
        ) : null}
        {staff ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.sheet.staffEmails)}
            <Input disabled={!writable} {...register('staff_emails')} />
            <span className="text-muted-fg text-xs">{t(m.sheet.staffEmailsHint)}</span>
          </label>
        ) : null}
        {!staff && channel.channel === 'email' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.sheet.bcc)}
            <Input disabled={!writable} {...register('bcc')} />
            <span className="text-muted-fg text-xs">{t(m.sheet.bccHint)}</span>
          </label>
        ) : null}
        {!staff && setting.invoice_attachable && channel.channel === 'email' ? (
          <label className="flex items-center gap-2 text-sm">
            <Controller
              control={control}
              name="attach_invoice_pdf"
              render={({ field }) => (
                <Checkbox
                  checked={field.value}
                  disabled={!writable}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            {t(m.sheet.attachInvoice)}
          </label>
        ) : null}
      </form>
      {canResend && !staff && (channel.channel === 'email' || channel.channel === 'sms') ? (
        <section className="border-border mt-6 flex flex-col gap-2 border-t pt-4 text-sm">
          <h3 className="font-medium">{t(m.sheet.resend)}</h3>
          <div className="flex items-center gap-2">
            <Input
              aria-label={t(m.sheet.resendSubject)}
              className="num"
              value={subject}
              onChange={(event) => {
                setSubject(event.target.value);
              }}
            />
            <Button
              disabled={resend.isPending || subject.trim() === ''}
              onClick={() => {
                setProblem(null);
                resend.mutate();
              }}
            >
              {t(m.sheet.resend)}
            </Button>
          </div>
          <span className="text-muted-fg text-xs">{t(m.sheet.resendHint)}</span>
        </section>
      ) : null}
    </Sheet>
  );
}
