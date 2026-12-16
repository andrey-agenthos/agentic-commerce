// The Gantt view of promotions (F13 §12.1 "Calendar toggle"): which promotions run in a period,
// where their bars start and end, and which overlap an exclusive promotion in a shared channel.
import { addDays, dateInZone } from '../../../shared/inputs';

export type CalendarPromotion = {
  id: string;
  name: string;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  is_exclusive: boolean;
  channel_ids: readonly string[];
};

export type Period = { view: 'week' | 'month'; days: string[] };

/** The days of the week (Monday first) or month containing `date` (`YYYY-MM-DD`). */
export function periodOf(view: 'week' | 'month', date: string): Period {
  if (view === 'week') {
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addDays(date, -weekday);
    return { view, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
  }
  const first = `${date.slice(0, 8)}01`;
  const days: string[] = [];
  for (let day = first; day.slice(0, 7) === first.slice(0, 7); day = addDays(day, 1))
    days.push(day);
  return { view, days };
}

/** The date of the next or previous period. */
export function shiftPeriod(view: 'week' | 'month', date: string, direction: 1 | -1): string {
  if (view === 'week') return addDays(date, 7 * direction);
  const [year = 0, month = 1] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + direction, 1));
  return next.toISOString().slice(0, 10);
}

export type Bar = {
  promotion: CalendarPromotion;
  /** Column index of the first and last day in the period (inclusive). */
  from: number;
  to: number;
  openEnded: boolean;
  conflict: boolean;
};

const RUNNING = new Set(['scheduled', 'active', 'paused', 'ended']);

/** Bars of the promotions that run at least one day of the period, in the store's time zone. */
export function barsOf(
  promotions: readonly CalendarPromotion[],
  period: Period,
  timeZone: string,
): Bar[] {
  const first = period.days[0] ?? '';
  const last = period.days[period.days.length - 1] ?? '';
  const spans = promotions.flatMap((promotion) => {
    if (!RUNNING.has(promotion.status) && promotion.starts_at === null) return [];
    if (promotion.status === 'archived') return [];
    const startInstant = promotion.starts_at ?? promotion.started_at;
    if (startInstant === null) return [];
    const endInstant = promotion.ends_at ?? promotion.ended_at;
    const start = dateInZone(new Date(startInstant), timeZone);
    const end = endInstant === null ? null : dateInZone(new Date(endInstant), timeZone);
    if (start > last || (end !== null && end < first)) return [];
    return [{ promotion, start, end }];
  });
  return spans.map(({ promotion, start, end }) => {
    const from = Math.max(0, period.days.indexOf(start < first ? first : start));
    const to = end === null || end > last ? period.days.length - 1 : period.days.indexOf(end);
    const conflict = spans.some(
      (other) =>
        other.promotion.id !== promotion.id &&
        (other.promotion.is_exclusive || promotion.is_exclusive) &&
        other.promotion.channel_ids.some((id) => promotion.channel_ids.includes(id)) &&
        other.start <= (end ?? '9999-12-31') &&
        (other.end ?? '9999-12-31') >= start,
    );
    return { promotion, from, to, openEnded: end === null, conflict };
  });
}
