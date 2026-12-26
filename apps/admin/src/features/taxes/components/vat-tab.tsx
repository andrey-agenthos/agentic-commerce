import { callOperation } from '@commerce/api-client';
import {
  MISSING_RATE_POLICIES,
  SHIPPING_TAX_MODES,
  taxConfigurationUpdate,
  VAT_UNAVAILABLE_POLICIES,
  VAT_VALIDATION_MODES,
  type TaxClass,
  type TaxConfiguration,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { CountrySelect } from '../../../shared/inputs';
import {
  inRange,
  SettingsField,
  SettingsForm,
  SettingsNumber,
  SettingsPageBody,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from '../../../shared/settings';
import {
  Button,
  Combobox,
  DatePicker,
  ErrorPanel,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  useToast,
} from '../../../shared/ui';
import { countriesQuery, countryQuery, taxConfigurationQuery, type Client } from '../api/queries';
import { problemText } from '../lib/errors';
import { exemptionMessages } from '../lib/exemption-messages';
import { taxMessages } from '../lib/messages';
import { vatMessages as m } from '../lib/vat-messages';
import { VatChecker } from './vat-checker';

type Registration = { country: string; vat_id: string; since: string };
const CACHE_DAYS = { min: 1, max: 365 };

const valuesOf = (config: TaxConfiguration) => ({
  origin_country: config.origin_country ?? '',
  origin_subdivision: config.origin_subdivision ?? '',
  vat_registrations: config.vat_registrations.map((row): Registration => ({
    country: row.country,
    vat_id: row.vat_id,
    since: row.since ?? '',
  })),
  eu_rate_basis: config.eu_rate_basis,
  oss_registered: config.oss_registered,
  oss_member_state: config.oss_member_state ?? '',
  reverse_charge_enabled: config.reverse_charge_enabled,
  vat_validation_mode: config.vat_validation_mode,
  vat_validation_unavailable_policy: config.vat_validation_unavailable_policy,
  vat_validation_cache_days: String(config.vat_validation_cache_days),
  missing_rate_policy: config.missing_rate_policy,
  shipping_tax_mode: config.shipping_tax_mode,
  default_shipping_tax_class_id: config.default_shipping_tax_class_id ?? '',
  gift_card_tax_class_id: config.gift_card_tax_class_id ?? '',
  exemption_requires_review: config.exemption_requires_review,
});
type Values = ReturnType<typeof valuesOf>;

const orNull = (value: string) => (value === '' ? null : value);

/** §12.6: the VAT settings of the environment and the VAT ID checker. */
export function VatTab({
  client,
  classes,
  canWrite,
  canExempt,
}: {
  client: Client;
  classes: readonly TaxClass[];
  canWrite: boolean;
  canExempt: boolean;
}) {
  const config = useQuery(taxConfigurationQuery(client, client.environmentId));
  if (config.isError) {
    return (
      <SettingsPageBody>
        <ErrorPanel error={config.error} onRetry={() => void config.refetch()} />
      </SettingsPageBody>
    );
  }
  if (!config.data) return null;
  return (
    <>
      <VatForm client={client} config={config.data} classes={classes} canWrite={canWrite} />
      <SettingsPageBody className="lg:pt-0">
        <VatChecker client={client} canOverride={canExempt} />
      </SettingsPageBody>
    </>
  );
}

function VatForm({
  client,
  config,
  classes,
  canWrite,
}: {
  client: Client;
  config: TaxConfiguration;
  classes: readonly TaxClass[];
  canWrite: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => valuesOf(config));
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(valuesOf(config));
  const set = (patch: Partial<Values>) => {
    setForm((current) => ({ ...current, ...patch }));
  };
  const disabled = !canWrite;
  const countries = useQuery(countriesQuery(client)).data?.items ?? [];
  const members = countries.filter((country) => country.is_eu_member);
  const regions =
    useQuery({
      ...countryQuery(client, form.origin_country),
      enabled: form.origin_country !== '',
    }).data?.subdivisions ?? [];

  const setRegistration = (index: number, patch: Partial<Registration>) => {
    set({
      vat_registrations: form.vat_registrations.map((row, at) =>
        at === index ? { ...row, ...patch } : row,
      ),
    });
  };
  const codes = form.vat_registrations.map((row) => row.country);
  const registrationProblem = form.vat_registrations.some(
    (row) => row.country === '' || row.vat_id.trim().length < 2,
  )
    ? m.registrations.incomplete
    : new Set(codes).size === codes.length
      ? null
      : m.registrations.twice;
  const cacheInvalid = !inRange(form.vat_validation_cache_days, CACHE_DAYS.min, CACHE_DAYS.max);
  const stateMissing = form.oss_registered && form.oss_member_state === '';
  const errors = [registrationProblem !== null, cacheInvalid, stateMissing].filter(Boolean).length;

  const save = async () => {
    setTried(true);
    if (errors > 0) return;
    setSaving(true);
    setProblem(null);
    try {
      const saved = await callOperation(client, taxConfigurationUpdate, {
        ...form,
        origin_country: orNull(form.origin_country),
        origin_subdivision: orNull(form.origin_subdivision),
        oss_member_state: orNull(form.oss_member_state),
        default_shipping_tax_class_id: orNull(form.default_shipping_tax_class_id),
        gift_card_tax_class_id: orNull(form.gift_card_tax_class_id),
        vat_validation_cache_days: Number(form.vat_validation_cache_days),
        vat_registrations: form.vat_registrations.map((row) => ({
          country: row.country,
          vat_id: row.vat_id.trim(),
          ...(row.since === '' ? {} : { since: row.since }),
        })),
        expected_version: config.version,
      });
      queryClient.setQueryData(taxConfigurationQuery(client, client.environmentId).queryKey, saved);
      setForm(valuesOf(saved));
      setTried(false);
      toast.show({ message: t(m.saved) });
    } catch (error) {
      setProblem(problemText(error, t(taxMessages.failed)));
    }
    setSaving(false);
  };

  const choice = <K extends 'missing_rate_policy' | 'shipping_tax_mode' | 'vat_validation_mode'>(
    key: K,
    label: string,
    options: readonly { value: Values[K]; label: string }[],
  ) => (
    <SettingsField id={`vat-${key}`} label={label}>
      {(control) => (
        <Select
          {...control}
          disabled={disabled}
          value={form[key]}
          onValueChange={(value) => {
            set({ [key]: value });
          }}
          options={options}
        />
      )}
    </SettingsField>
  );
  const classChoice = (
    key: 'default_shipping_tax_class_id' | 'gift_card_tax_class_id',
    label: string,
  ) => (
    <SettingsField id={`vat-${key}`} label={label}>
      {(control) => (
        <Select
          {...control}
          disabled={disabled}
          value={form[key]}
          onValueChange={(value) => {
            set({ [key]: value });
          }}
          options={[
            { value: '', label: t(m.calculation.noClass) },
            ...classes.map((row) => ({ value: row.id, label: row.name })),
          ]}
        />
      )}
    </SettingsField>
  );

  return (
    <SettingsForm
      dirty={dirty}
      saving={saving}
      writable={canWrite}
      error={problem}
      errorCount={tried ? errors : 0}
      onSubmit={() => void save()}
      onDiscard={() => {
        setForm(valuesOf(config));
        setTried(false);
        setProblem(null);
      }}
    >
      <SettingsSection title={t(m.origin.title)} description={t(m.origin.help)}>
        <SettingsRow columns={2}>
          <SettingsField id="vat-origin" label={t(m.origin.country)}>
            {(control) => (
              <CountrySelect
                {...control}
                api={client}
                label={t(m.origin.country)}
                disabled={disabled}
                value={form.origin_country}
                onChange={(value) => {
                  set({ origin_country: value, origin_subdivision: '' });
                }}
              />
            )}
          </SettingsField>
          {regions.length === 0 ? null : (
            <SettingsField
              id="vat-origin-region"
              label={t(m.origin.region)}
              help={t(m.origin.regionHelp)}
            >
              {(control) => (
                <Combobox
                  {...control}
                  label={t(m.origin.region)}
                  disabled={disabled}
                  options={regions.map((region) => ({ value: region.code, label: region.name }))}
                  value={form.origin_subdivision === '' ? [] : [form.origin_subdivision]}
                  emptyLabel={t(exemptionMessages.form.noMatch)}
                  onChange={(value) => {
                    set({ origin_subdivision: value[0] ?? '' });
                  }}
                />
              )}
            </SettingsField>
          )}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t(m.registrations.title)} description={t(m.registrations.help)}>
        {form.vat_registrations.map((row, index) => (
          // eslint-disable-next-line react/no-array-index-key -- rows have no identity until they are saved
          <SettingsRow key={index} columns={3}>
            <SettingsField
              id={`vat-reg-${String(index)}-country`}
              label={t(m.registrations.country)}
            >
              {(control) => (
                <CountrySelect
                  {...control}
                  api={client}
                  label={t(m.registrations.country)}
                  disabled={disabled}
                  value={row.country}
                  onChange={(country) => {
                    setRegistration(index, { country });
                  }}
                />
              )}
            </SettingsField>
            <SettingsField id={`vat-reg-${String(index)}-id`} label={t(m.registrations.vatId)}>
              {(control) => (
                <Input
                  {...control}
                  maxLength={32}
                  disabled={disabled}
                  value={row.vat_id}
                  onChange={(event) => {
                    setRegistration(index, { vat_id: event.target.value });
                  }}
                />
              )}
            </SettingsField>
            <SettingsField id={`vat-reg-${String(index)}-since`} label={t(m.registrations.since)}>
              {(control) => (
                <div className="flex gap-2">
                  <DatePicker
                    {...control}
                    disabled={disabled}
                    value={row.since}
                    onChange={(since) => {
                      setRegistration(index, { since });
                    }}
                  />
                  {canWrite ? (
                    <Button
                      variant="ghost"
                      aria-label={t(m.registrations.removeOf, { number: index + 1 })}
                      onClick={() => {
                        set({
                          vat_registrations: form.vat_registrations.filter((_, at) => at !== index),
                        });
                      }}
                    >
                      {t(m.registrations.remove)}
                    </Button>
                  ) : null}
                </div>
              )}
            </SettingsField>
          </SettingsRow>
        ))}
        <SettingsRow>
          {form.vat_registrations.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.registrations.none)}</p>
          ) : null}
          {tried && registrationProblem !== null ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(registrationProblem)}
            </p>
          ) : null}
          {canWrite ? (
            <div>
              <Button
                onClick={() => {
                  set({
                    vat_registrations: [
                      ...form.vat_registrations,
                      { country: '', vat_id: '', since: '' },
                    ],
                  });
                }}
              >
                {t(m.registrations.add)}
              </Button>
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t(m.eu.title)} description={t(m.eu.help)}>
        <SettingsRow>
          <div className="flex flex-col gap-2 text-sm">
            <span id="vat-basis" className="font-medium">
              {t(m.eu.basis)}
            </span>
            <RadioGroup
              aria-labelledby="vat-basis"
              disabled={disabled}
              value={form.eu_rate_basis}
              onValueChange={(value) => {
                set({ eu_rate_basis: value as Values['eu_rate_basis'] });
              }}
            >
              {(['destination', 'origin'] as const).map((basis) => (
                <div key={basis} className="flex items-center gap-2">
                  <RadioGroupItem id={`vat-basis-${basis}`} value={basis} />
                  <label htmlFor={`vat-basis-${basis}`}>{t(m.eu[basis])}</label>
                </div>
              ))}
            </RadioGroup>
          </div>
        </SettingsRow>
        <SettingsRow>
          <SettingsSwitch
            id="vat-oss"
            label={t(m.eu.oss)}
            help={t(m.eu.ossHelp)}
            disabled={disabled}
            checked={form.oss_registered}
            onCheckedChange={(checked) => {
              set({ oss_registered: checked, ...(checked ? {} : { oss_member_state: '' }) });
            }}
          >
            {form.oss_registered ? (
              <SettingsField
                id="vat-oss-state"
                label={t(m.eu.ossState)}
                className="max-w-xs"
                error={tried && stateMissing ? t(m.eu.ossStateMissing) : undefined}
              >
                {(control) => (
                  <Combobox
                    {...control}
                    label={t(m.eu.ossState)}
                    disabled={disabled}
                    options={members.map((country) => ({
                      value: country.code,
                      label: country.name,
                    }))}
                    value={form.oss_member_state === '' ? [] : [form.oss_member_state]}
                    emptyLabel={t(exemptionMessages.form.noMatch)}
                    onChange={(value) => {
                      set({ oss_member_state: value[0] ?? '' });
                    }}
                  />
                )}
              </SettingsField>
            ) : null}
          </SettingsSwitch>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t(m.business.title)} description={t(m.business.help)}>
        <SettingsRow>
          <SettingsSwitch
            id="vat-reverse-charge"
            label={t(m.business.reverseCharge)}
            help={t(m.business.reverseChargeHelp)}
            disabled={disabled}
            checked={form.reverse_charge_enabled}
            onCheckedChange={(checked) => {
              set({ reverse_charge_enabled: checked });
            }}
          />
        </SettingsRow>
        {form.reverse_charge_enabled ? (
          <SettingsRow columns={2}>
            {choice(
              'vat_validation_mode',
              t(m.business.mode),
              [...VAT_VALIDATION_MODES]
                .reverse()
                .map((value) => ({ value, label: t(m.business.modes[value]) })),
            )}
            {form.vat_validation_mode === 'vies' ? (
              <SettingsField id="vat-unavailable" label={t(m.business.unavailable)}>
                {(control) => (
                  <Select
                    {...control}
                    disabled={disabled}
                    value={form.vat_validation_unavailable_policy}
                    onValueChange={(value) => {
                      set({
                        vat_validation_unavailable_policy:
                          value as Values['vat_validation_unavailable_policy'],
                      });
                    }}
                    // The checkout does not block yet (F15): offered only where it is already set.
                    options={VAT_UNAVAILABLE_POLICIES.filter(
                      (value) =>
                        value !== 'block_checkout' ||
                        config.vat_validation_unavailable_policy === value,
                    ).map((value) => ({ value, label: t(m.business.unavailablePolicies[value]) }))}
                  />
                )}
              </SettingsField>
            ) : null}
            {form.vat_validation_mode === 'off' ? null : (
              <SettingsNumber
                id="vat-cache"
                label={t(m.business.cache)}
                help={t(m.business.cacheHelp)}
                unit={t(m.business.days)}
                {...CACHE_DAYS}
                disabled={disabled}
                invalid={cacheInvalid}
                value={form.vat_validation_cache_days}
                onChange={(value) => {
                  set({ vat_validation_cache_days: value });
                }}
              />
            )}
          </SettingsRow>
        ) : null}
      </SettingsSection>

      <SettingsSection title={t(m.calculation.title)} description={t(m.calculation.help)}>
        <SettingsRow columns={2}>
          {choice(
            'missing_rate_policy',
            t(m.calculation.missing),
            MISSING_RATE_POLICIES.map((value) => ({
              value,
              label: t(m.calculation.policies[value]),
            })),
          )}
          {classChoice('gift_card_tax_class_id', t(m.calculation.giftCardClass))}
          {choice(
            'shipping_tax_mode',
            t(m.calculation.shipping),
            SHIPPING_TAX_MODES.map((value) => ({
              value,
              label: t(m.calculation.shippingModes[value]),
            })),
          )}
          {form.shipping_tax_mode === 'tax_class'
            ? classChoice('default_shipping_tax_class_id', t(m.calculation.shippingClass))
            : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t(m.exemptions.title)} description={t(m.exemptions.help)}>
        <SettingsRow>
          <SettingsSwitch
            id="vat-exemption-review"
            label={t(m.exemptions.review)}
            help={t(m.exemptions.reviewHelp)}
            disabled={disabled}
            checked={form.exemption_requires_review}
            onCheckedChange={(checked) => {
              set({ exemption_requires_review: checked });
            }}
          />
        </SettingsRow>
      </SettingsSection>
    </SettingsForm>
  );
}
