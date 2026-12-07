import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { uiMessages } from './messages';

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** Width by content (F25 §12.8.1): sm 420 px, md 560, lg 800, xl 1040; at most 90 % of the viewport. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  children: ReactNode;
  /** Right-aligned actions; `footerStart` sits at the bottom left (a destructive action, §12.8.1). */
  footer?: ReactNode;
  footerStart?: ReactNode;
};

const WIDTH = {
  sm: 'w-[26.25rem]',
  md: 'w-[35rem]',
  lg: 'w-[50rem]',
  xl: 'w-[65rem]',
} as const;

/** A side sheet on the Radix dialog primitive (shadcn `Sheet`): full height, slides in from the right. */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  size = 'sm',
  children,
  footer,
  footerStart,
}: SheetProps) {
  const t = useT();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-overlay fixed inset-0 z-40 bg-black/30" />
        <RadixDialog.Content
          className={`ui-sheet bg-bg border-border fixed top-0 right-0 z-50 flex h-full max-w-[90vw] flex-col border-l shadow-xl max-sm:w-full max-sm:max-w-full ${WIDTH[size]}`}
          {...(description === undefined ? { 'aria-describedby': undefined } : {})}
        >
          <div className="border-border flex items-start justify-between gap-3 border-b px-5 py-4">
            <RadixDialog.Title className="text-base font-semibold">{title}</RadixDialog.Title>
            <RadixDialog.Close className="text-muted-fg hover:bg-subtle rounded px-1.5 text-sm">
              {t(uiMessages.close)}
            </RadixDialog.Close>
          </div>
          {description === undefined ? null : (
            <RadixDialog.Description className="text-muted-fg px-5 pt-3 text-sm">
              {description}
            </RadixDialog.Description>
          )}
          <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
          {footer === undefined && footerStart === undefined ? null : (
            <div className="border-border flex items-center gap-2 border-t px-5 py-3">
              {footerStart}
              <span className="ml-auto flex items-center gap-2">{footer}</span>
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
