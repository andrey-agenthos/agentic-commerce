import type { StockTransfer } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';
import { transferMessages as m } from './transfer-messages';

type Status = StockTransfer['status'];

export const TRANSFER_STATUS: Record<
  Status,
  { label: (typeof m.status)[Status]; tone: StatusTone }
> = {
  draft: { label: m.status.draft, tone: 'neutral' },
  in_transit: { label: m.status.in_transit, tone: 'info' },
  partially_received: { label: m.status.partially_received, tone: 'warn' },
  received: { label: m.status.received, tone: 'ok' },
  cancelled: { label: m.status.cancelled, tone: 'neutral' },
};

/** On its way after the day it was expected (`today` is `YYYY-MM-DD`). */
export function isOverdue(transfer: StockTransfer, today: string): boolean {
  return (
    (transfer.status === 'in_transit' || transfer.status === 'partially_received') &&
    transfer.expected_arrival_on !== null &&
    transfer.expected_arrival_on < today
  );
}

export const remainingUnits = (transfer: StockTransfer): number =>
  transfer.lines.reduce((sum, line) => sum + line.quantity_remaining, 0);
