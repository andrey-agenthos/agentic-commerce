import { callOperation } from '@commerce/api-client';
import { deliverySimulate } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { CountrySelect } from '../../../shared/inputs';
import { Button, Input, PageHeader, Select, StatusBadge } from '../../../shared/ui';
import { useChannels } from '../hooks/use-channels';
import { useEnvironment } from '../hooks/use-environment';
import { methodMessages as mm } from '../lib/method-messages';
import { rateLabel } from '../components/zone-cells';

type TestValues = {
  channel_id: string;
  country: string;
  postal_code: string;
  city: string;
  subtotal: string;
  lines: { variant_id: string; quantity: string }[];
};

const AMOUNT = /^\d{1,15}(\.\d{1,4})?$/;

/** `Settings › Shipping › Test shipping` (F17 §12.7): runs `delivery.simulate` and explains each method of the covering zones. */
export function TestShippingPage() {
  const t = useT();
  const format = useFormat();
  const channels = useChannels();
  const { client } = useEnvironment();
  const form = useForm<TestValues>({
    defaultValues: {
      channel_id: channels[0]?.id ?? '',
      country: '',
      postal_code: '',
      city: '',
      subtotal: '',
      lines: [{ variant_id: '', quantity: '1' }],
    },
  });
  const lines = useFieldArray({ control: form.control, name: 'lines', keyName: 'key' });
  const simulate = useMutation({
    mutationFn: (values: TestValues) =>
      callOperation(client, deliverySimulate, {
        channel_id: values.channel_id,
        destination: {
          country: values.country.trim().toUpperCase(),
          postal_code: values.postal_code.trim() || null,
          city: values.city.trim() || null,
        },
        lines: values.lines
          .filter((line) => line.variant_id.trim() !== '')
          .map((line) => ({ variant_id: line.variant_id.trim(), quantity: Number(line.quantity) })),
        subtotal: values.subtotal.trim() || null,
      }),
  });

  const submit = form.handleSubmit((values) => {
    form.clearErrors();
    let valid = true;
    if (!/^[A-Za-z]{2}$/.test(values.country.trim())) {
      form.setError('country', { message: t(mm.test.countryInvalid) });
      valid = false;
    }
    values.lines.forEach((line, index) => {
      if (line.variant_id.trim() === '') return;
      const quantity = Number(line.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) {
        form.setError(`lines.${index}.quantity`, { message: t(mm.test.lineInvalid) });
        valid = false;
      }
    });
    if (values.subtotal.trim() !== '' && !AMOUNT.test(values.subtotal.trim())) {
      form.setError('subtotal', { message: t(mm.test.amountInvalid) });
      valid = false;
    }
    if (valid) simulate.mutate(values);
  });

  const errors = form.formState.errors;
  const result = simulate.data;
  const packing = result?.packing;
  return (
    <>
      <PageHeader title={t(mm.test.title)} />
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-6">
        <form
          noValidate
          className="surface-card flex flex-col gap-4 p-5"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <p className="text-muted-fg text-sm">{t(mm.test.body)}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(mm.test.channel)}
              <Controller
                control={form.control}
                name="channel_id"
                render={({ field }) => (
                  <Select
                    aria-label={t(mm.test.channel)}
                    value={field.value}
                    placeholder={t(mm.test.pickChannel)}
                    onValueChange={field.onChange}
                    options={channels.map((channel) => ({
                      value: channel.id,
                      label: `${channel.name} (${channel.currency})`,
                    }))}
                  />
                )}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(mm.test.country)}
              <Controller
                control={form.control}
                name="country"
                render={({ field }) => (
                  <CountrySelect
                    id="test-country"
                    api={client}
                    label={t(mm.test.country)}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
              {errors.country?.message ? (
                <span role="alert" className="text-bad-fg text-xs font-normal">
                  {errors.country.message}
                </span>
              ) : null}
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(mm.test.postal)}
              <Input {...form.register('postal_code')} />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(mm.test.city)}
              <Input {...form.register('city')} />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(mm.test.subtotal)}
              <Input
                {...form.register('subtotal')}
                aria-invalid={errors.subtotal ? true : undefined}
              />
              {errors.subtotal?.message ? (
                <span role="alert" className="text-bad-fg text-xs font-normal">
                  {errors.subtotal.message}
                </span>
              ) : null}
            </label>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t(mm.test.lines)}</legend>
            {lines.fields.map((line, index) => (
              <div key={line.key} className="flex flex-wrap items-start gap-2">
                <label className="sr-only" htmlFor={`variant-${line.key}`}>
                  {t(mm.cell, { field: t(mm.test.variant), row: index + 1 })}
                </label>
                <Input
                  id={`variant-${line.key}`}
                  className="w-64"
                  {...form.register(`lines.${index}.variant_id`)}
                />
                <div className="flex flex-col gap-1">
                  <label className="sr-only" htmlFor={`quantity-${line.key}`}>
                    {t(mm.cell, { field: t(mm.test.quantity), row: index + 1 })}
                  </label>
                  <Input
                    id={`quantity-${line.key}`}
                    className="w-24"
                    inputMode="numeric"
                    {...form.register(`lines.${index}.quantity`)}
                  />
                  {errors.lines?.[index]?.quantity?.message ? (
                    <span role="alert" className="text-bad-fg text-xs">
                      {errors.lines[index].quantity.message}
                    </span>
                  ) : null}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    lines.remove(index);
                  }}
                >
                  {t(mm.test.removeLine, { row: index + 1 })}
                </Button>
              </div>
            ))}
            <div>
              <Button
                size="sm"
                onClick={() => {
                  lines.append({ variant_id: '', quantity: '1' });
                }}
              >
                {t(mm.test.addLine)}
              </Button>
            </div>
          </fieldset>
          <div>
            <Button variant="primary" type="submit" disabled={simulate.isPending}>
              {t(simulate.isPending ? mm.test.running : mm.test.run)}
            </Button>
          </div>
          {simulate.isError ? (
            <p role="alert" className="text-bad-fg text-sm">
              {t(mm.test.failed)}
            </p>
          ) : null}
        </form>
        {result ? (
          <section
            aria-label={t(mm.test.results)}
            className="surface-card flex flex-col gap-3 overflow-x-auto p-5"
          >
            <h2 className="text-sm font-semibold">{t(mm.test.results)}</h2>
            {result.no_zone ? (
              <p role="status" className="bg-warn-bg text-warn-fg rounded px-3 py-2 text-sm">
                {t(mm.test.noZone)}
              </p>
            ) : null}
            {result.default_zone_used ? (
              <p className="text-muted-fg text-sm">{t(mm.test.defaultZone)}</p>
            ) : null}
            {!result.no_zone && result.methods.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(mm.test.noMethods)}</p>
            ) : null}
            {packing ? (
              <p className="text-muted-fg text-sm">
                {t(mm.test.packing, {
                  units: packing.unit_count,
                  lines: packing.line_count,
                  grams: format.number(packing.billable_weight_grams),
                  actual: format.number(packing.actual_weight_grams),
                  subtotal: format.money(packing.subtotal, result.currency),
                })}
                {packing.dimensions_unknown ? (
                  <span className="ml-1">{t(mm.test.dimensionsUnknown)}</span>
                ) : null}
              </p>
            ) : null}
            {result.methods.length > 0 ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-fg border-border border-b text-left text-xs">
                    <th className="py-1.5 font-medium">{t(mm.test.method)}</th>
                    <th className="py-1.5 font-medium">{t(mm.test.zone)}</th>
                    <th className="py-1.5 font-medium">{t(mm.test.offered)}</th>
                    <th className="py-1.5 font-medium">{t(mm.test.reason)}</th>
                    <th className="py-1.5 font-medium">{t(mm.test.parcels)}</th>
                    <th className="py-1.5 text-right font-medium">{t(mm.test.price)}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.methods.map((method) => (
                    <tr key={method.method_id} className="border-border border-b align-top">
                      <td className="flex flex-wrap items-baseline gap-1.5 py-1.5">
                        {method.name}
                        <span className="text-muted-fg text-xs">
                          {t(rateLabel(method.rate_type))}
                        </span>
                      </td>
                      <td className="py-1.5">{method.zone_name}</td>
                      <td className="py-1.5">
                        <StatusBadge tone={method.offered ? 'ok' : 'bad'}>
                          {t(method.offered ? mm.test.yes : mm.test.no)}
                        </StatusBadge>
                      </td>
                      <td className="py-1.5">
                        {method.reason_code
                          ? t(mm.test.reasonText[method.reason_code])
                          : method.is_free_by_threshold
                            ? t(mm.test.freeByThreshold)
                            : method.is_estimated_price
                              ? t(mm.test.estimatedPrice)
                              : null}
                      </td>
                      <td className="py-1.5 text-xs">
                        {method.packing && method.packing.error === null ? (
                          <span className="flex flex-col">
                            <span className="num">
                              {t(mm.test.parcelSummary, {
                                count: method.packing.parcel_count,
                                grams: format.number(method.packing.billable_weight_grams),
                              })}
                            </span>
                            <span className="text-muted-fg">
                              {format.list(
                                method.packing.parcels.map(
                                  (parcel) => parcel.package_name ?? t(mm.test.virtualBox),
                                ),
                              )}
                            </span>
                          </span>
                        ) : null}
                      </td>
                      <td className="num py-1.5 text-right">
                        {method.price ? (
                          <span className="flex flex-col items-end">
                            <span>{format.money(method.price.amount, method.price.currency)}</span>
                            {method.original_price ? (
                              <s className="text-muted-fg text-xs">
                                {format.money(
                                  method.original_price.amount,
                                  method.original_price.currency,
                                )}
                              </s>
                            ) : null}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
