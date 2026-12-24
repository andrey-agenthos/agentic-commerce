import { useT } from '../../../shared/i18n';
import { SettingsRow, SettingsSection } from '../../../shared/settings';
import { BoundField } from '../components/bound-field';
import { SectionScreen } from '../components/section-screen';
import { useSectionForm } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import { getPath } from '../lib/paths';
import { LEGAL, LEGAL_LINKS } from '../lib/sections';

/** `Settings › Legal & company` (F05 §12.3). */
export function LegalPage() {
  const t = useT();
  const form = useSectionForm(LEGAL);

  /** A policy can be a page or a file, which this form cannot show as an address. */
  const linkHelp = (key: string) => {
    const link = getPath(form.settings.legal_links, key) as { type?: string } | undefined;
    if (link?.type === 'page') return { help: t(m.legal.linkedPage) };
    if (link?.type === 'asset') return { help: t(m.legal.linkedFile) };
    return {};
  };

  return (
    <SectionScreen title={m.titles.legal} form={form}>
      <SettingsSection title={t(m.sections.company)} description={t(m.sections.companyHelp)}>
        <SettingsRow columns={2}>
          <BoundField form={form} name="legal_name" />
          <BoundField form={form} name="legal_form" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="company_registration_number" />
          <BoundField form={form} name="registration_authority" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="vat_id" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.address)} description={t(m.sections.addressHelp)}>
        <SettingsRow columns={2}>
          <BoundField form={form} name="legal_address.street_address_1" className="sm:col-span-2" />
          <BoundField form={form} name="legal_address.postal_code" />
          <BoundField form={form} name="legal_address.city" />
          <BoundField form={form} name="legal_address.country" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.policies)} description={t(m.sections.policiesHelp)}>
        <SettingsRow columns={2}>
          {LEGAL_LINKS.map((key) => (
            <BoundField key={key} form={form} name={`legal_links.${key}.url`} {...linkHelp(key)} />
          ))}
        </SettingsRow>
      </SettingsSection>
    </SectionScreen>
  );
}
