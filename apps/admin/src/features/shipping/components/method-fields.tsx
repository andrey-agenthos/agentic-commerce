import { useId } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { cn, Input, Select, Textarea, type SelectOption } from '../../../shared/ui';

type InputProps = {
  name: string;
  label: string;
  /** The label stays for assistive technology only (a grid cell). */
  hideLabel?: boolean;
  hint?: string;
  multiline?: boolean;
  className?: string;
};

/** A text input bound to a form path, with its error under it (FE-62). */
export function MethodInput({
  name,
  label,
  hideLabel = false,
  hint,
  multiline = false,
  className,
}: InputProps) {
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
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  };
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-medium'}>
        {label}
      </label>
      {multiline ? <Textarea rows={3} {...common} /> : <Input {...common} />}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type SelectProps = {
  name: string;
  label: string;
  options: readonly SelectOption[];
  disabled?: boolean;
  hint?: string;
  hideLabel?: boolean;
};

/** A Radix select bound to a form path. */
export function MethodSelect({
  name,
  label,
  options,
  disabled = false,
  hint,
  hideLabel = false,
}: SelectProps) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-medium'}>
        {label}
      </label>
      <Select
        id={id}
        value={typeof field.value === 'string' ? field.value : ''}
        onValueChange={field.onChange}
        onBlur={field.onBlur}
        options={options}
        disabled={readOnly || disabled}
        invalid={fieldState.error !== undefined}
      />
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
      {fieldState.error?.message ? (
        <p role="alert" className="text-bad-fg text-xs">
          {fieldState.error.message}
        </p>
      ) : null}
    </div>
  );
}
