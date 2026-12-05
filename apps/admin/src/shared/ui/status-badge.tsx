import type { ReactNode } from 'react';
import { cn } from './cn';

export type StatusTone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

const TONE: Record<StatusTone, { badge: string; dot: string }> = {
  ok: { badge: 'bg-ok-bg text-ok-fg', dot: 'bg-ok-dot' },
  warn: { badge: 'bg-warn-bg text-warn-fg', dot: 'bg-warn-dot' },
  bad: { badge: 'bg-bad-bg text-bad-fg', dot: 'bg-bad-dot' },
  info: { badge: 'bg-info-bg text-info-fg', dot: 'bg-info-dot' },
  neutral: { badge: 'bg-subtle text-muted-fg', dot: 'bg-border-strong' },
};

type StatusBadgeProps = { tone: StatusTone; children: ReactNode; className?: string };

/** Colour only where it means something: a tinted pill with a dot; draft and archived stay grey. */
export function StatusBadge({ tone, children, className }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
        TONE[tone].badge,
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', TONE[tone].dot)} />
      {children}
    </span>
  );
}
