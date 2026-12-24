import { useT } from '../../../shared/i18n';
import { SettingsRow, SettingsSection } from '../../../shared/settings';
import { BoundField } from '../components/bound-field';
import { SectionScreen } from '../components/section-screen';
import { useSectionForm } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import { GENERAL } from '../lib/sections';

/** `Settings › General` (F05 §12.2). */
export function GeneralPage() {
  const t = useT();
  const form = useSectionForm(GENERAL);
  return (
    <SectionScreen title={m.titles.general} form={form}>
      <SettingsSection title={t(m.sections.store)} description={t(m.sections.storeHelp)}>
        <SettingsRow>
          <BoundField form={form} name="store_name" />
        </SettingsRow>
        <SettingsRow>
          <BoundField form={form} name="store_description" />
        </SettingsRow>
        <SettingsRow>
          <BoundField form={form} name="header_text" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.contact)} description={t(m.sections.contactHelp)}>
        <SettingsRow columns={2}>
          <BoundField form={form} name="support_email" />
          <BoundField form={form} name="support_phone" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="support_url" />
          <BoundField form={form} name="support_hours" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.region)} description={t(m.sections.regionHelp)}>
        <SettingsRow>
          <BoundField form={form} name="timezone" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="default_country" />
          <BoundField form={form} name="week_start" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.units)} description={t(m.sections.unitsHelp)}>
        <SettingsRow columns={2}>
          <BoundField form={form} name="weight_unit" />
          <BoundField form={form} name="dimension_unit" />
        </SettingsRow>
      </SettingsSection>
    </SectionScreen>
  );
}
