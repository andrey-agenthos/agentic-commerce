import type { ComponentProps } from 'react';

// FE-48a: the one place the page renders a native multi-line field; see Input.

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea className="hc-input" {...props} />;
}
