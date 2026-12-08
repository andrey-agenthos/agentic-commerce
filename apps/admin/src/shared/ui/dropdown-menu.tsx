import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import type { ComponentProps } from 'react';
import { cn } from './cn';

/** shadcn DropdownMenu on Radix (FE-48a): row actions, split buttons, context menus. */
export const DropdownMenu = RadixMenu.Root;
export const DropdownMenuTrigger = RadixMenu.Trigger;
export const DropdownMenuSub = RadixMenu.Sub;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  align = 'start',
  ...props
}: ComponentProps<typeof RadixMenu.Content>) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        sideOffset={sideOffset}
        align={align}
        className={cn(
          'bg-bg border-border z-50 min-w-48 rounded-lg border p-1 text-sm shadow-lg',
          className,
        )}
        {...props}
      />
    </RadixMenu.Portal>
  );
}

const ITEM =
  'data-[highlighted]:bg-subtle flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[disabled]:opacity-50';

export function DropdownMenuItem({
  className,
  destructive = false,
  ...props
}: ComponentProps<typeof RadixMenu.Item> & { destructive?: boolean }) {
  return (
    <RadixMenu.Item className={cn(ITEM, destructive && 'text-bad-fg', className)} {...props} />
  );
}

export function DropdownMenuSubTrigger({
  className,
  ...props
}: ComponentProps<typeof RadixMenu.SubTrigger>) {
  return <RadixMenu.SubTrigger className={cn(ITEM, className)} {...props} />;
}

export function DropdownMenuSubContent({
  className,
  ...props
}: ComponentProps<typeof RadixMenu.SubContent>) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.SubContent
        className={cn(
          'bg-bg border-border z-50 min-w-40 rounded-lg border p-1 text-sm shadow-lg',
          className,
        )}
        {...props}
      />
    </RadixMenu.Portal>
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof RadixMenu.Separator>) {
  return <RadixMenu.Separator className={cn('bg-border -mx-1 my-1 h-px', className)} {...props} />;
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof RadixMenu.Label>) {
  return (
    <RadixMenu.Label className={cn('text-muted-fg px-2 py-1 text-xs', className)} {...props} />
  );
}
