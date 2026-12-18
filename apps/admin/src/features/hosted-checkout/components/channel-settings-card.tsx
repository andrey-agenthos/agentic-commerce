import { callOperation } from '@commerce/api-client';
import {
  HOSTED_CHECKOUT_RECOVERY_TARGETS,
  hostedCheckoutChannelSettingsUpdate,
  type HostedCheckoutChannelSettings,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { hostedCheckoutSettingsQuery } from '../api/queries';
import { hostedCheckoutMessages as m } from '../lib/messages';
import { problemText } from '../lib/problems';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  enabled: boolean;
  store_url: string;
  cart_url: string;
  confirmation_mode: 'hosted_page' | 'redirect';
  success_url_template: string;
  allowed_return_origins: string;
  recovery_target: (typeof HOSTED_CHECKOUT_RECOVERY_TARGETS)[number];
};

const blankToNull = (value: string) => (value.trim() === '' ? null : value.trim());

export function channelValuesOf(channel: HostedCheckoutChannelSettings): Values {
  return {
    enabled: channel.enabled,
    store_url: channel.store_url ?? '',
    cart_url: channel.cart_url ?? '',
    confirmation_mode: channel.confirmation_mode,
    success_url_template: channel.success_url_template ?? '',
    allowed_return_origins: channel.allowed_return_origins.join('\n'),
    recovery_target: channel.recovery_target,
  };
}

/** §12.1 card 4 "After the order" for one channel (`hosted_checkout_channel_settings.update`). */
export function ChannelSettingsCard({
  channel,
  canWrite,
}: {
  channel: HostedCheckoutChannelSettings;
  canWrite: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const { register, control, handleSubmit, reset, formState } = useForm<Values>({
    defaultValues: channelValuesOf(channel),
  });
  const mode = useWatch({ control, name: 'confirmation_mode' });
  const fieldId = useId();

  const submit = handleSubmit(async (values) => {
    setMessage(null);
    try {
      const saved = await callOperation(
        { ...api, environmentId },
        hostedCheckoutChannelSettingsUpdate,
        {
          channel_id: channel.channel_id,
          expected_version: channel.version,
          enabled: values.enabled,
          store_url: blankToNull(values.store_url),
          cart_url: blankToNull(values.cart_url),
          confirmation_mode: values.confirmation_mode,
          success_url_template:
            values.confirmation_mode === 'redirect'
              ? blankToNull(values.success_url_template)
              : null,
          allowed_return_origins: values.allowed_return_origins
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line !== ''),
          recovery_target: values.recovery_target,
        },
      );
      reset(channelValuesOf(saved));
      await queryClient.invalidateQueries({
        queryKey: hostedCheckoutSettingsQuery(api, environmentId).queryKey,
      });
      setMessage({ ok: true, text: t(m.channels.saved) });
    } catch (error) {
      setMessage({ ok: false, text: problemText(error, t) });
    }
  });

  return (
    <form
      className="border-border flex flex-col gap-3 rounded-md border p-4"
      data-testid={`channel-${channel.channel_slug}`}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <fieldset disabled={!canWrite} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold">{channel.channel_slug}</span>
          <span className="text-muted-fg text-xs">
            {t(m.channels.host, { host: channel.host })}
          </span>
        </div>
        <Controller
          control={control}
          name="enabled"
          render={({ field }) => (
            <label className="flex items-center gap-3 text-sm">
              <Switch
                checked={field.value}
                onCheckedChange={field.onChange}
                aria-label={t(m.channels.enabled)}
              />
              {t(m.channels.enabled)}
            </label>
          )}
        />
        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.channels.storeUrl)}</span>
            <Input placeholder="https://" {...register('store_url')} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.channels.cartUrl)}</span>
            <Input placeholder="https://" {...register('cart_url')} />
          </label>
        </div>
        <span className="text-muted-fg -mt-1 text-xs">{t(m.channels.httpsHint)}</span>
        <div className="flex flex-col gap-1.5 text-sm">
          <span>{t(m.channels.confirmation)}</span>
          <Controller
            control={control}
            name="confirmation_mode"
            render={({ field }) => (
              <RadioGroup
                aria-label={t(m.channels.confirmation)}
                value={field.value}
                onValueChange={field.onChange}
                className="flex flex-wrap gap-4"
              >
                <label className="flex items-center gap-1.5">
                  <RadioGroupItem value="hosted_page" aria-label={t(m.channels.hostedPage)} />
                  {t(m.channels.hostedPage)}
                </label>
                <label className="flex items-center gap-1.5">
                  <RadioGroupItem value="redirect" aria-label={t(m.channels.redirect)} />
                  {t(m.channels.redirect)}
                </label>
              </RadioGroup>
            )}
          />
        </div>
        {mode === 'redirect' ? (
          <Field
            id={`${fieldId}-success`}
            label={t(m.channels.successUrl)}
            hint={t(m.channels.successHint)}
          >
            <Input
              id={`${fieldId}-success`}
              placeholder="https://"
              {...register('success_url_template')}
            />
          </Field>
        ) : null}
        <Field
          id={`${fieldId}-origins`}
          label={t(m.channels.origins)}
          hint={t(m.channels.originsHint)}
        >
          <Textarea id={`${fieldId}-origins`} rows={2} {...register('allowed_return_origins')} />
        </Field>
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.channels.recovery)}</span>
          <Controller
            control={control}
            name="recovery_target"
            render={({ field }) => (
              <Select
                aria-label={t(m.channels.recovery)}
                value={field.value}
                onValueChange={field.onChange}
                disabled={!canWrite}
                className="w-64"
                options={HOSTED_CHECKOUT_RECOVERY_TARGETS.map((value) => ({
                  value,
                  label: t(m.recovery[value]),
                }))}
              />
            )}
          />
        </label>
        {canWrite ? (
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={formState.isSubmitting || !formState.isDirty}
            >
              {t(m.channels.save)}
            </Button>
            {message ? (
              <span
                role={message.ok ? 'status' : 'alert'}
                className={message.ok ? 'text-ok-fg text-sm' : 'text-bad-fg text-sm'}
              >
                {message.text}
              </span>
            ) : null}
          </div>
        ) : null}
      </fieldset>
    </form>
  );
}
