import { X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select } from '../../../shared/ui';
import { searchMessages as m } from '../lib/messages';

type TermsInputProps = {
  label: string;
  /** Show the label above the chips (when no surrounding `Labeled` names the box). */
  showLabel?: boolean;
  value: readonly string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  id?: string;
};

/** Chips of free-text terms: Enter or comma adds the typed term, Backspace on an empty box removes the last. */
export function TermsInput({
  label,
  showLabel = false,
  value,
  onChange,
  disabled = false,
  id,
}: TermsInputProps) {
  const t = useT();
  const [text, setText] = useState('');

  function add(raw: string) {
    const terms = raw
      .split(',')
      .map((term) => term.trim())
      .filter((term) => term !== '' && !value.includes(term));
    if (terms.length > 0) onChange([...value, ...terms]);
    setText('');
  }

  return (
    <div className="flex flex-col gap-1">
      {showLabel ? <span className="text-sm font-medium">{label}</span> : null}
      {value.length > 0 ? (
        <ul aria-label={label} className="flex flex-wrap gap-1">
          {value.map((term) => (
            <li
              key={term}
              className="bg-subtle border-border inline-flex items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-xs"
            >
              {term}
              {disabled ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1"
                  aria-label={t(m.common.removeTerm, { term })}
                  onClick={() => {
                    onChange(value.filter((other) => other !== term));
                  }}
                >
                  <X aria-hidden="true" className="size-3" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {disabled ? null : (
        <Input
          id={id}
          aria-label={label}
          value={text}
          placeholder={t(m.common.termsHint)}
          onChange={(event) => {
            const next = event.target.value;
            if (next.endsWith(',')) add(next);
            else setText(next);
          }}
          onBlur={() => {
            if (text.trim() !== '') add(text);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add(text);
            } else if (event.key === 'Backspace' && text === '' && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
        />
      )}
    </div>
  );
}

type NumberInputProps = {
  id?: string;
  label?: string;
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  className?: string;
};

/**
 * A decimal text box: the typed text stays as typed ("0." while typing 0.5) and the number goes to
 * the form; an empty box is null. Remount it (`key`) to show a value set from outside.
 */
export function NumberInput({ id, label, value, onChange, disabled, className }: NumberInputProps) {
  const [text, setText] = useState(value === null || value === undefined ? '' : String(value));
  return (
    <Input
      id={id}
      aria-label={label}
      inputMode="decimal"
      className={className ?? 'num'}
      disabled={disabled}
      value={text}
      onChange={(event) => {
        const next = event.target.value.replace(',', '.');
        setText(next);
        const trimmed = next.trim();
        if (trimmed === '') onChange(null);
        else if (!Number.isNaN(Number(trimmed))) onChange(Number(trimmed));
      }}
    />
  );
}

/** A label stacked over its control. */
export function Labeled({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

/** A number bound to the surrounding form by path. */
export function NumberField({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <Labeled id={id} label={label} hint={hint}>
      <NumberInput
        id={id}
        value={field.value as number | null}
        onChange={field.onChange}
        disabled={readOnly}
      />
    </Labeled>
  );
}

/** Free-text chips bound to the surrounding form by path. */
export function TermsField({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <Labeled id={id} label={label} hint={hint}>
      <TermsInput
        id={id}
        label={label}
        value={(field.value as string[] | undefined) ?? []}
        onChange={field.onChange}
        disabled={readOnly}
      />
    </Labeled>
  );
}

type CheckboxGroupProps = {
  label: string;
  options: readonly { value: string; label: string }[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
};

/** Several checkboxes writing one list, in the order of `options`. */
export function CheckboxGroup({ label, options, value, onChange, disabled }: CheckboxGroupProps) {
  return (
    <fieldset className="flex flex-col gap-1 text-sm">
      <legend className="mb-1 font-medium">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((option) => (
          <label key={option.value} className="flex items-center gap-2">
            <Checkbox
              disabled={disabled}
              checked={value.includes(option.value)}
              onCheckedChange={(checked) => {
                const next = checked
                  ? [...value, option.value]
                  : value.filter((item) => item !== option.value);
                onChange(options.map((item) => item.value).filter((item) => next.includes(item)));
              }}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A checkbox group bound to the surrounding form by path. */
export function CheckboxGroupField({
  name,
  label,
  options,
}: {
  name: string;
  label: string;
  options: readonly { value: string; label: string }[];
}) {
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <CheckboxGroup
      label={label}
      options={options}
      value={(field.value as string[] | undefined) ?? []}
      onChange={field.onChange}
      disabled={readOnly}
    />
  );
}

/** A select of whole numbers bound to the surrounding form by path. */
export function NumberSelectField({
  name,
  label,
  options,
}: {
  name: string;
  label: string;
  options: readonly number[];
}) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name, control });
  return (
    <Labeled id={id} label={label}>
      <Select
        id={id}
        disabled={readOnly}
        value={String(field.value)}
        onValueChange={(value) => {
          field.onChange(Number(value));
        }}
        options={options.map((value) => ({ value: String(value), label: String(value) }))}
      />
    </Labeled>
  );
}
