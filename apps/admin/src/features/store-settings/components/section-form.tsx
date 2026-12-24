import { callOperation, ApiRequestError } from '@commerce/api-client';
import {
  storeSettingsPreviewNumber,
  storeSettingsUpdate,
  type StoreSettings,
} from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import {
  useController,
  useForm,
  useWatch,
  type Control,
  type FieldValues,
  type Resolver,
  type UseFormSetError,
} from 'react-hook-form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Input, Select, Textarea } from '../../../shared/ui';
import { storeSettingsQuery } from '../api/queries';
import { toFormValues, toPayload, type FieldDef } from '../lib/fields';
import { settingsMessages } from '../lib/messages';
import type { SectionDef } from '../lib/sections';

export type FieldGroup = {
  heading?: MessageDescriptor;
  fields: readonly FieldDef[];
  /** Rendered under the group's fields (the number preview). */
  footer?: (context: { control: Control; environmentId: string }) => ReactNode;
};

type SectionFormProps = {
  def: SectionDef;
  groups: readonly FieldGroup[];
  settings: StoreSettings;
  environmentId: string;
  canWrite: boolean;
};

function FieldRow({
  field,
  control,
  error,
  disabled,
}: {
  field: FieldDef;
  control: Control;
  error: string | undefined;
  disabled: boolean;
}) {
  const t = useT();
  const id = `settings-${field.name}`;
  const { field: bound } = useController({ control, name: field.name });
  const raw: unknown = bound.value;
  const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  const common = {
    id,
    disabled,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
    className: 'max-w-md',
    name: bound.name,
    value,
    onBlur: bound.onBlur,
  };
  const onChange = (event: { target: { value: string } }) => {
    bound.onChange(event.target.value);
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t(field.label)}
      </label>
      {field.kind === 'textarea' ? <Textarea rows={3} {...common} onChange={onChange} /> : null}
      {field.kind === 'select' ? (
        <Select
          id={id}
          disabled={disabled}
          invalid={Boolean(error)}
          className="max-w-md"
          value={value}
          onValueChange={bound.onChange}
          options={(field.options ?? []).map((option) => ({
            value: option.value,
            label: option.label ? t(option.label) : option.value,
          }))}
        />
      ) : null}
      {field.kind === 'text' || field.kind === 'color' ? (
        <Input type="text" {...common} onChange={onChange} />
      ) : null}
      {field.kind === 'number' ? <Input type="number" {...common} onChange={onChange} /> : null}
      {field.hint ? <p className="text-muted-fg text-xs">{t(field.hint)}</p> : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Puts the API's field errors on the fields (FE-63); anything else becomes a root error. */
function applyApiErrors(
  error: unknown,
  fields: readonly FieldDef[],
  setError: UseFormSetError<FieldValues>,
): MessageDescriptor | null {
  if (!(error instanceof ApiRequestError)) return settingsMessages.actions.failed;
  if (error.code === 'CONFLICT') return settingsMessages.actions.conflict;
  let placed = false;
  for (const item of error.body?.errors ?? []) {
    const known = fields.some((field) => field.name === item.field);
    if (item.field && known) {
      setError(item.field, { type: 'server', message: item.message });
      placed = true;
    }
  }
  return placed ? null : settingsMessages.actions.failed;
}

export function SectionForm({ def, groups, settings, environmentId, canWrite }: SectionFormProps) {
  const t = useT();
  const router = useRouter();
  const { api } = router.options.context;
  const queryClient = useQueryClient();
  const [rootError, setRootError] = useState<MessageDescriptor | null>(null);
  const [saved, setSaved] = useState(false);

  const keys = Object.fromEntries(
    def.fields.map((field) => [field.name.split('.')[0] as string, true as const]),
  );
  const schema = storeSettingsUpdate.input.pick(keys as never);
  const toInput = (values: unknown) => {
    const payload = toPayload(def.fields, values);
    return def.finalize ? def.finalize(payload, settings) : payload;
  };
  const resolver: Resolver = (values, context, options) =>
    (zodResolver(schema as never) as unknown as Resolver)(toInput(values), context, options);

  const {
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm({
    defaultValues: toFormValues(def.fields, settings),
    resolver,
  });

  const save = useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      callOperation({ ...api, environmentId }, storeSettingsUpdate, {
        ...input,
        expected_version: settings.version,
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(storeSettingsQuery(api, environmentId).queryKey, data);
      reset(toFormValues(def.fields, data));
      setRootError(null);
      setSaved(true);
    },
    onError: (error) => {
      setSaved(false);
      setRootError(applyApiErrors(error, def.fields, setError));
    },
  });

  const errorOf = (name: string): string | undefined => {
    let current: unknown = errors;
    for (const key of name.split('.')) {
      if (typeof current !== 'object' || current === null) return undefined;
      current = (current as Record<string, unknown>)[key];
    }
    const message = (current as { message?: unknown } | undefined)?.message;
    return typeof message === 'string' ? message : undefined;
  };

  return (
    <form
      className="flex max-w-3xl flex-col gap-4 p-6"
      noValidate
      onSubmit={(event) => {
        setSaved(false);
        void handleSubmit((values) => save.mutateAsync(values).catch(() => undefined))(event);
      }}
    >
      {groups.map((group, index) => (
        <fieldset
          key={group.heading?.key ?? index}
          className="surface-card flex min-w-0 flex-col gap-3 p-5"
        >
          {group.heading ? (
            <legend className="float-left mb-1 text-sm font-semibold">{t(group.heading)}</legend>
          ) : null}
          {group.fields.map((field) => (
            <FieldRow
              key={field.name}
              field={field}
              control={control}
              error={errorOf(field.name)}
              disabled={!canWrite}
            />
          ))}
          {group.footer?.({ control, environmentId })}
        </fieldset>
      ))}
      {!canWrite ? (
        <p className="text-muted-fg text-sm">{t(settingsMessages.actions.readOnly)}</p>
      ) : null}
      {rootError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(rootError)}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-ok-fg text-sm">
          {t(settingsMessages.actions.saved)}
        </p>
      ) : null}
      {canWrite ? (
        <div>
          <button
            type="submit"
            disabled={save.isPending || !isDirty}
            className="bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium disabled:opacity-60"
          >
            {t(save.isPending ? settingsMessages.actions.saving : settingsMessages.actions.save)}
          </button>
        </div>
      ) : null}
    </form>
  );
}

/** `store_settings.preview_number` for the format typed in the form (F05 §9.1). */
export function NumberPreview({
  kind,
  control,
  environmentId,
}: {
  kind: (typeof storeSettingsPreviewNumber)['input']['shape']['kind']['options'][number];
  control: Control;
  environmentId: string;
}) {
  const t = useT();
  const router = useRouter();
  const { api } = router.options.context;
  const format = useWatch({ control, name: `number_formats.${kind}.format` }) as unknown;
  const preview = useMutation({
    mutationFn: () =>
      callOperation({ ...api, environmentId }, storeSettingsPreviewNumber, {
        kind,
        ...(typeof format === 'string' && format !== '' ? { format } : {}),
      }),
  });
  return (
    <div className="flex items-center gap-3 text-sm">
      <button
        type="button"
        className="border-border rounded border px-2 py-1"
        onClick={() => {
          preview.mutate();
        }}
      >
        {t(settingsMessages.actions.preview)}
      </button>
      {preview.data ? (
        <span role="status">
          {t(settingsMessages.hints.previewExample, { example: preview.data.example })}
        </span>
      ) : null}
      {preview.error instanceof ApiRequestError ? (
        <span role="alert" className="text-bad-fg">
          {preview.error.message}
        </span>
      ) : null}
    </div>
  );
}
