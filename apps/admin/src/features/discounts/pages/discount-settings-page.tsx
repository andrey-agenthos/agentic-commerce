import { ApiRequestError, callOperation } from '@commerce/api-client';
import { discountSettingsUpdate, type DiscountSettings } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  SettingsForm,
  SettingsNumber,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  inRange,
  settingsLayoutMessages,
} from '../../../shared/settings';
import { PageHeader, useToast } from '../../../shared/ui';
import { discountSettingsQuery } from '../api/queries';
import { discountSettingsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The number settings with their ranges (F13 §5.19). */
const NUMBERS = {
  max_codes_per_checkout: { min: 1, max: 5 },
  voucher_reservation_ttl_minutes: { min: 5, max: 1440 },
  near_miss_max_gap_percent: { min: 1, max: 100 },
  near_miss_max_hints: { min: 0, max: 10 },
} as const;
type NumberName = keyof typeof NUMBERS;
type FlagName =
  | 'release_redemption_on_order_cancel'
  | 'keep_inactive_codes_attached'
  | 'catalogue_price_cache_enabled'
  | 'gift_cards_discountable';
type Values = Record<NumberName, string> & Record<FlagName, boolean>;

const valuesOf = (settings: DiscountSettings): Values => ({
  max_codes_per_checkout: String(settings.max_codes_per_checkout),
  voucher_reservation_ttl_minutes: String(settings.voucher_reservation_ttl_minutes),
  near_miss_max_gap_percent: String(settings.near_miss_max_gap_percent),
  near_miss_max_hints: String(settings.near_miss_max_hints),
  release_redemption_on_order_cancel: settings.release_redemption_on_order_cancel,
  keep_inactive_codes_attached: settings.keep_inactive_codes_attached,
  catalogue_price_cache_enabled: settings.catalogue_price_cache_enabled,
  gift_cards_discountable: settings.gift_cards_discountable,
});

/** The discount settings screen (F13 §12.9), without the gift card and store credit groups. */
export function DiscountSettingsPage() {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: settings } = useSuspenseQuery(discountSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'discounts:write');
  const [problem, setProblem] = useState<string | null>(null);
  const { handleSubmit, control, formState, reset } = useForm<Values>({
    defaultValues: valuesOf(settings),
  });
  const { errors, isDirty, isSubmitting } = formState;

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const saved = await callOperation({ ...api, environmentId }, discountSettingsUpdate, {
        ...values,
        max_codes_per_checkout: Number(values.max_codes_per_checkout),
        voucher_reservation_ttl_minutes: Number(values.voucher_reservation_ttl_minutes),
        near_miss_max_gap_percent: Number(values.near_miss_max_gap_percent),
        near_miss_max_hints: Number(values.near_miss_max_hints),
        expected_version: settings.version,
      });
      reset(valuesOf(saved));
      show({ message: t(m.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    }
  });

  const number = (
    name: NumberName,
    label: MessageDescriptor,
    help: MessageDescriptor,
    unit?: MessageDescriptor,
  ) => (
    <Controller
      control={control}
      name={name}
      rules={{ validate: (value) => inRange(value, NUMBERS[name].min, NUMBERS[name].max) }}
      render={({ field, fieldState }) => (
        <SettingsNumber
          id={`discount-${name}`}
          label={t(label)}
          help={t(help)}
          {...(unit ? { unit: t(unit) } : {})}
          {...NUMBERS[name]}
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          disabled={!canWrite}
          invalid={fieldState.invalid}
        />
      )}
    />
  );
  const flag = (name: FlagName, label: MessageDescriptor, help: MessageDescriptor) => (
    <SettingsRow>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <SettingsSwitch
            id={`discount-${name}`}
            label={t(label)}
            help={t(help)}
            checked={field.value}
            disabled={!canWrite}
            onCheckedChange={field.onChange}
          />
        )}
      />
    </SettingsRow>
  );

  return (
    <>
      <PageHeader title={t(m.title)} />
      <SettingsForm
        dirty={isDirty}
        saving={isSubmitting}
        writable={canWrite}
        error={problem}
        errorCount={Object.keys(errors).length}
        onSubmit={() => void submit()}
        onDiscard={() => {
          reset(valuesOf(settings));
          setProblem(null);
        }}
      >
        <SettingsSection title={t(m.sections.codes)} description={t(m.sections.codesHelp)}>
          <SettingsRow columns={2}>
            {number('max_codes_per_checkout', m.maxCodes, m.maxCodesHelp)}
            {number(
              'voucher_reservation_ttl_minutes',
              m.reservationTtl,
              m.reservationTtlHelp,
              settingsLayoutMessages.minutes,
            )}
          </SettingsRow>
          {flag('keep_inactive_codes_attached', m.keepInactive, m.keepInactiveHelp)}
          {flag('release_redemption_on_order_cancel', m.releaseOnCancel, m.releaseOnCancelHelp)}
        </SettingsSection>
        <SettingsSection title={t(m.sections.hints)} description={t(m.sections.hintsHelp)}>
          <SettingsRow columns={2}>
            {number(
              'near_miss_max_gap_percent',
              m.nearMissGap,
              m.nearMissGapHelp,
              settingsLayoutMessages.percent,
            )}
            {number('near_miss_max_hints', m.nearMissHints, m.nearMissHintsHelp)}
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title={t(m.sections.prices)} description={t(m.sections.pricesHelp)}>
          {flag('catalogue_price_cache_enabled', m.priceCache, m.priceCacheHelp)}
          {flag('gift_cards_discountable', m.giftCardsDiscountable, m.giftCardsDiscountableHelp)}
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
