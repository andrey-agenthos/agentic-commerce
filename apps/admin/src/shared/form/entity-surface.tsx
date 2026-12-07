import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Button, Dialog } from '../ui';
import { formMessages } from './messages';

type EntitySurfaceProps = {
  /** Plays the exit motion when it turns false; the caller keeps the content mounted until then. */
  open: boolean;
  /** `large` for forms with a builder or a table (collection conditions). */
  width?: 'modal' | 'large';
  title: string;
  mode: 'create' | 'edit';
  /** The `id` of the `<form>` in the children; the footer's submit button points at it. */
  formId: string;
  canWrite: boolean;
  dirty: boolean;
  submitting: boolean;
  onClose: () => void;
  /** Throws the edits away (edit mode, the "Discard changes" button). */
  onReset: () => void;
  /** Edit forms: the destructive action, red at the bottom left of the footer (F25 §12.8.1). */
  deleteAction?: { label: string; onSelect: () => void } | undefined;
  children: ReactNode;
};

/**
 * The centred dialog around a create or edit form (F25 §12.8.1). Holds the footer (Cancel and Create,
 * or Discard changes and Save, with Delete at the bottom left) and asks before closing over edits.
 */
export function EntitySurface({
  open,
  width = 'modal',
  title,
  mode,
  formId,
  canWrite,
  dirty,
  submitting,
  onClose,
  onReset,
  deleteAction,
  children,
}: EntitySurfaceProps) {
  const t = useT();
  const [askDiscard, setAskDiscard] = useState(false);
  const requestClose = () => {
    if (dirty) setAskDiscard(true);
    else onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
      title={title}
      variant={width}
      footerStart={
        deleteAction ? (
          <Button variant="danger-outline" onClick={deleteAction.onSelect}>
            {deleteAction.label}
          </Button>
        ) : undefined
      }
      footer={
        canWrite ? (
          <>
            {askDiscard ? (
              <span role="alert" className="flex items-center gap-2 text-sm">
                {t(formMessages.discardQuestion)}
                <Button
                  size="sm"
                  onClick={() => {
                    setAskDiscard(false);
                  }}
                >
                  {t(formMessages.keepEditing)}
                </Button>
                <Button size="sm" variant="danger" onClick={onClose}>
                  {t(formMessages.discardChanges)}
                </Button>
              </span>
            ) : null}
            {mode === 'edit' && dirty ? (
              <Button onClick={onReset}>{t(formMessages.discardChanges)}</Button>
            ) : null}
            <Button onClick={requestClose}>{t(formMessages.cancel)}</Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={submitting || (mode === 'edit' && !dirty)}
            >
              {t(
                submitting
                  ? formMessages.saving
                  : mode === 'create'
                    ? formMessages.create
                    : formMessages.save,
              )}
            </Button>
          </>
        ) : undefined
      }
    >
      {children}
    </Dialog>
  );
}
