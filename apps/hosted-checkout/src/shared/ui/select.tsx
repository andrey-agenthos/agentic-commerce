import type { ComponentProps } from 'react';

// FE-48a: the one place the page renders a native select. The hosted checkout loads no Radix or
// other third-party code (BR-F30-13, F30 build note), so the shared/ui wrapper is the native
// control with the page's styling, as Input is.

export type SelectOption = { value: string; label: string };

export function Select({
  options,
  ...props
}: Omit<ComponentProps<'select'>, 'children'> & { options: readonly SelectOption[] }) {
  return (
    <select className="hc-input" {...props}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
