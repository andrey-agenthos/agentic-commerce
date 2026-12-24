import type { ReactNode } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { SettingsForm } from '../../../shared/settings';
import { PageHeader } from '../../../shared/ui';
import type { SectionFormState } from '../hooks/use-section-form';

type SectionScreenProps = {
  title: MessageDescriptor;
  form: SectionFormState;
  /** Runs instead of saving at once (a confirmation first). */
  onSubmit?: () => void;
  children: ReactNode;
};

/** The frame shared by the store settings screens: header, sections and the save bar. */
export function SectionScreen({ title, form, onSubmit, children }: SectionScreenProps) {
  const t = useT();
  return (
    <>
      <PageHeader title={t(title)} />
      <SettingsForm
        dirty={form.dirty}
        saving={form.saving}
        writable={form.canWrite}
        error={form.error}
        errorCount={form.errorCount}
        onSubmit={onSubmit ?? form.submit}
        onDiscard={form.discard}
      >
        {children}
      </SettingsForm>
    </>
  );
}
