// F17 §8.9 promised delivery dates and the F10 §8.20 transfer estimate (`F17.estimate_transfer_arrival`):
// business-day arithmetic on a warehouse calendar, in the warehouse's own time zone. Pure; dates are
// `YYYY-MM-DD` strings, times minutes after local midnight, weekdays ISO (1 = Monday).

/** A fixed (`date`) or yearly (`month_day`, `MM-DD`) non-shipping day (F10 §5.1.2). */
export type Holiday = { date?: string | undefined; month_day?: string | undefined };

/** The F10 §5.1 calendar columns of a warehouse. */
export type WarehouseCalendar = {
  id: string;
  timezone: string;
  /** `HH:MM` (or `HH:MM:SS`): orders after this local time start the next business day. */
  cutoff: string | null;
  processingDays: number;
  businessDays: readonly number[];
  holidays: readonly Holiday[];
  /** The ship-from address (01 §5.1), the origin of live carrier rates (F17.8). */
  address?: Record<string, unknown> | null | undefined;
};

/** The shipping facts of a method that §8.9 reads (overrides of the warehouse calendar). */
export type MethodTiming = {
  processingDaysOverride: number | null;
  cutoffOverride: string | null;
  transitDaysMin: number | null;
  transitDaysMax: number | null;
  deliveryWeekdays: readonly number[];
};

/** §8.9 output, snapshotted into the checkout delivery and the order (BR-F17-34). */
export type DeliveryEstimate = {
  ship_by_date: string;
  min_date: string;
  max_date: string;
  processing_days: number;
  transit_days_min: number;
  transit_days_max: number;
  /** Raw uuid of the source warehouse. */
  source_warehouse_id: string;
  cutoff_applied: boolean;
  timezone: string;
};

/** F17 open question 4: v1 moves goods between warehouses in a constant 2 business days. */
export const INTER_WAREHOUSE_TRANSIT_DAYS = 2;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let found = formatters.get(timezone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timezone, found);
  }
  return found;
}

export type LocalClock = { date: string; minutes: number; seconds: number; weekday: number };

/** The wall clock of `instant` in `timezone`. */
export function localClock(instant: Date, timezone: string): LocalClock {
  const parts: Record<string, string> = {};
  for (const part of formatter(timezone).formatToParts(instant)) parts[part.type] = part.value;
  const date = `${parts['year'] ?? '1970'}-${parts['month'] ?? '01'}-${parts['day'] ?? '01'}`;
  const hour = Number(parts['hour'] ?? '0') % 24;
  return {
    date,
    minutes: hour * 60 + Number(parts['minute'] ?? '0'),
    seconds: Number(parts['second'] ?? '0'),
    weekday: weekdayOf(date),
  };
}

const dayMs = 86_400_000;
const utcOf = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** ISO weekday of a calendar date (1 = Monday … 7 = Sunday). */
export function weekdayOf(date: string): number {
  const day = new Date(utcOf(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function addDays(date: string, days: number): string {
  return new Date(utcOf(date) + days * dayMs).toISOString().slice(0, 10);
}

/** `HH:MM[:SS]` → minutes after midnight (`24:00` is 1440). */
export function minutesOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

/** Minutes the zone is ahead of UTC at `instant`. */
function offsetMinutes(instant: Date, timezone: string): number {
  const clock = localClock(instant, timezone);
  const wall = utcOf(clock.date) + clock.minutes * 60_000 + clock.seconds * 1000;
  return Math.round((wall - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

/** The instant at which the wall clock of `timezone` shows `date` + `minutes`. */
export function zonedInstant(date: string, minutes: number, timezone: string): Date {
  const wall = utcOf(date) + minutes * 60_000;
  const first = offsetMinutes(new Date(wall), timezone);
  let instant = wall - first * 60_000;
  const second = offsetMinutes(new Date(instant), timezone);
  if (second !== first) instant = wall - second * 60_000;
  return new Date(instant);
}

export function isHoliday(date: string, holidays: readonly Holiday[]): boolean {
  const monthDay = date.slice(5);
  return holidays.some((entry) => entry.date === date || entry.month_day === monthDay);
}

export type DayRule = (date: string) => boolean;

/** §8.9 `add_business_days`: n = 0 returns `date`. */
export function addBusinessDays(date: string, days: number, isBusiness: DayRule): string {
  let current = date;
  let left = days;
  // A calendar without any business day would never end; two years is the guard.
  for (let guard = 0; left > 0 && guard < 732; guard += 1) {
    current = addDays(current, 1);
    if (isBusiness(current)) left -= 1;
  }
  return current;
}

/** §8.9 `next_business_day`: the first business day after `date`. */
export function nextBusinessDay(date: string, isBusiness: DayRule): string {
  let current = addDays(date, 1);
  for (let guard = 0; !isBusiness(current) && guard < 732; guard += 1) {
    current = addDays(current, 1);
  }
  return current;
}

const shippingDay =
  (calendar: WarehouseCalendar): DayRule =>
  (date) =>
    calendar.businessDays.includes(weekdayOf(date)) && !isHoliday(date, calendar.holidays);

/**
 * The day the order leaves the warehouse: start today, or the next business day when today is not
 * one or the cutoff has passed, then `processing` business days.
 */
export function shipByDate(
  calendar: WarehouseCalendar,
  now: Date,
  overrides: { processingDays?: number | null; cutoff?: string | null } = {},
): { shipBy: string; processing: number; cutoffApplied: boolean } {
  const clock = localClock(now, calendar.timezone);
  const cutoff = overrides.cutoff ?? calendar.cutoff;
  const processing = overrides.processingDays ?? calendar.processingDays;
  const isBusiness = shippingDay(calendar);
  const cutoffApplied = cutoff !== null && clock.minutes > minutesOf(cutoff);
  let start = clock.date;
  if (!isBusiness(start) || cutoffApplied) start = nextBusinessDay(start, isBusiness);
  return { shipBy: addBusinessDays(start, processing, isBusiness), processing, cutoffApplied };
}

/**
 * §8.9 `estimate(m, source_wh, now)`. Null when there is no source warehouse or the method has no
 * transit data (BR-F17-33). Transit counts the method's delivery weekdays and skips the source
 * warehouse's holidays (v1: origin holidays only, open question 3).
 */
export function estimateDelivery(
  method: MethodTiming,
  source: WarehouseCalendar | null,
  now: Date,
): DeliveryEstimate | null {
  if (source === null || method.transitDaysMin === null) return null;
  const { shipBy, processing, cutoffApplied } = shipByDate(source, now, {
    processingDays: method.processingDaysOverride,
    cutoff: method.cutoffOverride,
  });
  const transitMin = method.transitDaysMin;
  const transitMax = Math.max(method.transitDaysMax ?? transitMin, transitMin);
  const carrierDay: DayRule = (date) =>
    method.deliveryWeekdays.includes(weekdayOf(date)) && !isHoliday(date, source.holidays);
  return {
    ship_by_date: shipBy,
    min_date: addBusinessDays(shipBy, transitMin, carrierDay),
    max_date: addBusinessDays(shipBy, transitMax, carrierDay),
    processing_days: processing,
    transit_days_min: transitMin,
    transit_days_max: transitMax,
    source_warehouse_id: source.id,
    cutoff_applied: cutoffApplied,
    timezone: source.timezone,
  };
}

/** The later of two estimates per field (a split order ships with its slowest source, BR-F17-32). */
export function slowest(a: DeliveryEstimate, b: DeliveryEstimate): DeliveryEstimate {
  return a.max_date > b.max_date || (a.max_date === b.max_date && a.min_date >= b.min_date) ? a : b;
}

/**
 * `F17.estimate_transfer_arrival(from_wh, to_wh, now)` (§8.9, §9.10): the day goods sent from
 * `from` arrive at `to` — `from`'s ship-by date plus a constant inter-warehouse transit counted
 * on `from`'s business days (open question 4).
 */
export function estimateTransferArrival(
  from: WarehouseCalendar,
  _to: WarehouseCalendar | null,
  now: Date,
): { ship_by_date: string; arrival_date: string; transit_days: number } {
  const { shipBy } = shipByDate(from, now);
  return {
    ship_by_date: shipBy,
    arrival_date: addBusinessDays(shipBy, INTER_WAREHOUSE_TRANSIT_DAYS, shippingDay(from)),
    transit_days: INTER_WAREHOUSE_TRANSIT_DAYS,
  };
}
