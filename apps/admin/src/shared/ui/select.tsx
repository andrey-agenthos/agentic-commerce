import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

export type SelectOption = {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  /** Before the label, in the list and in the closed field. */
  icon?: ReactNode;
  /** A second line in the list only; the closed field shows the label. */
  description?: string;
  /** Heading above the options that share it; those options stand next to each other. */
  group?: string;
};

type Section = { group: string | undefined; options: SelectOption[] };

function sectionsOf(options: readonly SelectOption[]): Section[] {
  const sections: Section[] = [];
  for (const option of options) {
    const last = sections.at(-1);
    if (last && last.group === option.group) last.options.push(option);
    else sections.push({ group: option.group, options: [option] });
  }
  return sections;
}

function Item({ option }: { option: SelectOption }) {
  return (
    <RadixSelect.Item
      value={option.value === '' ? EMPTY : option.value}
      {...(option.disabled === undefined ? {} : { disabled: option.disabled })}
      className="data-[highlighted]:bg-subtle relative flex min-h-8 cursor-default flex-col justify-center rounded-md py-1 pr-8 pl-2.5 text-sm outline-none select-none data-[disabled]:opacity-50"
    >
      <RadixSelect.ItemText>
        {option.icon === undefined ? (
          option.label
        ) : (
          <span className="flex items-center gap-2">
            <span className="text-muted-fg flex size-4 shrink-0 items-center">{option.icon}</span>
            {option.label}
          </span>
        )}
      </RadixSelect.ItemText>
      {option.description === undefined ? null : (
        // Starts under the label, not under the icon, so it reads as part of its option.
        <span className={cn('text-muted-fg text-xs', option.icon === undefined ? '' : 'pl-6')}>
          {option.description}
        </span>
      )}
      <RadixSelect.ItemIndicator className="absolute right-2">
        <Check aria-hidden="true" className="size-4" />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  );
}

type SelectProps = {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  onBlur?: () => void;
  invalid?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/**
 * shadcn Select on Radix (FE-48a): the only dropdown. Radix forbids an empty-string item value,
 * so a "none" option uses a sentinel the caller never sees.
 */
const EMPTY = '__empty__';

export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  id,
  name,
  disabled,
  required,
  onBlur,
  invalid,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  'aria-invalid': ariaInvalid,
}: SelectProps) {
  return (
    <RadixSelect.Root
      // Without a "none" option an empty value shows the placeholder.
      value={value === '' && options.some((option) => option.value === '') ? EMPTY : value}
      onValueChange={(next) => {
        onValueChange(next === EMPTY ? '' : next);
      }}
      {...(name === undefined ? {} : { name })}
      {...(disabled === undefined ? {} : { disabled })}
      {...(required === undefined ? {} : { required })}
    >
      <RadixSelect.Trigger
        {...(id === undefined ? {} : { id })}
        {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
        {...(onBlur === undefined ? {} : { onBlur })}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
        aria-invalid={invalid || ariaInvalid ? true : undefined}
        className={cn(
          'border-border-strong bg-bg data-[placeholder]:text-muted-fg focus:border-accent focus:glow-focus aria-[invalid=true]:border-bad-dot flex h-8 w-full items-center justify-between gap-2 rounded-md border px-2.5 text-sm outline-none disabled:opacity-50',
          className,
        )}
      >
        <RadixSelect.Value {...(placeholder === undefined ? {} : { placeholder })} />
        <RadixSelect.Icon>
          <ChevronDown aria-hidden="true" className="text-muted-fg size-4" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className="bg-bg border-border z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border p-1 shadow-lg"
        >
          <RadixSelect.Viewport>
            {sectionsOf(options).map((section, index) =>
              section.group === undefined ? (
                section.options.map((option) => <Item key={option.value} option={option} />)
              ) : (
                <RadixSelect.Group
                  key={section.group}
                  className={index === 0 ? '' : 'border-border mt-1.5 border-t pt-1.5'}
                >
                  <RadixSelect.Label className="text-fg px-2.5 py-1 text-xs font-semibold">
                    {section.group}
                  </RadixSelect.Label>
                  {section.options.map((option) => (
                    <Item key={option.value} option={option} />
                  ))}
                </RadixSelect.Group>
              ),
            )}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
