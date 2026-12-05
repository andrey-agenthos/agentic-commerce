import { useState } from 'react';
import { useT } from '../i18n';
import { Dialog } from './dialog';
import { uiMessages } from './messages';

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The consequence, in whole sentences. */
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  destructive?: boolean;
  /** When set, the user types this phrase before the confirm button enables (BR-F25-06). */
  typedPhrase?: string;
};

function TypedField({ phrase, onMatch }: { phrase: string; onMatch: (matches: boolean) => void }) {
  const t = useT();
  return (
    <label className="mt-2 flex flex-col gap-1 text-sm">
      <span>{t(uiMessages.typedConfirmation, { phrase })}</span>
      <input
        aria-label={t(uiMessages.typedConfirmationLabel)}
        autoComplete="off"
        className="border-border bg-panel rounded border px-2 py-1"
        onChange={(event) => {
          onMatch(event.target.value === phrase);
        }}
      />
    </label>
  );
}

/**
 * Confirmation with consequence text and optional typed confirmation. Destructive confirms start
 * with focus on Cancel, the safe button (F25 12.11).
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  // Keyed on `open` so a typed phrase never survives a close.
  return <ConfirmDialogBody key={String(props.open)} {...props} />;
}

function ConfirmDialogBody({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
  destructive = false,
  typedPhrase,
}: ConfirmDialogProps) {
  const t = useT();
  const [typedOk, setTypedOk] = useState(typedPhrase === undefined);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      footer={
        <>
          <button
            type="button"
            // Safe default for destructive confirms.
            // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: destructive confirms focus the safe button
            autoFocus={destructive}
            className="border-border rounded border px-3 py-1.5 text-sm"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(uiMessages.cancel)}
          </button>
          <button
            type="button"
            disabled={!typedOk}
            className={`rounded px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${
              destructive ? 'bg-bad-fg text-bg' : 'bg-accent text-accent-fg'
            }`}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {typedPhrase === undefined ? null : <TypedField phrase={typedPhrase} onMatch={setTypedOk} />}
    </Dialog>
  );
}
