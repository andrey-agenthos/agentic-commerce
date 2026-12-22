import type { Broadcast } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge, type StatusTone } from '../../../shared/ui';
import { broadcastMessages as m } from '../lib/messages';

const TONES: Record<Broadcast['status'], StatusTone> = {
  draft: 'neutral',
  scheduled: 'info',
  sending: 'info',
  paused: 'warn',
  sent: 'ok',
  cancelled: 'neutral',
  failed: 'bad',
};

export function BroadcastStatus({ status }: { status: Broadcast['status'] }) {
  const t = useT();
  return <StatusBadge tone={TONES[status]}>{t(m.status[status])}</StatusBadge>;
}
