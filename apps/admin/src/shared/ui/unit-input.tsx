import type { ComponentProps } from 'react';
import { cn } from './cn';
import { Input } from './input';

/** A short text or number field with its unit inside the field ("90 days"). */
export function UnitInput({
  unit,
  className,
  ...props
}: ComponentProps<'input'> & { unit: string }) {
  return (
    <span className={cn('relative block w-full max-w-40', className)}>
      <Input
        className="[appearance:textfield] pr-16 [&::-webkit-inner-spin-button]:appearance-none"
        {...props}
      />
      <span
        aria-hidden="true"
        className="text-muted-fg pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs"
      >
        {unit}
      </span>
    </span>
  );
}
