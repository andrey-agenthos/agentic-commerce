import type { TaxExemption } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';

export const EXEMPTION_TONE: Record<TaxExemption['status'], StatusTone> = {
  pending_review: 'warn',
  active: 'ok',
  expired: 'neutral',
  rejected: 'bad',
  revoked: 'bad',
};

const DAY_MS = 86_400_000;
/** §12.5: an active exemption that ends within this many days says so. */
export const WARN_DAYS = 30;

/** Whole days until an active exemption ends, when that is soon enough to say; else null. */
export function daysLeft(row: TaxExemption, today: string): number | null {
  if (row.status !== 'active' || row.valid_until === null) return null;
  const days = Math.round((Date.parse(row.valid_until) - Date.parse(today)) / DAY_MS);
  return days >= 0 && days <= WARN_DAYS ? days : null;
}

/** Rejected and revoked exemptions are closed; an expired one can still be extended. */
export const isEditable = (row: TaxExemption) =>
  row.status === 'active' || row.status === 'pending_review' || row.status === 'expired';
