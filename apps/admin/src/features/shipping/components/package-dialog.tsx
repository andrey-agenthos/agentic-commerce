import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  PACKAGE_TYPES,
  shippingPackageCreate,
  shippingPackageUpdate,
  type ShippingPackage,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { useEnvironment } from '../hooks/use-environment';
import { valuesToPayload, type PackageValues } from '../lib/package-form';
import { packageMessages as m } from '../lib/package-messages';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The package to edit, or null to create one from `initial`. */
  editing: ShippingPackage | null;
  initial: PackageValues;
};

const SIDES = [
  ['l', 'length'],
  ['w', 'width'],
  ['h', 'height'],
] as const;

/** Create/Edit package modal of F17 §12.6 (fields of §5.11). */
export function PackageDialog({ open, onOpenChange, editing, initial }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const { client } = useEnvironment();
  const { register, handleSubmit, control, setError, formState } = useForm<PackageValues>({
    defaultValues: initial,
  });
  const [problem, setProblem] = useState<string | null>(null);

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    const checked = valuesToPayload(values);
    if (!checked.ok) {
      for (const issue of checked.issues) {
        setError(issue.field, { message: t(issue.message) });
      }
      return;
    }
    try {
      if (editing) {
        await callOperation(client, shippingPackageUpdate, {
          id: editing.id,
          expected_version: editing.version,
          ...checked.payload,
        });
      } else {
        await callOperation(client, shippingPackageCreate, checked.payload);
      }
      await queryClient.invalidateQueries({ queryKey: ['shipping_package.list'] });
      onOpenChange(false);
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : String(error));
    }
  });

  const error = (field: keyof PackageValues) =>
    formState.errors[field]?.message ? (
      <p role="alert" className="text-bad-fg text-xs">
        {formState.errors[field].message}
      </p>
    ) : null;

  const sides = (prefix: 'inner' | 'outer') => (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">
        {t(prefix === 'inner' ? m.form.inner : m.form.outer)}
      </legend>
      <div className="grid grid-cols-3 gap-2">
        {SIDES.map(([suffix, label]) => {
          const id = `package-${prefix}-${suffix}`;
          return (
            <label key={suffix} htmlFor={id} className="flex flex-col gap-1 text-xs">
              <span className="text-muted-fg">{t(m.form[label])}</span>
              <Input
                id={id}
                inputMode="decimal"
                className="num"
                {...register(`${prefix}_${suffix}`)}
              />
            </label>
          );
        })}
      </div>
      {prefix === 'outer' ? <p className="text-muted-fg text-xs">{t(m.form.outerHelp)}</p> : null}
      {error(`${prefix}_l`) ?? error(`${prefix}_w`) ?? error(`${prefix}_h`)}
    </fieldset>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(editing ? m.form.editTitle : m.form.createTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.form.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={formState.isSubmitting}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.form.save)}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div className="grid grid-cols-[2fr_1fr] gap-3">
          <label htmlFor="package-name" className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.form.name)}</span>
            <Input id="package-name" maxLength={100} {...register('name')} />
            {error('name')}
          </label>
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.form.type)}</span>
            <Controller
              control={control}
              name="type"
              render={({ field }) => (
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  aria-label={t(m.form.type)}
                  options={PACKAGE_TYPES.map((type) => ({ value: type, label: t(m.types[type]) }))}
                />
              )}
            />
          </div>
        </div>
        {sides('inner')}
        {sides('outer')}
        <div className="grid grid-cols-3 gap-3">
          <label htmlFor="package-tare" className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.form.tare)}</span>
            <Input id="package-tare" inputMode="decimal" className="num" {...register('tare')} />
            {error('tare')}
          </label>
          <label htmlFor="package-max" className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.form.maxWeight)}</span>
            <Input
              id="package-max"
              inputMode="decimal"
              className="num"
              {...register('max_weight')}
            />
            {error('max_weight')}
          </label>
          <label htmlFor="package-sort" className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.form.sort)}</span>
            <Input id="package-sort" inputMode="numeric" className="num" {...register('sort')} />
          </label>
        </div>
        <label htmlFor="package-codes" className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(m.form.codes)}</span>
          <Textarea id="package-codes" rows={2} {...register('codes')} />
          <span className="text-muted-fg text-xs">{t(m.form.codesHelp)}</span>
          {error('codes')}
        </label>
        <div className="flex gap-6 text-sm">
          <Controller
            control={control}
            name="is_default"
            render={({ field }) => (
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={field.value}
                  onCheckedChange={(checked) => {
                    field.onChange(checked);
                  }}
                />
                {t(m.form.isDefault)}
              </label>
            )}
          />
          <Controller
            control={control}
            name="is_active"
            render={({ field }) => (
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={field.value}
                  onCheckedChange={(checked) => {
                    field.onChange(checked);
                  }}
                />
                {t(m.form.active)}
              </label>
            )}
          />
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
