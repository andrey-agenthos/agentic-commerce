import { useState } from 'react';
import { useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { SettingsRow, SettingsSection } from '../../../shared/settings';
import { ConfirmDialog } from '../../../shared/ui';
import { RetentionField } from '../components/retention-field';
import { SectionScreen } from '../components/section-screen';
import { useSectionForm } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import { getPath } from '../lib/paths';
import { ANONYMIZING_RULES, RETENTION, RETENTION_RULES, type RetentionRule } from '../lib/sections';

const SECTIONS: readonly {
  title: typeof m.sections.store;
  help: typeof m.sections.store;
  keys: readonly RetentionRule['key'][];
}[] = [
  {
    title: m.sections.retentionStore,
    help: m.sections.retentionStoreHelp,
    keys: ['abandoned_checkout_days', 'tracked_event_days', 'message_body_days'],
  },
  {
    title: m.sections.retentionPersonal,
    help: m.sections.retentionPersonalHelp,
    keys: ANONYMIZING_RULES,
  },
  {
    title: m.sections.retentionSystem,
    help: m.sections.retentionSystemHelp,
    keys: ['staff_notification_days', 'translation_job_item_days', 'exchange_rate_history_days'],
  },
];

/** `Settings › Data retention` (F05 §12.7). */
export function RetentionPage() {
  const t = useT();
  const form = useSectionForm(RETENTION);
  const values = useWatch({ control: form.control });
  const [confirming, setConfirming] = useState(false);
  // Anonymizing is final, so switching such a rule on is confirmed before it is saved.
  const turnedOn = ANONYMIZING_RULES.filter((key) => {
    const value = getPath(values, `data_retention.${key}`);
    return form.settings.data_retention[key] === null && value !== '' && value !== undefined;
  });

  return (
    <SectionScreen
      title={m.titles.retention}
      form={form}
      onSubmit={() => {
        if (turnedOn.length > 0) setConfirming(true);
        else form.submit();
      }}
    >
      {SECTIONS.map((section) => (
        <SettingsSection
          key={section.title.key}
          title={t(section.title)}
          description={t(section.help)}
        >
          {RETENTION_RULES.filter((rule) => section.keys.includes(rule.key)).map((rule) => (
            <SettingsRow key={rule.key}>
              <RetentionField form={form} rule={rule} />
            </SettingsRow>
          ))}
        </SettingsSection>
      ))}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        destructive
        title={t(m.retention.confirmTitle)}
        body={t(m.retention.confirmBody, {
          rules: turnedOn.map((key) => t(m.retention[key])).join(', '),
        })}
        confirmLabel={t(m.retention.confirm)}
        onConfirm={form.submit}
      />
    </SectionScreen>
  );
}
