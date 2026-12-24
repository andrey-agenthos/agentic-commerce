import { NUMBER_FORMAT_KINDS } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { SettingsSection } from '../../../shared/settings';
import { dashboardContextQuery } from '../../dashboard';
import { NumberFormatSection } from '../components/number-format-section';
import { SectionScreen } from '../components/section-screen';
import { useSectionForm } from '../hooks/use-section-form';
import { settingsMessages } from '../lib/messages';
import { numberTokens, sampleNumber } from '../lib/number-tokens';
import { NUMBERING } from '../lib/sections';

const m = settingsMessages.numbering;
/** The number the placeholder table is written with. */
const EXAMPLE_SEQ = 42;

/** `Settings › Numbering` (F05 §12.5). */
export function NumberingPage() {
  const t = useT();
  const form = useSectionForm(NUMBERING);
  const { data: dashboard } = useSuspenseQuery(
    dashboardContextQuery(form.client, form.environmentId),
  );
  const testPrefix =
    dashboard.environment.type === 'production' ? '' : form.settings.non_production_number_prefix;
  const now = new Date();

  return (
    <SectionScreen title={settingsMessages.titles.numbering} form={form}>
      <p className="text-muted-fg max-w-3xl text-sm">{t(m.intro)}</p>
      {NUMBER_FORMAT_KINDS.map((kind) => (
        <NumberFormatSection key={kind} kind={kind} form={form} testPrefix={testPrefix} />
      ))}
      <SettingsSection title={t(m.placeholders)} description={t(m.placeholdersHelp)}>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-muted-fg border-border border-b text-xs">
                <th className="px-5 py-2.5 font-medium">{t(m.column.placeholder)}</th>
                <th className="px-3 py-2.5 font-medium">{t(m.column.meaning)}</th>
                <th className="px-5 py-2.5 font-medium">{t(m.column.example)}</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {numberTokens().map((item) => (
                <tr key={item.token} className="align-top">
                  <td className="px-5 py-2.5">
                    <code className="font-mono text-xs whitespace-nowrap">{item.token}</code>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="font-medium">{t(item.label)}</span>
                    <span className="text-muted-fg block text-xs">{t(item.help)}</span>
                  </td>
                  <td className="px-5 py-2.5 font-mono text-xs whitespace-nowrap">
                    {sampleNumber(item.token, EXAMPLE_SEQ, form.settings.timezone, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SettingsSection>
    </SectionScreen>
  );
}
