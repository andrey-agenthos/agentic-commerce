import { useT } from '../i18n';
import { Button, KEY_SAVE } from '../ui';
import { formMessages } from './messages';

type SaveBarProps = {
  dirty: boolean;
  saving: boolean;
  errorCount: number;
  mode: 'edit' | 'create';
  onDiscard: () => void;
  onJumpToError: () => void;
};

/**
 * The floating bar that appears while a form has unsaved changes (design README §7, F25 12.8). It
 * is the only place to save. The form that hosts it wires ⌘S.
 */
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
      className="bg-inverse-bg text-inverse-fg glow-bulk-bar sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg py-1.5 pr-1.5 pl-4 text-sm"
    >
      <span className="font-medium">{t(formMessages.unsavedChanges)}</span>
      {errorCount > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="text-bulk-danger px-1.5 underline hover:bg-white/10"
          onClick={onJumpToError}
        >
          {t(formMessages.errorsCount, { count: errorCount })}
        </Button>
      ) : null}
      <span className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="hover:bg-white/10"
          disabled={saving}
          onClick={onDiscard}
        >
          {t(formMessages.discard)}
        </Button>
        <Button type="submit" size="sm" className="text-fg border-transparent" disabled={saving}>
          {t(
            saving
              ? formMessages.saving
              : mode === 'create'
                ? formMessages.create
                : formMessages.save,
          )}
          <span aria-hidden="true" className="text-muted-fg text-xs font-normal">
            {KEY_SAVE}
          </span>
        </Button>
      </span>
    </div>
  );
}
