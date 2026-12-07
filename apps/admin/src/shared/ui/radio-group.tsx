import * as RadixRadio from '@radix-ui/react-radio-group';
import type { ComponentProps } from 'react';
import { cn } from './cn';

export function RadioGroup({ className, ...props }: ComponentProps<typeof RadixRadio.Root>) {
  return <RadixRadio.Root className={cn('flex flex-col gap-2', className)} {...props} />;
}

/** shadcn RadioGroupItem on Radix; a selected radio glows. */
export function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadixRadio.Item>) {
  return (
    <RadixRadio.Item
      className={cn(
        'border-border-strong bg-bg data-[state=checked]:border-accent data-[state=checked]:glow-selected inline-flex size-4 shrink-0 items-center justify-center rounded-full border disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <RadixRadio.Indicator className="bg-accent block size-2 rounded-full" />
    </RadixRadio.Item>
  );
}
