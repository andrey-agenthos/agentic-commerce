import type { EnvironmentType } from '@commerce/contracts';
import { useT } from '../../shared/i18n';
import { cn, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';

const TONE: Record<EnvironmentType, string> = {
  production: 'bg-subtle text-fg',
  staging: 'bg-warn-bg text-warn-fg',
  development: 'bg-info-bg text-info-fg',
  sandbox: 'bg-sandbox-bg text-sandbox-fg',
};

const DOT: Record<EnvironmentType, string> = {
  production: 'bg-bad-dot',
  staging: 'bg-warn-dot',
  development: 'bg-info-dot',
  sandbox: 'bg-sandbox-dot',
};

type EnvironmentPillProps = { type: EnvironmentType };

/** The environment type as text plus a coloured dot: colour is never the only signal (F25 12.3). */
export function EnvironmentPill({ type }: EnvironmentPillProps) {
  const t = useT();
  const { collapsed } = useSidebar();
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
        TONE[type],
      )}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${DOT[type]}`} />
      <span className={cn(collapsed && 'sr-only')}>{t(shellMessages.env[type])}</span>
    </span>
  );
}
