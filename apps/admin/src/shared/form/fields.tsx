import { useId, type ChangeEvent, type ReactNode } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../access';
import { Input, Select, Switch, Textarea, type SelectOption } from '../ui';

type Base = { name: string; label: string; hint?: ReactNode; disabled?: boolean };

function Frame({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

export function TextField({
  name,
  label,
  hint,
  disabled = false,
  multiline = false,
  mono = false,
  autoFocus = false,
  onEdited,
}: Base & {
  multiline?: boolean;
  mono?: boolean;
  /** The first field of a create page. */
  autoFocus?: boolean;
  /** After the user changed the text: for a field derived from this one. */
  onEdited?: (next: string, previous: string) => void;
}) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  const common = {
    id,
    ...field,
    value: typeof field.value === 'string' ? field.value : '',
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const previous = typeof field.value === 'string' ? field.value : '';
      field.onChange(event);
      onEdited?.(event.target.value, previous);
    },
    disabled: disabled || readOnly,
    'aria-invalid': fieldState.error ? true : undefined,
  };
  return (
    <Frame id={id} label={label} hint={hint} error={fieldState.error?.message}>
      {multiline ? (
        <Textarea rows={3} {...common} />
      ) : (
        <Input
          className={mono ? 'font-mono' : undefined}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: only the first field of a create page asks for it
          autoFocus={autoFocus}
          {...common}
        />
      )}
    </Frame>
  );
}

export function SwitchField({ name, label, hint, disabled = false }: Base) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          checked={field.value === true}
          disabled={disabled || readOnly}
          onCheckedChange={field.onChange}
        />
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
      </div>
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

export function SelectField({
  name,
  label,
  hint,
  disabled = false,
  options,
  onSelected,
}: Base & {
  options: readonly SelectOption[];
  /** After the user picked: for fields that depend on this one. */
  onSelected?: (next: string) => void;
}) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  return (
    <Frame id={id} label={label} hint={hint} error={fieldState.error?.message}>
      <Select
        id={id}
        value={typeof field.value === 'string' ? field.value : ''}
        onValueChange={(next) => {
          field.onChange(next);
          onSelected?.(next);
        }}
        invalid={fieldState.error !== undefined}
        options={options}
        disabled={disabled || readOnly}
      />
    </Frame>
  );
}
