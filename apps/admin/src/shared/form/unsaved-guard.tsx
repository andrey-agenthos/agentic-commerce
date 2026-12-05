import { useBlocker } from '@tanstack/react-router';
import { useT } from '../i18n';
import { Dialog } from '../ui';
import { formMessages } from './messages';

/**
 * The one unsaved-changes guard (BR-F25-51, FE-64): route changes and environment switches go
 * through the router's blocker, closing the tab through `beforeunload`.
 */
export function useUnsavedGuard(isDirty: boolean) {
  return useBlocker({
    shouldBlockFn: () => isDirty,
    enableBeforeUnload: () => isDirty,
    disabled: !isDirty,
    withResolver: true,
  });
}

type GuardDialogProps = { guard: ReturnType<typeof useUnsavedGuard> };

/** "You have unsaved changes" [Stay] [Discard changes]. */
export function UnsavedChangesDialog({ guard }: GuardDialogProps) {
  const t = useT();
  const blocked = guard.status === 'blocked';
  return (
    <Dialog
      open={blocked}
      onOpenChange={(open) => {
        if (!open && blocked) guard.reset();
      }}
      title={t(formMessages.guardTitle)}
      description={t(formMessages.guardBody)}
      footer={
        <>
          <button
            type="button"
            className="border-border rounded border px-3 py-1.5 text-sm"
            onClick={() => {
              if (blocked) guard.reset();
            }}
          >
            {t(formMessages.guardStay)}
          </button>
          <button
            type="button"
            className="bg-bad-fg text-bg rounded px-3 py-1.5 text-sm font-medium"
            onClick={() => {
              if (blocked) guard.proceed();
            }}
          >
            {t(formMessages.guardDiscard)}
          </button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
