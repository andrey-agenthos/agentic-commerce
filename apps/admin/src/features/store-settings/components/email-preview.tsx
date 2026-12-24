import { useT } from '../../../shared/i18n';
import { isHex } from '../../../shared/ui';
import type { SectionFormState } from '../hooks/use-section-form';
import { settingsMessages as m } from '../lib/messages';
import { useSettingValue } from './bound-field';

const FONT_STACKS: Readonly<Record<string, string>> = {
  system_sans: 'system-ui, sans-serif',
  system_serif: 'ui-serif, Georgia, serif',
  inter: 'Inter, system-ui, sans-serif',
  georgia: 'Georgia, serif',
  arial: 'Arial, Helvetica, sans-serif',
};
const SAMPLE_ORDER = '1001';

/** A sample order email in the colours, font and footer typed on the page (F05 §12.4). */
export function EmailPreview({ form }: { form: SectionFormState }) {
  const t = useT();
  const primary = useSettingValue(form, 'brand_colors.primary').value;
  const accent = useSettingValue(form, 'brand_colors.accent').value;
  const background = useSettingValue(form, 'brand_colors.background').value;
  const text = useSettingValue(form, 'brand_colors.text').value;
  const buttonText = useSettingValue(form, 'brand_colors.button_text').value;
  const font = useSettingValue(form, 'email_font').value;
  const footer = useSettingValue(form, 'email_footer_text').value;
  const saved = form.settings.brand_colors;
  // A half-typed colour keeps the saved one, so the preview never flashes.
  const color = (value: string, fallback: string) => (isHex(value) ? value : fallback);

  return (
    <div
      role="group"
      aria-label={t(m.preview.label)}
      data-testid="email-preview"
      className="border-border mx-auto w-full max-w-md overflow-hidden rounded-lg border text-sm"
      style={{
        backgroundColor: color(background, saved.background),
        color: color(text, saved.text),
        fontFamily: FONT_STACKS[font] ?? 'system-ui, sans-serif',
      }}
    >
      <div
        className="border-b-4 px-6 py-4 text-base font-semibold"
        style={{ borderColor: color(primary, saved.primary) }}
      >
        {form.settings.store_name}
      </div>
      <div className="flex flex-col items-start gap-3 px-6 py-6">
        <p className="text-base font-semibold">{t(m.preview.title)}</p>
        <p>{t(m.preview.body, { number: SAMPLE_ORDER })}</p>
        <span
          className="rounded-md px-4 py-2 font-medium"
          style={{
            backgroundColor: color(primary, saved.primary),
            color: color(buttonText, saved.button_text),
          }}
        >
          {t(m.preview.button)}
        </span>
        <span className="underline" style={{ color: color(accent, saved.accent) }}>
          {t(m.preview.link)}
        </span>
      </div>
      <p className="px-6 pb-6 text-xs whitespace-pre-line opacity-70">
        {footer === '' ? t(m.preview.footer) : footer}
      </p>
    </div>
  );
}
