import { useId, type ReactNode } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../../shared/access';
import { useT } from '../../../../shared/i18n';
import { Checkbox, DatePicker, Input, Select, Textarea, cn } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';

type FieldProps = {
  /** The form path, e.g. `seo.title` or `variant.sku`. */
  name: string;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
};

function FieldFrame({
  id,
  label,
  hint,
  error,
  counter,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error: string | undefined;
  counter?: ReactNode;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      <div className="flex gap-3 text-xs">
        <div className="flex-1">
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-bad-fg">
              {error}
            </p>
          ) : null}
          {hint ? (
            <p id={`${id}-hint`} className="text-muted-fg">
              {hint}
            </p>
          ) : null}
        </div>
        {counter}
      </div>
    </div>
  );
}

function Counter({ length, max, warnAt }: { length: number; max: number; warnAt: number }) {
  const t = useT();
  return (
    <span
      className={cn('num', length > warnAt ? 'text-warn-fg' : 'text-muted-fg')}
      title={length > warnAt ? t(m.fields.counterWarning) : undefined}
    >
      {t(m.fields.counter, { count: length, max })}
    </span>
  );
}

type TextFieldProps = FieldProps & {
  max?: number;
  warnAt?: number;
  placeholder?: string;
  inputMode?: 'text' | 'decimal' | 'numeric' | 'url';
  mono?: boolean;
  multiline?: boolean;
  type?: 'text' | 'date';
};

/** A text input or textarea bound to the form (FE-62). The counter shows from 80 % of `max`. */
export function TextField({
  name,
  label,
  hint,
  disabled = false,
  className,
  max,
  warnAt,
  placeholder,
  inputMode,
  mono = false,
  multiline = false,
  type = 'text',
}: TextFieldProps) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  const value = typeof field.value === 'string' ? field.value : '';
  const error = fieldState.error?.message;
  const common = {
    id,
    ...field,
    value,
    disabled: disabled || readOnly,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined,
    placeholder,
  };
  return (
    <FieldFrame
      id={id}
      label={label}
      hint={hint}
      error={error}
      className={className}
      counter={
        max !== undefined && value.length >= max * 0.8 ? (
          <Counter length={value.length} max={max} warnAt={warnAt ?? max} />
        ) : null
      }
    >
      {multiline ? (
        <Textarea rows={3} {...common} />
      ) : type === 'date' ? (
        <DatePicker
          id={id}
          value={value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          disabled={common.disabled}
          aria-invalid={error ? true : undefined}
          {...(placeholder === undefined ? {} : { placeholder })}
        />
      ) : (
        <Input type={type} inputMode={inputMode} className={cn(mono && 'num')} {...common} />
      )}
    </FieldFrame>
  );
}

/** A labelled checkbox bound to a boolean form value. */
export function CheckboxField({ name, label, hint, disabled = false, className }: FieldProps) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          id={id}
          checked={field.value === true}
          disabled={disabled || readOnly}
          onCheckedChange={field.onChange}
          onBlur={field.onBlur}
        />
        {label}
      </label>
      {hint ? <p className="text-muted-fg ml-6 text-xs">{hint}</p> : null}
    </div>
  );
}

/** A select bound to the form: the options are the contract's values. */
export function SelectField({
  name,
  label,
  disabled = false,
  className,
  options,
}: FieldProps & { options: readonly { value: string; label: string }[] }) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <FieldFrame id={id} label={label} error={undefined} className={className}>
      <Select
        id={id}
        name={field.name}
        value={typeof field.value === 'string' ? field.value : ''}
        onValueChange={field.onChange}
        options={options}
        disabled={disabled || readOnly}
      />
    </FieldFrame>
  );
}
