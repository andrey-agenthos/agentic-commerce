import type { ReturnListItem } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { returnMessages as m } from '../lib/return-messages';
import { isOpenReturn } from './return-resolution';

const DAY_MS = 86_400_000;
/** §12.5: an open return older than this is overdue. */
const SLA_DAYS = 7;

/** What the lines are resolved with; different ones show as "Mixed". */
export function ReturnResolutionLabel({ item }: { item: ReturnListItem }) {
  const t = useT();
  const [first, ...rest] = new Set(item.lines.map((line) => line.resolution));
  if (first === undefined) return null;
  return <span>{rest.length > 0 ? t(m.mixed) : t(m.resolution[first])}</span>;
}

/** Days since the request while the return is open, red past the SLA. */
export function ReturnAge({ item, now }: { item: ReturnListItem; now: number }) {
  const t = useT();
  if (!isOpenReturn(item)) return null;
  const days = Math.max(0, Math.floor((now - Date.parse(item.requested_at)) / DAY_MS));
  return (
    <span className={days >= SLA_DAYS ? 'text-bad-fg font-medium' : undefined}>
      {t(m.ageDays, { count: days })}
    </span>
  );
}
