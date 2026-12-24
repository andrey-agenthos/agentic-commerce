import { useBlocker } from '@tanstack/react-router';
import { useT } from '../i18n';
import { Button, Dialog } from '../ui';
import { formMessages } from './messages';

/**
 * The one unsaved-changes guard (BR-F25-51, FE-64): route changes and environment switches go
 * through the router's blocker, closing the tab through `beforeunload`. `withinPage` lets the search
 * change (tabs) while the form stays mounted.
 */
export function useUnsavedGuard(isDirty: boolean, { withinPage = false } = {}) {
  return useBlocker({
    shouldBlockFn: ({ current, next }) =>
      isDirty && !(withinPage && current.pathname === next.pathname),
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
          <Button
            onClick={() => {
              if (blocked) guard.reset();
            }}
          >
            {t(formMessages.guardStay)}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (blocked) guard.proceed();
            }}
          >
            {t(formMessages.guardDiscard)}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
