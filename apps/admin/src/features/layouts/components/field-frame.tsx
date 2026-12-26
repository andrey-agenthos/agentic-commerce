import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { cn } from '../../../shared/ui';
import { layoutsMessages as m } from '../lib/messages';

/** Label, control, help, counter and problem of a generated field. */
export function FieldFrame({
  id,
  label,
  required = false,
  help,
  problem,
  count,
  max,
  children,
}: {
  /** The control the label names; without one the label names the group. */
  id?: string | undefined;
  label: string;
  required?: boolean;
  help?: string | undefined;
  problem?: string | undefined;
  /** Characters used, shown as `42/60` when the field has a limit. */
  count?: number | undefined;
  max?: number | undefined;
  children: ReactNode;
}) {
  const t = useT();
  const text = required ? t(m.fields.required, { name: label }) : label;
  return (
    <div
      className="flex flex-col gap-1"
      {...(id === undefined ? { role: 'group', 'aria-label': label } : {})}
    >
      <div className="flex items-baseline justify-between gap-3 text-sm">
        {id === undefined ? (
          <span className="font-medium">{text}</span>
        ) : (
          <label htmlFor={id} className="font-medium">
            {text}
          </label>
        )}
        {count !== undefined && max !== undefined ? (
          <span className={cn('num text-xs', count > max ? 'text-bad-fg' : 'text-muted-fg')}>
            {t(m.fields.counter, { count, max })}
          </span>
        ) : null}
      </div>
      {children}
      {help === undefined ? null : <p className="text-muted-fg text-xs">{help}</p>}
      {problem === undefined ? null : (
        <p role="alert" className="text-bad-fg text-xs">
          {problem}
        </p>
      )}
    </div>
  );
}
