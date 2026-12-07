import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Input } from '../../../shared/ui';
import { applyApiErrors } from '../lib/api-errors';
import { EMPTY_CERTIFICATE, type ConnectionFormValues } from '../lib/form-values';
import { integrationsMessages as m } from '../lib/messages';
import { initialValues, toPayload, validateFields, type SchemaField } from '../lib/schema-fields';
import { SchemaFields } from './schema-fields';

type Props = {
  fields: readonly SchemaField[];
  settings: Record<string, unknown>;
  /** Set to show and save the name (the detail page); the wizard names the connection earlier. */
  name?: string;
  idPrefix: string;
  submitLabel: MessageDescriptor;
  disabled?: boolean;
  secondary?: ReactNode;
  onSubmit: (value: { name: string; settings: Record<string, unknown> }) => Promise<void>;
};

/** The settings form of a connection, generated from `settings_schema` (F24 §12.2 step 3, §12.4 tab 2). */
export function SettingsForm({
  fields,
  settings,
  name,
  idPrefix,
  submitLabel,
  disabled = false,
  secondary,
  onSubmit,
}: Props) {
  const t = useT();
  const form = useForm<ConnectionFormValues>({
    defaultValues: {
      name: name ?? '',
      mode: 'test',
      fields: initialValues(fields, settings),
      certificate: EMPTY_CERTIFICATE,
    },
  });
  const [problem, setProblem] = useState<string | null>(null);

  const submit = form.handleSubmit(async (values) => {
    setProblem(null);
    form.clearErrors();
    const problems = validateFields(fields, values.fields);
    for (const item of problems) {
      const label = fields.find((field) => field.name === item.name)?.label ?? item.name;
      form.setError(`fields.${item.name}`, {
        message: t(item.problem === 'required' ? m.form.required : m.form.invalidNumber, {
          field: label,
        }),
      });
    }
    if (problems.length > 0) return;
    try {
      await onSubmit({ name: values.name.trim(), settings: toPayload(fields, values.fields) });
    } catch (error) {
      const rest = applyApiErrors(error, form, 'settings', new Set(fields.map((f) => f.name)));
      setProblem(rest === '' ? t(m.failed) : rest);
    }
  });

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {name === undefined ? null : (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-name`} className="text-sm font-medium">
            {t(m.detail.name)}
          </label>
          <Input
            id={`${idPrefix}-name`}
            disabled={disabled}
            aria-invalid={form.formState.errors.name ? true : undefined}
            {...form.register('name', { required: true })}
          />
          {form.formState.errors.name?.message ? (
            <p role="alert" className="text-bad-fg text-xs">
              {form.formState.errors.name.message}
            </p>
          ) : null}
        </div>
      )}
      {fields.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.detail.noSettings)}</p>
      ) : (
        <SchemaFields fields={fields} form={form} idPrefix={idPrefix} disabled={disabled} />
      )}
      <div className="flex items-center gap-2">
        {disabled ? null : (
          <Button type="submit" variant="primary" disabled={form.formState.isSubmitting}>
            {t(submitLabel)}
          </Button>
        )}
        {secondary}
      </div>
    </form>
  );
}
