import { ATTRIBUTE_DATA_TYPE_VALUES, type AttributeDefinition } from '@commerce/contracts';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select, Textarea } from '../../../shared/ui';
import { customerDataMessages as m } from '../lib/messages';

type DataType = AttributeDefinition['data_type'];

export type AttributeValues = {
  key: string;
  label: string;
  description: string;
  data_type: DataType;
  options: string;
  is_pii: boolean;
  is_writable_from_storefront: boolean;
  is_writable_by_customer: boolean;
};

/** What the form sends to `attribute_definition.create` / `.update` (without the key on update). */
export type AttributePayload = {
  label: string;
  description: string | null;
  data_type: DataType;
  enum_options: { value: string; label: string }[] | null;
  is_pii: boolean;
  is_writable_from_storefront: boolean;
  is_writable_by_customer: boolean;
};

/** `oily: Oily skin` per line → enum options; a line without a colon uses the value as label. */
export function parseOptions(text: string): { value: string; label: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const at = line.indexOf(':');
      if (at < 0) return { value: line, label: line };
      const value = line.slice(0, at).trim();
      const label = line.slice(at + 1).trim();
      return { value, label: label === '' ? value : label };
    });
}

function defaults(attribute?: AttributeDefinition): AttributeValues {
  return {
    key: attribute?.key ?? '',
    label: attribute?.label ?? '',
    description: attribute?.description ?? '',
    data_type: attribute?.data_type ?? 'string',
    options: (attribute?.enum_options ?? [])
      .map((option) => `${option.value}: ${option.label}`)
      .join('\n'),
    is_pii: attribute?.is_pii ?? false,
    is_writable_from_storefront: attribute?.is_writable_from_storefront ?? false,
    is_writable_by_customer: attribute?.is_writable_by_customer ?? false,
  };
}

type Props = {
  attribute?: AttributeDefinition;
  pending: boolean;
  onSubmit: (key: string, payload: AttributePayload) => void;
};

/** F19 §12.19: the create/edit form of a profile attribute, with type-specific fields. */
export function AttributeForm({ attribute, pending, onSubmit }: Props) {
  const t = useT();
  const { control, register, handleSubmit } = useForm<AttributeValues>({
    defaultValues: defaults(attribute),
  });
  const dataType = useWatch({ control, name: 'data_type' });
  const locked = attribute?.is_type_locked ?? false;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        void handleSubmit((values) => {
          onSubmit(values.key.trim(), {
            label: values.label.trim(),
            description: values.description.trim() === '' ? null : values.description.trim(),
            data_type: values.data_type,
            enum_options: values.data_type === 'enum' ? parseOptions(values.options) : null,
            is_pii: values.is_pii,
            is_writable_from_storefront: values.is_writable_from_storefront,
            is_writable_by_customer: values.is_writable_by_customer,
          });
        })(event);
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(m.attributes.form.key)}
        <Input
          className="num"
          required
          pattern="[a-z][a-z0-9_]{0,63}"
          disabled={attribute !== undefined}
          {...register('key')}
        />
        <span className="text-muted-fg text-xs">{t(m.attributes.form.keyHint)}</span>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(m.attributes.form.label)}
        <Input required maxLength={120} {...register('label')} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(m.attributes.form.description)}
        <Textarea maxLength={500} rows={2} {...register('description')} />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        <span id="attribute-type-label">{t(m.attributes.form.type)}</span>
        <Controller
          control={control}
          name="data_type"
          render={({ field }) => (
            <Select
              aria-label={t(m.attributes.form.type)}
              value={field.value}
              disabled={locked}
              onValueChange={(value) => {
                field.onChange(value);
              }}
              options={ATTRIBUTE_DATA_TYPE_VALUES.map((value) => ({
                value,
                label: t(m.attributes.type[value]),
              }))}
            />
          )}
        />
        {locked ? (
          <span className="text-muted-fg text-xs">{t(m.attributes.form.typeLocked)}</span>
        ) : null}
      </div>
      {dataType === 'enum' ? (
        <label className="flex flex-col gap-1 text-sm">
          {t(m.attributes.form.options)}
          <Textarea required rows={4} className="num" {...register('options')} />
          <span className="text-muted-fg text-xs">{t(m.attributes.form.optionsHint)}</span>
        </label>
      ) : null}
      {(
        [
          ['is_pii', m.attributes.form.pii],
          ['is_writable_from_storefront', m.attributes.form.writableStorefront],
          ['is_writable_by_customer', m.attributes.form.writableCustomer],
        ] as const
      ).map(([name, label]) => (
        <label key={name} className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name={name}
            render={({ field }) => (
              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(label)}
        </label>
      ))}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={pending}>
          {t(m.attributes.form.save)}
        </Button>
      </div>
    </form>
  );
}
