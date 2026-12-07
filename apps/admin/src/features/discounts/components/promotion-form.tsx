import { PROMOTION_TYPES } from '@commerce/contracts';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select } from '../../../shared/ui';
import { discountsMessages as m } from '../lib/messages';

export type PromotionValues = {
  name: string;
  type: (typeof PROMOTION_TYPES)[number];
  priority: number;
  starts_at: string;
  ends_at: string;
  external_reference: string;
  storefront_label: string;
  show_on_storefront: boolean;
};

export type PromotionPayload = {
  name: string;
  type: PromotionValues['type'];
  priority: number;
  starts_at: string | null;
  ends_at: string | null;
  external_reference: string | null;
  storefront_label: string | null;
  show_on_storefront: boolean;
};

type Props = {
  initial?: Partial<PromotionPayload> | undefined;
  /** Edits keep the type once the promotion has been activated. */
  typeLocked?: boolean;
  readOnly?: boolean;
  onSubmit: (payload: PromotionPayload) => Promise<void>;
};

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const instant = (value: string) => {
  const text = value.trim();
  return text === '' ? null : new Date(text).toISOString();
};

/** The create and edit form of a promotion (F13 §12.2 general card); rules are edited through the API for now. */
export function PromotionForm({ initial, typeLocked = false, readOnly = false, onSubmit }: Props) {
  const t = useT();
  const { register, handleSubmit, formState, control } = useForm<PromotionValues>({
    defaultValues: {
      name: initial?.name ?? '',
      type: initial?.type ?? 'catalogue',
      priority: initial?.priority ?? 0,
      starts_at: initial?.starts_at ?? '',
      ends_at: initial?.ends_at ?? '',
      external_reference: initial?.external_reference ?? '',
      storefront_label: initial?.storefront_label ?? '',
      show_on_storefront: initial?.show_on_storefront ?? true,
    },
  });

  const submit = handleSubmit(async (values) => {
    await onSubmit({
      name: values.name.trim(),
      type: values.type,
      priority: values.priority,
      starts_at: instant(values.starts_at),
      ends_at: instant(values.ends_at),
      external_reference: orNull(values.external_reference),
      storefront_label: orNull(values.storefront_label),
      show_on_storefront: values.show_on_storefront,
    });
  });

  const text = (id: keyof PromotionValues, label: string, rules = {}) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`promotion-${id}`} className="text-sm font-medium">
        {label}
      </label>
      <Input id={`promotion-${id}`} disabled={readOnly} {...register(id as 'name', rules)} />
      {formState.errors[id] ? (
        <p role="alert" className="text-bad-fg text-xs">
          {(formState.errors[id] as { message?: string }).message}
        </p>
      ) : null}
    </div>
  );

  return (
    <form
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {text('name', t(m.form.name), { required: t(m.form.nameRequired) })}
      <div className="flex flex-col gap-1">
        <label htmlFor="promotion-type" className="text-sm font-medium">
          {t(m.form.type)}
        </label>
        <Controller
          control={control}
          name="type"
          render={({ field }) => (
            <Select
              id="promotion-type"
              disabled={readOnly || typeLocked}
              value={field.value}
              onValueChange={field.onChange}
              options={PROMOTION_TYPES.map((type) => ({ value: type, label: t(m.types[type]) }))}
            />
          )}
        />
      </div>
      <div className="grid grid-cols-3 gap-4">
        {text('priority', t(m.form.priority), { valueAsNumber: true })}
        {text('starts_at', t(m.form.startsAt))}
        {text('ends_at', t(m.form.endsAt))}
      </div>
      {text('external_reference', t(m.form.externalReference))}
      {text('storefront_label', t(m.form.storefrontLabel))}
      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={control}
          name="show_on_storefront"
          render={({ field }) => (
            <Checkbox checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          )}
        />
        {t(m.form.showOnStorefront)}
      </label>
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
