import { useFormat, useT } from '../../../shared/i18n';
import { SettingsRow, SettingsSection } from '../../../shared/settings';
import { contrastRatio, isHex } from '../../../shared/ui';
import { BoundField, useSettingValue } from '../components/bound-field';
import { EmailPreview } from '../components/email-preview';
import { SectionScreen } from '../components/section-screen';
import { useSectionForm, type SectionFormState } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import { BRANDING } from '../lib/sections';

/** WCAG AA for normal text. */
const MIN_CONTRAST = 4.5;

/** `Settings › Branding & emails` (F05 §12.4). */
export function BrandingPage() {
  const t = useT();
  const form = useSectionForm(BRANDING);
  return (
    <SectionScreen title={m.titles.branding} form={form}>
      <SettingsSection title={t(m.sections.images)} description={t(m.sections.imagesHelp)}>
        <SettingsRow className="gap-6 xl:grid-cols-2">
          <BoundField form={form} name="logo_asset_id" />
          <BoundField form={form} name="logo_dark_asset_id" />
          <BoundField form={form} name="icon_asset_id" />
          <BoundField form={form} name="email_header_asset_id" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.colors)} description={t(m.sections.colorsHelp)}>
        <SettingsRow columns={2}>
          <BoundField form={form} name="brand_colors.primary" />
          <BoundField form={form} name="brand_colors.button_text" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="brand_colors.background" />
          <BoundField form={form} name="brand_colors.text" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <BoundField form={form} name="brand_colors.accent" />
        </SettingsRow>
        <ContrastWarnings form={form} />
      </SettingsSection>
      <SettingsSection title={t(m.sections.emails)} description={t(m.sections.emailsHelp)}>
        <SettingsRow>
          <BoundField form={form} name="email_font" className="max-w-xs" />
        </SettingsRow>
        <SettingsRow>
          <BoundField form={form} name="email_footer_text" />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.preview)} description={t(m.sections.previewHelp)}>
        <SettingsRow className="bg-panel rounded-lg">
          <EmailPreview form={form} />
        </SettingsRow>
      </SettingsSection>
    </SectionScreen>
  );
}

function ContrastWarnings({ form }: { form: SectionFormState }) {
  const t = useT();
  const format = useFormat();
  const text = useSettingValue(form, 'brand_colors.text').value;
  const background = useSettingValue(form, 'brand_colors.background').value;
  const buttonText = useSettingValue(form, 'brand_colors.button_text').value;
  const primary = useSettingValue(form, 'brand_colors.primary').value;
  const low = [
    { message: m.branding.contrastText, pair: [text, background] as const },
    { message: m.branding.contrastButton, pair: [buttonText, primary] as const },
  ].flatMap(({ message, pair: [front, back] }) => {
    if (!isHex(front) || !isHex(back)) return [];
    const ratio = contrastRatio(front, back);
    return ratio < MIN_CONTRAST ? [t(message, { ratio: format.number(ratio) })] : [];
  });
  if (low.length === 0) return null;
  return (
    <div role="status" className="bg-warn-bg text-warn-fg flex flex-col gap-1 px-5 py-3 text-xs">
      {low.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
