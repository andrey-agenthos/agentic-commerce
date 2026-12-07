import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { uiMessages } from './messages';

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** Always centred. Side panels are a `Sheet`. */
  variant?: 'modal' | 'large';
  /** Focus lands here instead of the first focusable element (destructive confirms focus the safe button). */
  children: ReactNode;
  footer?: ReactNode;
  /** At the bottom left of the footer: the destructive action of an edit form (F25 §12.8.1). */
  footerStart?: ReactNode;
};

const VARIANT_CLASS = {
  modal:
    'left-1/2 top-1/2 w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  large:
    'left-1/2 top-1/2 w-[48rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg',
} as const;

/** A modal on the Radix primitive: focus trap, Escape, `aria-modal` and labelling come with it (FE-48). */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  variant = 'modal',
  children,
  footer,
  footerStart,
}: DialogProps) {
  const t = useT();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-overlay fixed inset-0 z-40 bg-black/40" />
        <RadixDialog.Content
          className={`ui-dialog bg-bg border-border fixed z-50 flex max-h-[85vh] flex-col gap-3 border p-5 shadow-xl ${VARIANT_CLASS[variant]}`}
          {...(description === undefined ? { 'aria-describedby': undefined } : {})}
        >
          <div className="flex items-start justify-between gap-3">
            <RadixDialog.Title className="text-base font-semibold">{title}</RadixDialog.Title>
            <RadixDialog.Close className="text-muted-fg hover:bg-subtle rounded px-1.5 text-sm">
              {t(uiMessages.close)}
            </RadixDialog.Close>
          </div>
          {description === undefined ? null : (
            <RadixDialog.Description className="text-muted-fg text-sm">
              {description}
            </RadixDialog.Description>
          )}
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          {footer === undefined && footerStart === undefined ? null : (
            <div className="border-border -mx-5 -mb-5 flex items-center gap-2 border-t px-5 py-3">
              {footerStart}
              <span className="ml-auto flex items-center gap-2">{footer}</span>
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
