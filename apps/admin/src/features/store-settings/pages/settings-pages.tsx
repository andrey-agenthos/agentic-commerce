import { NUMBER_FORMAT_KINDS } from '@commerce/contracts';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { SectionForm, NumberPreview, type FieldGroup } from '../components/section-form';
import { useSettingsPage } from '../hooks/use-settings-page';
import { settingsMessages } from '../lib/messages';
import { BRANDING, GENERAL, LEGAL, NUMBERING, RETENTION, type SectionDef } from '../lib/sections';

function SettingsPage({
  title,
  def,
  groups,
}: {
  title: MessageDescriptor;
  def: SectionDef;
  groups?: readonly FieldGroup[];
}) {
  const t = useT();
  const { settings, environmentId, canWrite } = useSettingsPage();
  return (
    <>
      <PageHeader title={t(title)} />
      <SectionForm
        def={def}
        groups={groups ?? [{ fields: def.fields }]}
        settings={settings}
        environmentId={environmentId}
        canWrite={canWrite}
      />
    </>
  );
}

export function GeneralPage() {
  return <SettingsPage title={settingsMessages.titles.general} def={GENERAL} />;
}

export function LegalPage() {
  return <SettingsPage title={settingsMessages.titles.legal} def={LEGAL} />;
}

export function BrandingPage() {
  return <SettingsPage title={settingsMessages.titles.branding} def={BRANDING} />;
}

export function RetentionPage() {
  return <SettingsPage title={settingsMessages.titles.retention} def={RETENTION} />;
}

const NUMBERING_GROUPS: readonly FieldGroup[] = NUMBER_FORMAT_KINDS.map((kind) => ({
  heading: settingsMessages.numbering[kind],
  fields: NUMBERING.fields.filter((field) => field.name.startsWith(`number_formats.${kind}.`)),
  footer: ({ control, environmentId }) => (
    <NumberPreview kind={kind} control={control} environmentId={environmentId} />
  ),
}));

export function NumberingPage() {
  return (
    <SettingsPage
      title={settingsMessages.titles.numbering}
      def={NUMBERING}
      groups={NUMBERING_GROUPS}
    />
  );
}
