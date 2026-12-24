import { useEffect, useRef, type ReactNode } from 'react';
import { SaveBar, UnsavedChangesDialog, useUnsavedGuard } from '../form';
import { useT } from '../i18n';
import { settingsLayoutMessages as m } from './messages';
import { SettingsPageBody } from './settings-page';

type SettingsFormProps = {
  dirty: boolean;
  saving: boolean;
  /** Without write access the fields are disabled and there is nothing to save. */
  writable: boolean;
  /** Why the last save failed, when no field can show it. */
  error?: string | null | undefined;
  /** Invalid fields; the bar offers to jump to the first one. */
  errorCount?: number;
  onSubmit: () => void;
  onDiscard: () => void;
  /** The page lays out the column itself (next to a preview). */
  embedded?: boolean;
  children: ReactNode;
};

/**
 * The frame of a settings form: sections in the settings column, the floating save bar with ⌘S, and
 * the unsaved-changes guard. Moving between tabs of the same page keeps the form, so it never asks.
 */
export function SettingsForm({
  dirty,
  saving,
  writable,
  error,
  errorCount = 0,
  onSubmit,
  onDiscard,
  embedded = false,
  children,
}: SettingsFormProps) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useUnsavedGuard(dirty && writable && !saving, { withinPage: true });

  // ⌘S / Ctrl+S saves (12.8): a keyboard event on the document is outside React's tree.
  useEffect(() => {
    if (!dirty || !writable) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        formRef.current?.requestSubmit();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [dirty, writable]);

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (writable && !saving) onSubmit();
      }}
    >
      <SettingsPageBody embedded={embedded}>
        {writable ? null : (
          <p className="bg-info-bg text-info-fg rounded-md px-3 py-2 text-sm">{t(m.readOnly)}</p>
        )}
        {children}
        {error ? (
          <p role="alert" className="bg-bad-bg text-bad-fg rounded-md px-3 py-2 text-sm">
            {error}
          </p>
        ) : null}
        {writable ? (
          <SaveBar
            dirty={dirty}
            saving={saving}
            errorCount={errorCount}
            mode="edit"
            onDiscard={onDiscard}
            onJumpToError={() => {
              formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
            }}
          />
        ) : null}
      </SettingsPageBody>
      <UnsavedChangesDialog guard={guard} />
    </form>
  );
}
