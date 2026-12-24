import { useFormat, useT } from '../i18n';
import { UnitInput } from '../ui';
import { settingsLayoutMessages as m } from './messages';
import { SettingsField } from './settings-field';

/** Whether typed text is a whole number inside the range; the rule behind `SettingsNumber`. */
export function inRange(text: string, min: number, max: number): boolean {
  const value = Number(text);
  return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max;
}

type SettingsNumberProps = {
  id: string;
  label: string;
  help?: string;
  /** Written inside the field: "days". */
  unit?: string;
  min: number;
  max: number;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  /** The value was refused here; the text names the range. */
  invalid?: boolean;
  className?: string;
};

/** A whole-number setting with its unit in the field and its range in the help. */
export function SettingsNumber({
  id,
  label,
  help,
  unit = '',
  min,
  max,
  value,
  onChange,
  onBlur,
  disabled = false,
  invalid = false,
  className,
}: SettingsNumberProps) {
  const t = useT();
  const format = useFormat();
  const limits = { min: format.number(min), max: format.number(max) };
  return (
    <SettingsField
      id={id}
      label={label}
      help={[help, t(m.range, limits)].filter(Boolean).join(' ')}
      error={invalid ? t(m.outOfRange, limits) : undefined}
      {...(className === undefined ? {} : { className })}
    >
      {(control) => (
        <UnitInput
          {...control}
          type="number"
          min={min}
          max={max}
          unit={unit}
          disabled={disabled}
          value={value}
          onBlur={onBlur}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
    </SettingsField>
  );
}
