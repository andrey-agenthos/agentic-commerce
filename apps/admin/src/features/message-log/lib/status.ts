import type { Message } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';

/** Status chip colours (design: colour only for status). */
export const STATUS_TONE: Record<Message['status'], StatusTone> = {
  draft: 'neutral',
  queued: 'info',
  scheduled: 'info',
  sending: 'info',
  sent: 'ok',
  delivered: 'ok',
  bounced: 'bad',
  failed: 'bad',
  dropped: 'warn',
  expired: 'neutral',
};
