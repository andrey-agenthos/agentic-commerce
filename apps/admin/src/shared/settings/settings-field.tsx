import type { ReactNode } from 'react';
import { cn, Switch } from '../ui';

/** What the control inside a `SettingsField` spreads, so label, help and error are tied to it. */
export type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

type SettingsFieldProps = {
  id: string;
  label: string;
  /** What the setting does, where the value shows up, or the accepted range. */
  help?: ReactNode;
  error?: string | undefined;
  className?: string;
  /** For a control whose row already names it on screen. */
  hideLabel?: boolean;
  children: (control: FieldControlProps) => ReactNode;
};

/** A label, the control, the error when there is one, and a line of help. */
export function SettingsField({
  id,
  label,
  help,
  error,
  className,
  hideLabel = false,
  children,
}: SettingsFieldProps) {
  const described = [
    ...(error === undefined ? [] : [`${id}-error`]),
    ...(help === undefined ? [] : [`${id}-help`]),
  ].join(' ');
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-medium'}>
        {label}
      </label>
      {children({
        id,
        ...(described === '' ? {} : { 'aria-describedby': described }),
        ...(error === undefined ? {} : { 'aria-invalid': true as const }),
      })}
      {error === undefined ? null : (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      )}
      {help === undefined ? null : (
        <div id={`${id}-help`} className="text-muted-fg text-xs leading-relaxed">
          {help}
        </div>
      )}
    </div>
  );
}

type SettingsSwitchProps = {
  id: string;
  label: string;
  help?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Settings that only matter while the switch is on. */
  children?: ReactNode;
};

/** An on/off setting: name and help on the left, the switch at the end of the row. */
export function SettingsSwitch({
  id,
  label,
  help,
  checked,
  onCheckedChange,
  disabled = false,
  children,
}: SettingsSwitchProps) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <label htmlFor={id} className="text-sm font-medium">
            {label}
          </label>
          {help === undefined ? null : (
            <div id={`${id}-help`} className="text-muted-fg text-xs leading-relaxed">
              {help}
            </div>
          )}
        </div>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          {...(help === undefined ? {} : { 'aria-describedby': `${id}-help` })}
        />
      </div>
      {children}
    </div>
  );
}
