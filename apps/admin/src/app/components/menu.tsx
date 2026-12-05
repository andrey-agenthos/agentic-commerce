import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';
import { cn } from '../../shared/ui';

type MenuProps = {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
  side?: 'top' | 'bottom';
};

/** A popover menu on the Radix primitive (keyboard, focus and ARIA come with it, FE-48). */
export function Menu({ label, trigger, children, className, side = 'bottom' }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        className={cn(
          'hover:bg-subtle flex items-center gap-2 rounded-md px-2 py-1 text-sm font-medium',
          className,
        )}
      >
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          side={side}
          sideOffset={6}
          className="bg-bg border-border z-50 min-w-56 rounded-lg border p-1 shadow-lg"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

type MenuItemProps = {
  onSelect: () => void;
  disabled?: boolean;
  /** Indented under the label above it, for a nested choice. */
  nested?: boolean;
  children: ReactNode;
};

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu.Label className="text-muted-fg px-2 py-1 text-xs">{children}</DropdownMenu.Label>
  );
}

export function MenuItem({ onSelect, disabled = false, nested = false, children }: MenuItemProps) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'data-[highlighted]:bg-subtle data-[disabled]:text-muted-fg flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-not-allowed',
        nested && 'pl-5',
      )}
    >
      {children}
    </DropdownMenu.Item>
  );
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="bg-border my-1 h-px" />;
}
