import { useId } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Input, Switch, Textarea } from '../../../shared/ui';

type TextProps = { name: string; label: string; multiline?: boolean; required?: boolean };

/** A text input or textarea bound to the form, with its error under it (FE-62). */
export function ZoneTextField({ name, label, multiline = false, required = false }: TextProps) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  const error = fieldState.error?.message;
  const common = {
    id,
    ...field,
    value: typeof field.value === 'string' ? field.value : '',
    disabled: readOnly,
    required,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {multiline ? <Textarea rows={3} {...common} /> : <Input {...common} />}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A labelled switch bound to a boolean form value. */
export function ZoneSwitchField({ name, label }: { name: string; label: string }) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          checked={field.value === true}
          disabled={readOnly}
          onCheckedChange={field.onChange}
        />
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
      </div>
      {fieldState.error?.message ? (
        <p role="alert" className="text-bad-fg text-xs">
          {fieldState.error.message}
        </p>
      ) : null}
    </div>
  );
}
