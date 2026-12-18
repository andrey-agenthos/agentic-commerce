import type { ComponentProps } from 'react';

// FE-48a: the one place the page renders a native text field. The hosted checkout has no
// Radix dependency (BR-F30-13 keeps third-party code off the page); a plain styled input is
// the control here, as Input is in the dashboard's shared/ui.

export function Input(props: ComponentProps<'input'>) {
  return <input className="hc-input" {...props} />;
}
