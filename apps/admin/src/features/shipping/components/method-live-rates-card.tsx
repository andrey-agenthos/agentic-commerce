import { RATE_ROUNDINGS } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { carrierAccountsQuery } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { LIVE_RATE_FIELDS } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput, MethodSelect } from './method-fields';
import { Select } from '../../../shared/ui';
import { ZoneSwitchField } from './zone-fields';

/** Value of the service select that sends no service: the carrier's cheapest quote. */
const CHEAPEST = '__cheapest__';

/**
 * Card "Live carrier rates" (F17 §12.4 Pricing, rate type `carrier_calculated`): carrier account
 * with rates, service, markup, rounding, failure policy, cache and timeout, carrier estimate.
 */
export function MethodLiveRatesCard() {
  const t = useT();
  const { control, setValue } = useFormContext();
  const { api, environmentId } = useEnvironment();
  const accounts = useQuery(carrierAccountsQuery(api, environmentId));
  const accountId = useWatch({ control, name: 'carrier_account_id' }) as string;
  const serviceCode = useWatch({ control, name: 'carrier_service_code' }) as string;
  const rate = useWatch({ control, name: 'rate_type' }) as string;
  const quoting = (accounts.data?.items ?? []).filter(
    (account) => account.capabilities.rates && (account.is_active || account.id === accountId),
  );
  const services = (quoting.find((account) => account.id === accountId)?.services ?? []).filter(
    (service) => service.enabled || service.code === serviceCode,
  );
  if (rate !== 'carrier_calculated') return null;
  return (
    <Card title={t(mm.live.title)} control={control} fields={[...LIVE_RATE_FIELDS]}>
      <p className="text-muted-fg text-sm">{t(mm.live.description)}</p>
      {accounts.isSuccess && quoting.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(mm.live.noAccounts)}</p>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MethodSelect
          name="carrier_account_id"
          label={t(mm.live.account)}
          options={quoting.map((account) => ({ value: account.id, label: account.name }))}
        />
        <ServiceSelect
          label={t(mm.live.service)}
          value={serviceCode === '' ? CHEAPEST : serviceCode}
          options={[
            { value: CHEAPEST, label: t(mm.live.cheapest) },
            ...services.map((service) => ({ value: service.code, label: service.name })),
          ]}
          onChange={(value) => {
            setValue('carrier_service_code', value === CHEAPEST ? '' : value, {
              shouldDirty: true,
            });
          }}
        />
        <MethodInput
          name="markup_percent"
          label={t(mm.live.markupPercent)}
          hint={t(mm.live.defaultHint, { value: '0' })}
        />
        <MethodInput
          name="markup_fixed"
          label={t(mm.live.markupFixed)}
          hint={t(mm.live.defaultHint, { value: '0' })}
        />
        <MethodSelect
          name="rounding"
          label={t(mm.live.rounding)}
          options={RATE_ROUNDINGS.map((rounding) => ({
            value: rounding,
            label: t(mm.live.roundingOption[rounding]),
          }))}
        />
        <MethodSelect
          name="on_failure"
          label={t(mm.live.onFailure)}
          options={(['fallback_price', 'hide_method'] as const).map((policy) => ({
            value: policy,
            label: t(mm.live.onFailureOption[policy]),
          }))}
        />
        <MethodInput
          name="cache_ttl_seconds"
          label={t(mm.live.cacheTtl)}
          hint={t(mm.live.defaultHint, { value: '600' })}
        />
        <MethodInput
          name="timeout_ms"
          label={t(mm.live.timeout)}
          hint={t(mm.live.defaultHint, { value: '4000' })}
        />
      </div>
      <ZoneSwitchField name="use_carrier_estimate" label={t(mm.live.carrierEstimate)} />
    </Card>
  );
}

type ServiceSelectProps = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

/** The service select; "cheapest" stands for an empty service code. */
function ServiceSelect({ label, value, options, onChange }: ServiceSelectProps) {
  const id = useId();
  const readOnly = useReadOnly();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        onValueChange={onChange}
        options={options}
        disabled={readOnly}
      />
    </div>
  );
}
