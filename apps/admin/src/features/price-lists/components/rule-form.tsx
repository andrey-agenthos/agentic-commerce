import type { ApiClientOptions } from '@commerce/api-client';
import {
  CHANNEL_PRICE_RULE_MARGIN_POLICIES,
  CHANNEL_PRICE_RULE_ROUNDINGS,
  CHANNEL_PRICE_RULE_SYNC_TRIGGERS,
  type ChannelPriceRule,
} from '@commerce/contracts';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';
import { RulePreview } from './rule-preview';

type Channel = { id: string; name: string; currency: string };
type Rounding = (typeof CHANNEL_PRICE_RULE_ROUNDINGS)[number];
type MarginPolicy = (typeof CHANNEL_PRICE_RULE_MARGIN_POLICIES)[number];
type SyncTrigger = (typeof CHANNEL_PRICE_RULE_SYNC_TRIGGERS)[number];

export type RuleValues = {
  name: string;
  source_channel_id: string;
  target_channel_id: string;
  rate_source: 'fixed' | 'exchange_rate';
  fixed_rate: string;
  rate_adjust_percent: string;
  markup_percent: string;
  rounding: Rounding;
  custom_ending: string;
  rounding_min_price: string;
  apply_to_compare_at: boolean;
  convert_cost: boolean;
  min_margin_percent: string;
  margin_policy: MarginPolicy;
  create_missing_listings: boolean;
  publish_created_listings: boolean;
  mode: 'auto_sync' | 'one_time';
  sync_on: SyncTrigger[];
  lock_on_manual_edit: boolean;
  max_rate_change_guard_percent: string;
};

/** What the form sends to `channel_price_rule.create` / `.update` / `.preview`. */
export type RulePayload = Omit<
  RuleValues,
  'name' | 'fixed_rate' | 'custom_ending' | 'min_margin_percent'
> & {
  name?: string;
  fixed_rate: string | null;
  custom_ending: string | null;
  min_margin_percent: string | null;
};

/** Why the form was submitted: save only, or save and then dry run / activate. */
export type RuleIntent = 'save' | 'dry_run' | 'activate';

const DEFAULTS: RuleValues = {
  name: '',
  source_channel_id: '',
  target_channel_id: '',
  rate_source: 'exchange_rate',
  fixed_rate: '',
  rate_adjust_percent: '0',
  markup_percent: '0',
  rounding: 'up_to_99',
  custom_ending: '',
  rounding_min_price: '0',
  apply_to_compare_at: true,
  convert_cost: true,
  min_margin_percent: '',
  margin_policy: 'raise_to_min_margin',
  create_missing_listings: false,
  publish_created_listings: false,
  mode: 'auto_sync',
  sync_on: ['source_price_changed', 'exchange_rate_updated'],
  lock_on_manual_edit: true,
  max_rate_change_guard_percent: '10',
};

/** The editable values of a stored rule. */
export function valuesOf(rule: ChannelPriceRule): RuleValues {
  return {
    name: rule.name,
    source_channel_id: rule.source_channel_id,
    target_channel_id: rule.target_channel_id,
    rate_source: rule.rate_source,
    fixed_rate: rule.fixed_rate ?? '',
    rate_adjust_percent: rule.rate_adjust_percent,
    markup_percent: rule.markup_percent,
    rounding: rule.rounding,
    custom_ending: rule.custom_ending ?? '',
    rounding_min_price: rule.rounding_min_price,
    apply_to_compare_at: rule.apply_to_compare_at,
    convert_cost: rule.convert_cost,
    min_margin_percent: rule.min_margin_percent ?? '',
    margin_policy: rule.margin_policy,
    create_missing_listings: rule.create_missing_listings,
    publish_created_listings: rule.publish_created_listings,
    mode: rule.mode,
    sync_on: [...rule.sync_on],
    lock_on_manual_edit: rule.lock_on_manual_edit,
    max_rate_change_guard_percent: rule.max_rate_change_guard_percent,
  };
}

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

export function payloadOf(values: RuleValues): RulePayload {
  const { name: rawName, ...rest } = values;
  const name = rawName.trim();
  return {
    ...rest,
    ...(name === '' ? {} : { name }),
    fixed_rate: values.rate_source === 'fixed' ? orNull(values.fixed_rate) : null,
    custom_ending: values.rounding === 'custom_ending' ? orNull(values.custom_ending) : null,
    min_margin_percent: orNull(values.min_margin_percent),
    rate_adjust_percent: values.rate_adjust_percent.trim() || '0',
    markup_percent: values.markup_percent.trim() || '0',
    rounding_min_price: values.rounding_min_price.trim() || '0',
    max_rate_change_guard_percent: values.max_rate_change_guard_percent.trim() || '10',
  };
}

type Toggleable =
  | 'apply_to_compare_at'
  | 'convert_cost'
  | 'create_missing_listings'
  | 'publish_created_listings'
  | 'lock_on_manual_edit';

function Toggle({
  control,
  name,
  label,
  disabled,
}: {
  control: Control<RuleValues>;
  name: Toggleable;
  label: string;
  disabled: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <Switch checked={field.value} disabled={disabled} onCheckedChange={field.onChange} />
        )}
      />
      {label}
    </label>
  );
}

type Props = {
  initial?: RuleValues;
  channels: readonly Channel[];
  /** Channels of a rule that is not a draft are fixed (`PRICE_RULE_CHANNELS_FIXED`). */
  channelsLocked?: boolean;
  /** The current rate of a stored rule, shown under the rate choice. */
  currentRate?: string | null;
  readOnly?: boolean;
  /** Which submit buttons exist besides Save draft. */
  intents: readonly RuleIntent[];
  onSubmit: (payload: RulePayload, intent: RuleIntent) => Promise<void>;
  /** For the preview panel: the API client, and the stored rule (previewed with the edits). */
  client: ApiClientOptions;
  ruleId?: string;
};

/** The channel price rule editor (F12 §12.10). */
export function RuleForm({
  initial,
  channels,
  channelsLocked = false,
  currentRate = null,
  readOnly = false,
  intents,
  onSubmit,
  client,
  ruleId,
}: Props) {
  const t = useT();
  const { register, handleSubmit, formState, control, getValues } = useForm<RuleValues>({
    defaultValues: initial ?? DEFAULTS,
  });
  const [rateSource, rounding, source] = useWatch({
    control,
    name: ['rate_source', 'rounding', 'source_channel_id'],
  });

  const submit = (intent: RuleIntent) =>
    handleSubmit(async (values) => {
      await onSubmit(payloadOf(values), intent);
    });

  const field = (id: keyof RuleValues, label: string, input: ReactNode, help?: string) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`rule-${id}`} className="text-sm font-medium">
        {label}
      </label>
      {input}
      {help ? <p className="text-muted-fg text-xs">{help}</p> : null}
      {formState.errors[id] ? (
        <p role="alert" className="text-bad-fg text-xs">
          {(formState.errors[id] as { message?: string }).message}
        </p>
      ) : null}
    </div>
  );
  type TextField =
    | 'name'
    | 'fixed_rate'
    | 'rate_adjust_percent'
    | 'markup_percent'
    | 'custom_ending'
    | 'rounding_min_price'
    | 'min_margin_percent'
    | 'max_rate_change_guard_percent';
  const text = (id: TextField, label: string, rules = {}, help?: string) =>
    field(
      id,
      label,
      <Input
        id={`rule-${id}`}
        className={id === 'name' ? undefined : 'num'}
        inputMode={id === 'name' ? undefined : 'decimal'}
        disabled={readOnly}
        {...register(id, rules)}
      />,
      help,
    );
  const channelSelect = (id: 'source_channel_id' | 'target_channel_id', label: string) =>
    field(
      id,
      label,
      <Controller
        control={control}
        name={id}
        rules={{ required: t(m.form.required) }}
        render={({ field: f }) => (
          <Select
            id={`rule-${id}`}
            disabled={readOnly || channelsLocked}
            value={f.value}
            onValueChange={f.onChange}
            options={channels
              .filter((channel) => id === 'source_channel_id' || channel.id !== source)
              .map((channel) => ({
                value: channel.id,
                label: `${channel.name} · ${channel.currency}`,
              }))}
          />
        )}
      />,
      channelsLocked ? t(m.form.channelsLocked) : undefined,
    );
  const radios = (
    name: 'rate_source' | 'margin_policy' | 'mode',
    legend: string,
    options: readonly { value: string; label: string }[],
  ) => (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <Controller
        control={control}
        name={name}
        render={({ field: f }) => (
          <RadioGroup
            value={f.value}
            onValueChange={f.onChange}
            disabled={readOnly}
            className="flex flex-wrap gap-4"
          >
            {options.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={option.value} />
                {option.label}
              </label>
            ))}
          </RadioGroup>
        )}
      />
    </fieldset>
  );

  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          void submit('save')(event);
        }}
      >
        {text('name', t(m.form.name), {}, t(m.form.nameHelp))}
        <div className="grid grid-cols-2 gap-4">
          {channelSelect('source_channel_id', t(m.form.source))}
          {channelSelect('target_channel_id', t(m.form.target))}
        </div>
        {radios('rate_source', t(m.form.rateSource), [
          { value: 'exchange_rate', label: t(m.form.rateSources.exchange_rate) },
          { value: 'fixed', label: t(m.form.rateSources.fixed) },
        ])}
        {currentRate !== null ? (
          <p className="text-muted-fg num text-xs">
            {t(m.form.currentRate, { rate: currentRate })}
          </p>
        ) : null}
        <div className="grid grid-cols-3 gap-4">
          {rateSource === 'fixed'
            ? text('fixed_rate', t(m.form.fixedRate), { required: t(m.form.required) })
            : null}
          {text('rate_adjust_percent', t(m.form.rateAdjust))}
          {text('markup_percent', t(m.form.markup))}
        </div>
        <div className="grid grid-cols-2 gap-4">
          {field(
            'rounding',
            t(m.form.rounding),
            <Controller
              control={control}
              name="rounding"
              render={({ field: f }) => (
                <Select
                  id="rule-rounding"
                  disabled={readOnly}
                  value={f.value}
                  onValueChange={f.onChange}
                  options={CHANNEL_PRICE_RULE_ROUNDINGS.map((value) => ({
                    value,
                    label: t(m.roundings[value]),
                  }))}
                />
              )}
            />,
          )}
          {rounding === 'custom_ending'
            ? text('custom_ending', t(m.form.customEnding), { required: t(m.form.required) })
            : null}
          {text('rounding_min_price', t(m.form.roundingMin), {}, t(m.form.roundingMinHelp))}
        </div>
        <Toggle
          control={control}
          name="apply_to_compare_at"
          label={t(m.form.applyToCompareAt)}
          disabled={readOnly}
        />
        <Toggle
          control={control}
          name="convert_cost"
          label={t(m.form.convertCost)}
          disabled={readOnly}
        />
        {text('min_margin_percent', t(m.form.minMargin))}
        {radios(
          'margin_policy',
          t(m.form.marginPolicy),
          CHANNEL_PRICE_RULE_MARGIN_POLICIES.map((value) => ({
            value,
            label: t(m.marginPolicies[value]),
          })),
        )}
        <p className="text-muted-fg text-xs">{t(m.form.scopeNote)}</p>
        <Toggle
          control={control}
          name="create_missing_listings"
          label={t(m.form.createMissing)}
          disabled={readOnly}
        />
        <Toggle
          control={control}
          name="publish_created_listings"
          label={t(m.form.publishCreated)}
          disabled={readOnly}
        />
        {radios('mode', t(m.form.mode), [
          { value: 'auto_sync', label: t(m.modes.auto_sync) },
          { value: 'one_time', label: t(m.modes.one_time) },
        ])}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t(m.form.syncOn)}</legend>
          <Controller
            control={control}
            name="sync_on"
            render={({ field: f }) => (
              <div className="flex flex-wrap gap-4">
                {CHANNEL_PRICE_RULE_SYNC_TRIGGERS.map((trigger) => (
                  <label key={trigger} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={f.value.includes(trigger)}
                      disabled={readOnly}
                      onCheckedChange={(checked) => {
                        f.onChange(
                          checked
                            ? [...f.value, trigger]
                            : f.value.filter((item) => item !== trigger),
                        );
                      }}
                    />
                    {t(m.syncTriggers[trigger])}
                  </label>
                ))}
              </div>
            )}
          />
        </fieldset>
        <Toggle
          control={control}
          name="lock_on_manual_edit"
          label={t(m.form.lockOnManualEdit)}
          disabled={readOnly}
        />
        {text('max_rate_change_guard_percent', t(m.form.guard))}
        {readOnly ? null : (
          <div className="flex gap-2">
            <Button type="submit" disabled={formState.isSubmitting}>
              {t(formState.isSubmitting ? m.detail.saving : m.detail.save)}
            </Button>
            {intents.includes('dry_run') ? (
              <Button
                disabled={formState.isSubmitting}
                onClick={() => {
                  void submit('dry_run')();
                }}
              >
                {t(m.detail.dryRun)}
              </Button>
            ) : null}
            {intents.includes('activate') ? (
              <Button
                variant="primary"
                disabled={formState.isSubmitting}
                onClick={() => {
                  void submit('activate')();
                }}
              >
                {t(m.detail.activate)}
              </Button>
            ) : null}
          </div>
        )}
      </form>
      <section className="flex flex-col gap-3">
        <RulePreview
          client={client}
          {...(ruleId === undefined ? {} : { ruleId })}
          payload={() => payloadOf(getValues())}
        />
      </section>
    </div>
  );
}
