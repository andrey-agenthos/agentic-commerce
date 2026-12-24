import type { Warehouse } from '@commerce/contracts';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { TimeSelect } from '../../../shared/inputs';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select, Textarea } from '../../../shared/ui';
import { WEEKDAYS, fromOpeningHours, toOpeningHours, type Weekday } from '../lib/hours';
import { warehousesMessages as m } from '../lib/messages';

export type WarehouseValues = {
  name: string;
  slug: string;
  street_address_1: string;
  city: string;
  postal_code: string;
  country: string;
  phone: string;
  email: string;
  is_private: boolean;
  is_shipping_enabled: boolean;
  click_and_collect_option: 'disabled' | 'local_stock' | 'all_warehouses';
  pickup_instructions: string;
  timezone: string;
  fulfillment_cutoff_time: string;
  processing_days: number;
  business_days: number[];
  external_reference: string;
  hours: Record<Weekday, string>;
};

/** What the form sends: the same field set for `warehouse.create` and `warehouse.update`. */
export type WarehousePayload = {
  name: string;
  slug?: string;
  address: Record<string, string>;
  phone: string | null;
  email: string | null;
  is_private: boolean;
  is_shipping_enabled: boolean;
  click_and_collect_option: WarehouseValues['click_and_collect_option'];
  pickup_instructions: string | null;
  fulfillment_cutoff_time: string | null;
  processing_days: number;
  business_days: number[];
  external_reference: string | null;
  opening_hours: Record<string, unknown>;
  timezone?: string;
};

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const text = (value: string) => (value.trim() === '' ? undefined : value.trim());

function defaults(warehouse?: Warehouse): WarehouseValues {
  const address = (warehouse?.address ?? {}) as Record<string, string | undefined>;
  return {
    name: warehouse?.name ?? '',
    slug: warehouse?.slug ?? '',
    street_address_1: address['street_address_1'] ?? '',
    city: address['city'] ?? '',
    postal_code: address['postal_code'] ?? '',
    country: address['country'] ?? '',
    phone: warehouse?.phone ?? '',
    email: warehouse?.email ?? '',
    is_private: warehouse?.is_private ?? false,
    is_shipping_enabled: warehouse?.is_shipping_enabled ?? true,
    click_and_collect_option: warehouse?.click_and_collect_option ?? 'disabled',
    pickup_instructions: warehouse?.pickup_instructions ?? '',
    timezone: warehouse?.timezone ?? '',
    fulfillment_cutoff_time: warehouse?.fulfillment_cutoff_time ?? '',
    processing_days: warehouse?.processing_days ?? 1,
    business_days: warehouse?.business_days ?? [1, 2, 3, 4, 5],
    external_reference: warehouse?.external_reference ?? '',
    hours: fromOpeningHours(warehouse?.opening_hours ?? {}),
  };
}

type Props = {
  warehouse?: Warehouse;
  readOnly?: boolean;
  onSubmit: (payload: WarehousePayload) => Promise<void>;
};

/** The create and edit form of a warehouse (F10 §12.2, without the channel and zone cards). */
export function WarehouseForm({ warehouse, readOnly = false, onSubmit }: Props) {
  const t = useT();
  const { register, handleSubmit, formState, setError, control, setValue } =
    useForm<WarehouseValues>({ defaultValues: defaults(warehouse) });
  const businessDays = useWatch({ control, name: 'business_days' });

  const submit = handleSubmit(async (values) => {
    const hours = toOpeningHours(values.hours, warehouse?.opening_hours ?? {});
    if (!hours) {
      setError('hours.mon', { message: t(m.form.hoursInvalid) });
      return;
    }
    const address: Record<string, string> = {
      ...((warehouse?.address ?? {}) as Record<string, string>),
      street_address_1: values.street_address_1.trim(),
      city: values.city.trim(),
      country: values.country.trim().toUpperCase(),
    };
    const postal = text(values.postal_code);
    if (postal === undefined) delete address['postal_code'];
    else address['postal_code'] = postal;
    await onSubmit({
      name: values.name.trim(),
      ...(warehouse ? { slug: values.slug.trim() } : {}),
      address,
      phone: orNull(values.phone),
      email: orNull(values.email),
      is_private: values.is_private,
      is_shipping_enabled: values.is_shipping_enabled,
      click_and_collect_option: values.click_and_collect_option,
      pickup_instructions: orNull(values.pickup_instructions),
      fulfillment_cutoff_time: orNull(values.fulfillment_cutoff_time),
      processing_days: values.processing_days,
      business_days: values.business_days,
      external_reference: orNull(values.external_reference),
      opening_hours: hours,
      ...(text(values.timezone) ? { timezone: values.timezone.trim() } : {}),
    });
  });

  const field = (id: keyof WarehouseValues, label: string, rules = {}) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`warehouse-${id}`} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={`warehouse-${id}`}
        type="text"
        disabled={readOnly}
        {...register(id as 'name', rules)}
      />
      {formState.errors[id] ? (
        <p role="alert" className="text-bad-fg text-xs">
          {(formState.errors[id] as { message?: string }).message}
        </p>
      ) : null}
    </div>
  );

  return (
    <form
      className="surface-card flex max-w-2xl flex-col gap-5 p-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <h2 className="text-sm font-semibold">{t(m.form.general)}</h2>
      {field('name', t(m.form.name), { required: t(m.form.nameRequired) })}
      {warehouse ? field('slug', t(m.form.slug)) : null}
      {field('external_reference', t(m.form.externalReference))}

      <h2 className="text-sm font-semibold">{t(m.form.address)}</h2>
      {field('street_address_1', t(m.form.street))}
      <div className="grid grid-cols-3 gap-4">
        {field('city', t(m.form.city))}
        {field('postal_code', t(m.form.postalCode))}
        {field('country', t(m.form.country))}
      </div>

      <h2 className="text-sm font-semibold">{t(m.form.contact)}</h2>
      <div className="grid grid-cols-2 gap-4">
        {field('phone', t(m.form.phone))}
        {field('email', t(m.form.email))}
      </div>

      <h2 className="text-sm font-semibold">{t(m.form.fulfillment)}</h2>
      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={control}
          name="is_shipping_enabled"
          render={({ field }) => (
            <Checkbox checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          )}
        />
        {t(m.form.isShipping)}
      </label>
      <div className="grid grid-cols-3 gap-4">
        {field('timezone', t(m.form.timezone))}
        <div className="flex flex-col gap-1">
          <label htmlFor="warehouse-fulfillment_cutoff_time" className="text-sm font-medium">
            {t(m.form.cutoff)}
          </label>
          <Controller
            control={control}
            name="fulfillment_cutoff_time"
            render={({ field: cutoff }) => (
              <TimeSelect
                id="warehouse-fulfillment_cutoff_time"
                aria-label={t(m.form.cutoff)}
                noneLabel={t(m.form.noCutoff)}
                disabled={readOnly}
                value={cutoff.value}
                onValueChange={cutoff.onChange}
              />
            )}
          />
        </div>
        {field('processing_days', t(m.form.processingDays), { valueAsNumber: true })}
      </div>
      <fieldset className="flex flex-wrap gap-3">
        <legend className="mb-1 text-sm font-medium">{t(m.form.businessDays)}</legend>
        {WEEKDAYS.map((day, index) => (
          <label key={day} className="flex items-center gap-1.5 text-sm">
            <Checkbox
              disabled={readOnly}
              checked={businessDays.includes(index + 1)}
              onCheckedChange={(checked) => {
                const next = checked
                  ? [...businessDays, index + 1]
                  : businessDays.filter((n) => n !== index + 1);
                setValue('business_days', next, { shouldDirty: true });
              }}
            />
            {t(m.weekdays[day])}
          </label>
        ))}
      </fieldset>

      <h2 className="text-sm font-semibold">{t(m.form.pickup)}</h2>
      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={control}
          name="is_private"
          render={({ field }) => (
            <Checkbox checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          )}
        />
        {t(m.form.isPrivate)}
      </label>
      <div className="flex flex-col gap-1">
        <label htmlFor="warehouse-click_and_collect_option" className="text-sm font-medium">
          {t(m.form.pickupOption)}
        </label>
        <Controller
          control={control}
          name="click_and_collect_option"
          render={({ field }) => (
            <Select
              id="warehouse-click_and_collect_option"
              disabled={readOnly}
              value={field.value}
              onValueChange={(value) => {
                field.onChange(value);
              }}
              options={[
                { value: 'disabled', label: t(m.pickupOptions.disabled) },
                { value: 'local_stock', label: t(m.pickupOptions.local_stock) },
                { value: 'all_warehouses', label: t(m.pickupOptions.all_warehouses) },
              ]}
            />
          )}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="warehouse-pickup_instructions" className="text-sm font-medium">
          {t(m.form.pickupInstructions)}
        </label>
        <Textarea
          id="warehouse-pickup_instructions"
          rows={3}
          disabled={readOnly}
          {...register('pickup_instructions')}
        />
      </div>

      <h2 className="text-sm font-semibold">{t(m.form.hours)}</h2>
      <p className="text-muted-fg text-xs">{t(m.form.hoursHelp)}</p>
      <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
        {WEEKDAYS.map((day) => (
          <div key={day} className="contents">
            <label htmlFor={`warehouse-hours-${day}`} className="text-sm">
              {t(m.weekdays[day])}
            </label>
            <Input
              id={`warehouse-hours-${day}`}
              disabled={readOnly}
              {...register(`hours.${day}`)}
            />
          </div>
        ))}
      </div>
      {formState.errors.hours?.mon ? (
        <p role="alert" className="text-bad-fg text-xs">
          {formState.errors.hours.mon.message}
        </p>
      ) : null}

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
