import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, Switch, Textarea } from '../../../shared/ui';
import type { ConnectionFormValues } from '../lib/form-values';
import { integrationsMessages as m } from '../lib/messages';
import type { SchemaField } from '../lib/schema-fields';

type Props = {
  fields: readonly SchemaField[];
  form: UseFormReturn<ConnectionFormValues>;
  idPrefix: string;
  disabled?: boolean;
  /** Credential hints of an existing connection: shown next to a secret field that may stay empty. */
  hints?: Record<string, unknown>;
};

function SecretInput({
  id,
  label,
  invalid,
  disabled,
  placeholder,
  value,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  invalid: boolean;
  disabled: boolean;
  placeholder: string | undefined;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const t = useT();
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-center gap-1.5">
      <Input
        id={id}
        type={shown ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        {...(placeholder === undefined ? {} : { placeholder })}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onBlur={onBlur}
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label={t(shown ? m.actions.hideSecret : m.actions.showSecret, { field: label })}
        onClick={() => {
          setShown(!shown);
        }}
      >
        {shown ? (
          <EyeOff aria-hidden="true" className="size-4" />
        ) : (
          <Eye aria-hidden="true" className="size-4" />
        )}
      </Button>
    </div>
  );
}

/** The inputs of a schema-generated form (credentials or settings), bound to `fields.<name>`. */
export function SchemaFields({ fields, form, idPrefix, disabled = false, hints = {} }: Props) {
  const t = useT();
  return (
    <>
      {fields.map((field) => {
        const id = `${idPrefix}-${field.name}`;
        const error = form.formState.errors.fields?.[field.name]?.message;
        const hint = hints[field.name];
        return (
          <div key={field.name} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-sm font-medium">
              {field.label}
            </label>
            <Controller
              control={form.control}
              name={`fields.${field.name}`}
              render={({ field: control }) => {
                const value = control.value;
                switch (field.kind) {
                  case 'secret':
                    return (
                      <SecretInput
                        id={id}
                        label={field.label}
                        invalid={error !== undefined}
                        disabled={disabled}
                        placeholder={typeof hint === 'string' ? t(m.form.leaveEmpty) : undefined}
                        value={typeof value === 'string' ? value : ''}
                        onChange={control.onChange}
                        onBlur={control.onBlur}
                      />
                    );
                  case 'select':
                    return (
                      <Select
                        id={id}
                        value={typeof value === 'string' ? value : ''}
                        onValueChange={control.onChange}
                        onBlur={control.onBlur}
                        disabled={disabled}
                        invalid={error !== undefined}
                        placeholder={t(m.form.selectPlaceholder)}
                        options={field.options.map((option) => ({ value: option, label: option }))}
                      />
                    );
                  case 'switch':
                    return (
                      <Switch
                        id={id}
                        checked={value === true}
                        disabled={disabled}
                        onCheckedChange={control.onChange}
                      />
                    );
                  case 'textarea':
                    return (
                      <Textarea
                        id={id}
                        value={typeof value === 'string' ? value : ''}
                        disabled={disabled}
                        onChange={(event) => {
                          control.onChange(event.target.value);
                        }}
                        onBlur={control.onBlur}
                      />
                    );
                  case 'number':
                  case 'text':
                    return (
                      <Input
                        id={id}
                        type={field.kind === 'number' ? 'number' : 'text'}
                        value={typeof value === 'string' ? value : ''}
                        disabled={disabled}
                        aria-invalid={error !== undefined || undefined}
                        onChange={(event) => {
                          control.onChange(event.target.value);
                        }}
                        onBlur={control.onBlur}
                      />
                    );
                }
              }}
            />
            {field.description ? (
              <p className="text-muted-fg text-xs">
                {field.description}
                {field.helpUrl ? (
                  <a
                    href={field.helpUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-1 underline underline-offset-2"
                  >
                    {t(m.form.help)}
                  </a>
                ) : null}
              </p>
            ) : null}
            {typeof hint === 'string' && field.kind === 'secret' ? (
              <p className="text-muted-fg num text-xs">{t(m.form.secretHint, { hint })}</p>
            ) : null}
            {error ? (
              <p role="alert" className="text-bad-fg text-xs">
                {error}
              </p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
