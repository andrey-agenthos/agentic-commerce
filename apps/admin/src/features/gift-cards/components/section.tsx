import type { ReactNode } from 'react';

/** A flat bordered panel of an editor page with its heading (design README §7). */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="border-border bg-bg flex flex-col gap-4 rounded-md border p-4"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A label above its control, with an optional hint under it. */
export function Labeled({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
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
