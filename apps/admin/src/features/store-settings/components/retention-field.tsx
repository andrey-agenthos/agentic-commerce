import { useFormat, useT } from '../../../shared/i18n';
import { SettingsField, SettingsSwitch, settingsLayoutMessages } from '../../../shared/settings';
import { UnitInput } from '../../../shared/ui';
import type { SectionFormState } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import type { RetentionRule } from '../lib/sections';
import { useSettingValue } from './bound-field';

/** One retention rule: a number of days, behind a switch when the rule can be off (F05 §12.7). */
export function RetentionField({ form, rule }: { form: SectionFormState; rule: RetentionRule }) {
  const t = useT();
  const format = useFormat();
  const name = `data_retention.${rule.key}`;
  const id = `settings-${name}`;
  const { value, onChange, onBlur } = useSettingValue(form, name);
  const label = t(m.retention[rule.key]);
  const help = t(m.retention.help[rule.key]);
  const range = t(m.retention.range, {
    min: format.number(rule.min),
    max: format.number(rule.max),
  });
  const error = form.errorOf(name);
  const days = (control: object) => (
    <UnitInput
      type="number"
      min={rule.min}
      max={rule.max}
      unit={t(settingsLayoutMessages.days)}
      disabled={!form.canWrite}
      value={value}
      onBlur={onBlur}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      {...control}
    />
  );

  if (!rule.optional) {
    return (
      <SettingsField id={id} label={label} help={`${help} ${range}`} error={error}>
        {days}
      </SettingsField>
    );
  }
  const on = value !== '';
  return (
    <SettingsSwitch
      id={`${id}-on`}
      label={label}
      help={help}
      checked={on}
      disabled={!form.canWrite}
      onCheckedChange={(checked) => {
        onChange(checked ? String(rule.suggested) : '');
      }}
    >
      {on ? (
        <SettingsField
          id={id}
          label={t(m.retention.daysLabel, { rule: label })}
          help={range}
          error={error}
          hideLabel
        >
          {days}
        </SettingsField>
      ) : (
        <p className="text-muted-fg text-xs">{t(m.retention.off)}</p>
      )}
    </SettingsSwitch>
  );
}
