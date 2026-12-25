import type { Stocktake, StocktakeDetail } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';
import { stocktakeMessages as m } from './stocktake-messages';

type Status = Stocktake['status'];
export type StocktakeLine = StocktakeDetail['lines'][number];
type LineStatus = StocktakeLine['status'];

export const STOCKTAKE_STATUS: Record<
  Status,
  { label: (typeof m.status)[Status]; tone: StatusTone }
> = {
  draft: { label: m.status.draft, tone: 'neutral' },
  counting: { label: m.status.counting, tone: 'info' },
  review: { label: m.status.review, tone: 'warn' },
  completed: { label: m.status.completed, tone: 'ok' },
  cancelled: { label: m.status.cancelled, tone: 'neutral' },
};

export const LINE_STATUS: Record<
  LineStatus,
  { label: (typeof m.line)[LineStatus]; tone: StatusTone }
> = {
  pending: { label: m.line.pending, tone: 'neutral' },
  counted: { label: m.line.counted, tone: 'ok' },
  recount_requested: { label: m.line.recount_requested, tone: 'warn' },
  accepted: { label: m.line.accepted, tone: 'ok' },
  skipped: { label: m.line.skipped, tone: 'neutral' },
};

export const isUncounted = (line: StocktakeLine): boolean =>
  line.status === 'pending' || line.status === 'recount_requested';

/** `+3`, `-2` or `0`. */
export const signed = (value: number): string => (value > 0 ? `+${String(value)}` : String(value));
