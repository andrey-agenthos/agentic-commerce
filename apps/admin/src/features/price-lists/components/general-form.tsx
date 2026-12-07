import {
  PRICE_LIST_ADJUST_BASES,
  PRICE_LIST_COMPARE_AT_MODES,
  PRICE_LIST_PROMOTION_POLICIES,
  PRICE_LIST_ROUNDINGS,
  PRICE_LIST_TIER_BASES,
  PRICE_LIST_TYPES,
} from '@commerce/contracts';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import type { ReactNode } from 'react';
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
import { priceListMessages as m } from '../lib/messages';

type Channel = { id: string; name: string; currency: string };

export type GeneralValues = {
  name: string;
  code: string;
  description: string;
  storefront_label: string;
  /** `''` = every channel of the currency. */
  channel_id: string;
  currency: string;
  type: (typeof PRICE_LIST_TYPES)[number];
  adjust_percent: string;
  adjust_basis: (typeof PRICE_LIST_ADJUST_BASES)[number];
  rounding: (typeof PRICE_LIST_ROUNDINGS)[number];
  priority: number;
  valid_from: string;
  valid_until: string;
  tier_quantity_basis: (typeof PRICE_LIST_TIER_BASES)[number];
  cap_at_base_price: boolean;
  promotion_policy: (typeof PRICE_LIST_PROMOTION_POLICIES)[number];
  allow_order_discounts: boolean;
  report_as_discount: boolean;
  compare_at_mode: (typeof PRICE_LIST_COMPARE_AT_MODES)[number];
  is_consumer_facing: boolean;
  external_reference: string;
};

export type GeneralPayload = Omit<
  GeneralValues,
  | 'code'
  | 'description'
  | 'storefront_label'
  | 'channel_id'
  | 'adjust_percent'
  | 'valid_from'
  | 'valid_until'
  | 'external_reference'
  | 'currency'
> & {
  code?: string;
  description: string | null;
  storefront_label: string | null;
  channel_id: string | null;
  currency?: string;
  adjust_percent: string | null;
  valid_from: string | null;
  valid_until: string | null;
  external_reference: string | null;
};

const DEFAULTS: GeneralValues = {
  name: '',
  code: '',
  description: '',
  storefront_label: '',
  channel_id: '',
  currency: '',
  type: 'override',
  adjust_percent: '',
  adjust_basis: 'price',
  rounding: 'none',
  priority: 0,
  valid_from: '',
  valid_until: '',
  tier_quantity_basis: 'variant',
  cap_at_base_price: true,
  promotion_policy: 'exclusive',
  allow_order_discounts: true,
  report_as_discount: false,
  compare_at_mode: 'base_price',
  is_consumer_facing: false,
  external_reference: '',
};

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const instant = (value: string) => {
  const text = value.trim();
  return text === '' ? null : new Date(text).toISOString();
};

type Props = {
  initial?: Partial<GeneralValues>;
  channels: readonly Channel[];
  /** Edits keep the currency (`PRICE_LIST_CURRENCY_IMMUTABLE`). */
  editing?: boolean;
  readOnly?: boolean;
  onSubmit: (payload: GeneralPayload) => Promise<void>;
};

function Toggle({
  control,
  name,
  label,
  disabled,
}: {
  control: Control<GeneralValues>;
  name: 'cap_at_base_price' | 'allow_order_discounts' | 'report_as_discount' | 'is_consumer_facing';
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

/** The General tab of a price list (F12 §12.9) and the create form. */
export function GeneralForm({
  initial,
  channels,
  editing = false,
  readOnly = false,
  onSubmit,
}: Props) {
  const t = useT();
  const { register, handleSubmit, formState, control } = useForm<GeneralValues>({
    defaultValues: { ...DEFAULTS, ...initial },
  });
  const type = useWatch({ control, name: 'type' });

  const submit = handleSubmit(async (values) => {
    const channel = channels.find((item) => item.id === values.channel_id);
    await onSubmit({
      name: values.name.trim(),
      ...(orNull(values.code) === null ? {} : { code: values.code.trim() }),
      description: orNull(values.description),
      storefront_label: orNull(values.storefront_label),
      channel_id: channel ? channel.id : null,
      ...(editing
        ? {}
        : { currency: (orNull(values.currency) ?? channel?.currency ?? '').toUpperCase() }),
      type: values.type,
      adjust_percent: values.type === 'percent_adjust' ? orNull(values.adjust_percent) : null,
      adjust_basis: values.adjust_basis,
      rounding: values.rounding,
      priority: values.priority,
      valid_from: instant(values.valid_from),
      valid_until: instant(values.valid_until),
      tier_quantity_basis: values.tier_quantity_basis,
      cap_at_base_price: values.cap_at_base_price,
      promotion_policy: values.promotion_policy,
      allow_order_discounts: values.allow_order_discounts,
      report_as_discount: values.report_as_discount,
      compare_at_mode: values.compare_at_mode,
      is_consumer_facing: values.is_consumer_facing,
      external_reference: orNull(values.external_reference),
    });
  });

  const field = (id: keyof GeneralValues, label: string, input: ReactNode, help?: string) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`price-list-${id}`} className="text-sm font-medium">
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
  const text = (id: keyof GeneralValues, label: string, rules = {}, help?: string) =>
    field(
      id,
      label,
      <Input id={`price-list-${id}`} disabled={readOnly} {...register(id as 'name', rules)} />,
      help,
    );
  const choice = (
    id: 'type' | 'adjust_basis' | 'rounding' | 'tier_quantity_basis' | 'compare_at_mode',
    label: string,
    options: readonly { value: string; label: string }[],
  ) =>
    field(
      id,
      label,
      <Controller
        control={control}
        name={id}
        render={({ field: f }) => (
          <Select
            id={`price-list-${id}`}
            disabled={readOnly}
            value={f.value}
            onValueChange={f.onChange}
            options={options}
          />
        )}
      />,
    );

  return (
    <form
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {text('name', t(m.form.name), { required: t(m.form.nameRequired) })}
      <div className="grid grid-cols-2 gap-4">
        {text('code', t(m.form.code))}
        {text('external_reference', t(m.form.externalReference))}
      </div>
      {field(
        'description',
        t(m.form.description),
        <Textarea id="price-list-description" disabled={readOnly} {...register('description')} />,
      )}
      {text('storefront_label', t(m.form.storefrontLabel))}
      <div className="grid grid-cols-2 gap-4">
        {field(
          'channel_id',
          t(m.form.channel),
          <Controller
            control={control}
            name="channel_id"
            render={({ field: f }) => (
              <Select
                id="price-list-channel_id"
                disabled={readOnly}
                value={f.value}
                onValueChange={f.onChange}
                options={[
                  { value: '', label: t(m.form.allChannels) },
                  ...channels.map((channel) => ({
                    value: channel.id,
                    label: `${channel.name} · ${channel.currency}`,
                  })),
                ]}
              />
            )}
          />,
        )}
        {field(
          'currency',
          t(m.form.currency),
          <Input
            id="price-list-currency"
            className="num"
            disabled={readOnly || editing}
            {...register('currency')}
          />,
          editing ? t(m.form.currencyLocked) : undefined,
        )}
      </div>
      {choice(
        'type',
        t(m.form.type),
        PRICE_LIST_TYPES.map((value) => ({ value, label: t(m.types[value]) })),
      )}
      {type === 'percent_adjust' ? (
        <div className="grid grid-cols-3 gap-4">
          {text('adjust_percent', t(m.form.adjustPercent), {}, t(m.form.adjustPercentHelp))}
          {choice(
            'adjust_basis',
            t(m.form.adjustBasis),
            PRICE_LIST_ADJUST_BASES.map((value) => ({ value, label: t(m.form.bases[value]) })),
          )}
          {choice(
            'rounding',
            t(m.form.rounding),
            PRICE_LIST_ROUNDINGS.map((value) => ({ value, label: t(m.form.roundings[value]) })),
          )}
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-4">
        {text('priority', t(m.form.priority), { valueAsNumber: true }, t(m.form.priorityHelp))}
        {text('valid_from', t(m.form.validFrom))}
        {text('valid_until', t(m.form.validUntil))}
      </div>
      <div className="grid grid-cols-2 gap-4">
        {choice(
          'tier_quantity_basis',
          t(m.form.tierBasis),
          PRICE_LIST_TIER_BASES.map((value) => ({ value, label: t(m.form.tierBases[value]) })),
        )}
        {choice(
          'compare_at_mode',
          t(m.form.compareAtMode),
          PRICE_LIST_COMPARE_AT_MODES.map((value) => ({
            value,
            label: t(m.form.compareAtModes[value]),
          })),
        )}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t(m.form.promotions)}</legend>
        <Controller
          control={control}
          name="promotion_policy"
          render={({ field: f }) => (
            <RadioGroup
              value={f.value}
              onValueChange={f.onChange}
              disabled={readOnly}
              className="flex gap-4"
            >
              {PRICE_LIST_PROMOTION_POLICIES.map((value) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value={value} />
                  {t(m.policies[value])}
                </label>
              ))}
            </RadioGroup>
          )}
        />
        <p className="text-muted-fg text-xs">{t(m.form.promotionHelp)}</p>
      </fieldset>
      <Toggle
        control={control}
        name="cap_at_base_price"
        label={t(m.form.cap)}
        disabled={readOnly}
      />
      <Toggle
        control={control}
        name="allow_order_discounts"
        label={t(m.form.allowOrderDiscounts)}
        disabled={readOnly}
      />
      <Toggle
        control={control}
        name="report_as_discount"
        label={t(m.form.reportAsDiscount)}
        disabled={readOnly}
      />
      <Toggle
        control={control}
        name="is_consumer_facing"
        label={t(m.form.consumerFacing)}
        disabled={readOnly}
      />
      {readOnly ? null : (
        <div>
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(formState.isSubmitting ? m.form.saving : m.form.save)}
          </Button>
        </div>
      )}
    </form>
  );
}
