import { useController } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { CountrySelect, ImageField, TimeZoneSelect } from '../../../shared/inputs';
import { SettingsField } from '../../../shared/settings';
import { ColorPicker, Input, Select, Textarea } from '../../../shared/ui';
import type { SectionFormState } from '../hooks/use-section-form';
import type { FieldDef } from '../lib/fields';

type BoundFieldProps = {
  form: SectionFormState;
  /** The field's dotted name in the settings. */
  name: string;
  className?: string;
  /** Replaces the field's own help (a link that points to a page). */
  help?: string;
};

/** The value of one settings field, always as the string the form keeps. */
export function useSettingValue(form: SectionFormState, name: string) {
  const { field } = useController({ control: form.control, name });
  const raw: unknown = field.value;
  return { ...field, value: typeof raw === 'string' ? raw : '' };
}

/** One field of a settings screen: its label, help, error and the control that fits its kind. */
export function BoundField({ form, name, className, help }: BoundFieldProps) {
  const t = useT();
  const { value, onChange, onBlur } = useSettingValue(form, name);
  const field = form.def.fields.find((item) => item.name === name) as FieldDef;
  const disabled = !form.canWrite;
  const error = form.errorOf(name);
  const label = t(field.label);
  const hint = help ?? (field.hint ? t(field.hint) : undefined);

  if (field.kind === 'image') {
    return (
      <ImageField
        label={label}
        {...(hint === undefined ? {} : { help: hint })}
        client={form.client}
        value={value === '' ? null : value}
        onChange={onChange}
        disabled={disabled}
        error={error}
        onDark={name === 'logo_dark_asset_id'}
      />
    );
  }
  return (
    <SettingsField
      id={`settings-${name}`}
      label={label}
      error={error}
      {...(hint === undefined ? {} : { help: hint })}
      {...(className === undefined ? {} : { className })}
    >
      {(control) => {
        const shared = { ...control, disabled, onBlur, value };
        switch (field.kind) {
          case 'textarea':
            return (
              <Textarea
                rows={3}
                {...shared}
                maxLength={field.maxLength}
                onChange={(event) => {
                  onChange(event.target.value);
                }}
              />
            );
          case 'select':
            return (
              <Select
                {...shared}
                onValueChange={onChange}
                options={(field.options ?? []).map((option) => ({
                  value: option.value,
                  label: option.label ? t(option.label) : option.value,
                }))}
              />
            );
          case 'color':
            return <ColorPicker {...shared} label={label} onChange={onChange} />;
          case 'country':
            return (
              <CountrySelect {...shared} label={label} api={form.client} onChange={onChange} />
            );
          case 'timezone':
            return <TimeZoneSelect {...shared} label={label} onChange={onChange} />;
          case 'text':
          case 'number':
          case 'image':
            return (
              <Input
                {...shared}
                {...(field.inputMode === undefined ? {} : { inputMode: field.inputMode })}
                maxLength={field.maxLength}
                placeholder={field.placeholder ? t(field.placeholder) : undefined}
                onChange={(event) => {
                  onChange(event.target.value);
                }}
              />
            );
        }
      }}
    </SettingsField>
  );
}
