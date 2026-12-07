import type { ReactNode } from 'react';

/** A label, the control and an optional hint, stacked. */
export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}
