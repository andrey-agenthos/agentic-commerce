import type { ComponentProps } from 'react';
import { cn } from './cn';

/** The text field: hairline border; the focused field takes the accent border and the focus glow. */
export const inputClass =
  'border-border-strong bg-bg placeholder:text-muted-fg h-8 w-full rounded-md border px-2.5 text-sm outline-none focus:border-accent focus:glow-focus aria-[invalid=true]:border-bad-dot';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(inputClass, className)} {...props} />;
}
