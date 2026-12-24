import { ApiRequestError, callOperation } from '@commerce/api-client';
import { discountSettingsUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, PageHeader } from '../../../shared/ui';
import { discountSettingsQuery } from '../api/queries';
import { discountSettingsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  max_codes_per_checkout: number;
  voucher_reservation_ttl_minutes: number;
  release_redemption_on_order_cancel: boolean;
  keep_inactive_codes_attached: boolean;
  near_miss_max_gap_percent: number;
  near_miss_max_hints: number;
  catalogue_price_cache_enabled: boolean;
  gift_cards_discountable: boolean;
};

const NUMBERS = [
  ['max_codes_per_checkout', m.maxCodes],
  ['voucher_reservation_ttl_minutes', m.reservationTtl],
  ['near_miss_max_gap_percent', m.nearMissGap],
  ['near_miss_max_hints', m.nearMissHints],
] as const;
const FLAGS = [
  ['release_redemption_on_order_cancel', m.releaseOnCancel],
  ['keep_inactive_codes_attached', m.keepInactive],
  ['catalogue_price_cache_enabled', m.priceCache],
  ['gift_cards_discountable', m.giftCardsDiscountable],
] as const;

/** The discount settings screen (F13 §12.9), without the gift card and store credit groups. */
export function DiscountSettingsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: settings } = useSuspenseQuery(discountSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'discounts:write');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const { register, handleSubmit, control, formState } = useForm<Values>({
    defaultValues: settings,
  });

  const submit = handleSubmit(async (values) => {
    setMessage(null);
    try {
      await callOperation({ ...api, environmentId }, discountSettingsUpdate, {
        ...values,
        expected_version: settings.version,
      });
      await queryClient.invalidateQueries();
      setMessage({ ok: true, text: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setMessage({
        ok: false,
        text: first?.field ? `${first.field}: ${first.message}` : t(m.failed),
      });
    }
  });

  return (
    <>
      <PageHeader title={t(m.title)} />
      <form
        className="surface-card m-6 flex max-w-2xl flex-col gap-5 p-5"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="text-muted-fg text-sm">{t(m.intro)}</p>
        <div className="grid grid-cols-2 gap-4">
          {NUMBERS.map(([name, label]) => (
            <div key={name} className="flex flex-col gap-1">
              <label htmlFor={`discount-${name}`} className="text-sm font-medium">
                {t(label)}
              </label>
              <Input
                id={`discount-${name}`}
                disabled={!canWrite}
                {...register(name, { valueAsNumber: true })}
              />
            </div>
          ))}
        </div>
        {FLAGS.map(([name, label]) => (
          <label key={name} className="flex items-center gap-2 text-sm">
            <Controller
              control={control}
              name={name}
              render={({ field }) => (
                <Checkbox
                  checked={field.value}
                  disabled={!canWrite}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            {t(label)}
          </label>
        ))}
        {message ? (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
          >
            {message.text}
          </p>
        ) : null}
        {canWrite ? (
          <div>
            <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
              {t(formState.isSubmitting ? m.saving : m.save)}
            </Button>
          </div>
        ) : null}
      </form>
    </>
  );
}
