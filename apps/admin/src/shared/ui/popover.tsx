import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactNode } from 'react';

type PopoverProps = {
  /** The trigger element, rendered as-is (a button). */
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: 'start' | 'center' | 'end';
};

/** A popover on the Radix primitive (filter builder, column chooser). */
export function Popover({ trigger, children, open, onOpenChange, align = 'start' }: PopoverProps) {
  return (
    <RadixPopover.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align={align}
          sideOffset={6}
          className="bg-bg border-border z-50 max-h-[70vh] w-80 overflow-auto rounded-lg border p-3 shadow-lg"
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
