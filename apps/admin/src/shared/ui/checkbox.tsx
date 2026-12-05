import * as RadixCheckbox from '@radix-ui/react-checkbox';
import { Check, Minus } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from './cn';

type CheckboxProps = Omit<ComponentProps<typeof RadixCheckbox.Root>, 'onCheckedChange'> & {
  onCheckedChange?: (checked: boolean) => void;
};

/** shadcn Checkbox on Radix: a checked box glows (design README §1.3). */
export function Checkbox({ className, onCheckedChange, ...props }: CheckboxProps) {
  return (
    <RadixCheckbox.Root
      className={cn(
        'border-border-strong bg-bg data-[state=checked]:bg-accent data-[state=checked]:border-accent data-[state=checked]:glow-selected data-[state=indeterminate]:bg-accent data-[state=indeterminate]:border-accent inline-flex size-4 shrink-0 items-center justify-center rounded-sm border text-white',
        className,
      )}
      {...(onCheckedChange
        ? {
            onCheckedChange: (checked: boolean | 'indeterminate') => {
              onCheckedChange(checked === true);
            },
          }
        : {})}
      {...props}
    >
      <RadixCheckbox.Indicator>
        {props.checked === 'indeterminate' ? (
          <Minus aria-hidden="true" className="size-3" strokeWidth={3} />
        ) : (
          <Check aria-hidden="true" className="size-3" strokeWidth={3} />
        )}
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  );
}
