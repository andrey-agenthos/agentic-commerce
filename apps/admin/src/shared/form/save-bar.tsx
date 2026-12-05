import { useT } from '../i18n';
import { formMessages } from './messages';

type SaveBarProps = {
  dirty: boolean;
  saving: boolean;
  errorCount: number;
  mode: 'edit' | 'create';
  onDiscard: () => void;
  onJumpToError: () => void;
};

/** The sticky bar that appears when the form is dirty (12.8); ⌘S is wired by `DetailForm`. */
export function SaveBar({
  dirty,
  saving,
  errorCount,
  mode,
  onDiscard,
  onJumpToError,
}: SaveBarProps) {
  const t = useT();
  if (!dirty && !saving) return null;
  return (
    <div
      role="region"
      aria-label={t(formMessages.unsavedChanges)}
      className="bg-panel border-border sticky bottom-0 z-20 flex items-center gap-3 border-t px-4 py-3 shadow-lg"
    >
      <span className="text-sm font-medium">{t(formMessages.unsavedChanges)}</span>
      {errorCount > 0 ? (
        <button type="button" className="text-bad-fg text-sm underline" onClick={onJumpToError}>
          {t(formMessages.errorsCount, { count: errorCount })}
        </button>
      ) : null}
      <span className="ml-auto flex gap-2">
        <button
          type="button"
          className="border-border rounded border px-3 py-1.5 text-sm disabled:opacity-60"
          disabled={saving}
          onClick={onDiscard}
        >
          {t(formMessages.discard)}
        </button>
        <button
          type="submit"
          className="bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium disabled:opacity-60"
          disabled={saving}
        >
          {t(
            saving
              ? formMessages.saving
              : mode === 'create'
                ? formMessages.create
                : formMessages.save,
          )}
        </button>
      </span>
    </div>
  );
}
