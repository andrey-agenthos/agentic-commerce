import type { ConnectionStatus, HealthStatus } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge, type StatusTone } from '../../../shared/ui';
import { integrationsMessages as m } from '../lib/messages';

const STATUS_TONE: Record<ConnectionStatus, StatusTone> = {
  draft: 'neutral',
  pending_authorization: 'info',
  validating: 'info',
  active: 'ok',
  reauthorization_required: 'bad',
  suspended: 'bad',
  disabled: 'neutral',
};

const HEALTH_TONE: Record<HealthStatus, StatusTone> = {
  unknown: 'neutral',
  healthy: 'ok',
  degraded: 'warn',
  error: 'bad',
};

export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  const t = useT();
  return <StatusBadge tone={STATUS_TONE[status]}>{t(m.status[status])}</StatusBadge>;
}

export function HealthBadge({ status }: { status: HealthStatus }) {
  const t = useT();
  return <StatusBadge tone={HEALTH_TONE[status]}>{t(m.health[status])}</StatusBadge>;
}

/** Suspended, needing reauthorization or failing health: the connections the page flags (F24 §12.3). */
export function needsAttention(connection: {
  status: ConnectionStatus;
  health: { status: HealthStatus };
}): boolean {
  return (
    connection.status === 'suspended' ||
    connection.status === 'reauthorization_required' ||
    connection.health.status === 'error'
  );
}
