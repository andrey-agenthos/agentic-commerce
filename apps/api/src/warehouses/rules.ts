import {
  MAX_INTERVALS_PER_DAY,
  MAX_OPENING_EXCEPTIONS,
  MAX_WAREHOUSE_HOLIDAYS,
  WEEKDAYS,
  warehouseError,
} from '@commerce/contracts';
import { invalid } from '../attributes/support.js';

// F10 §5.1.1, §5.1.2 and §6.1: validation of the warehouse value objects. Pure functions.

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_DAY = /^\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

function realDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

type Interval = { open: string; close: string };

function intervals(value: unknown, field: string): Interval[] {
  if (!Array.isArray(value)) throw invalid(field, 'invalid_intervals');
  if (value.length > MAX_INTERVALS_PER_DAY) throw invalid(field, 'too_many_intervals');
  const out: Interval[] = [];
  for (const [index, raw] of value.entries()) {
    const path = `${field}[${String(index)}]`;
    if (raw === null || typeof raw !== 'object') throw invalid(path, 'invalid_interval');
    const { open, close } = raw as Record<string, unknown>;
    if (typeof open !== 'string' || !TIME.test(open)) throw invalid(`${path}.open`, 'invalid_time');
    if (typeof close !== 'string' || !(TIME.test(close) || close === '24:00')) {
      throw invalid(`${path}.close`, 'invalid_time');
    }
    if (minutes(open) >= minutes(close)) throw invalid(path, 'open_not_before_close');
    out.push({ open, close });
  }
  out.sort((a, b) => minutes(a.open) - minutes(b.open));
  for (let i = 1; i < out.length; i += 1) {
    const previous = out[i - 1] as Interval;
    if (minutes((out[i] as Interval).open) < minutes(previous.close)) {
      throw invalid(field, 'overlapping_intervals');
    }
  }
  return out;
}

export type OpeningHours = {
  regular?: Record<string, Interval[]>;
  exceptions?: { date: string; intervals: Interval[]; note?: string }[];
  note?: string;
};

/** F10 §5.1.1; returns the normalized value (intervals sorted). */
export function checkOpeningHours(value: Record<string, unknown>): OpeningHours {
  const allowed = new Set(['regular', 'exceptions', 'note']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw invalid(`opening_hours.${key}`, 'unknown_key');
  }
  const out: OpeningHours = {};
  if (value['regular'] !== undefined) {
    const regular = value['regular'];
    if (regular === null || typeof regular !== 'object' || Array.isArray(regular)) {
      throw invalid('opening_hours.regular', 'invalid');
    }
    const days: Record<string, Interval[]> = {};
    for (const [day, raw] of Object.entries(regular)) {
      if (!(WEEKDAYS as readonly string[]).includes(day)) {
        throw invalid(`opening_hours.regular.${day}`, 'unknown_weekday');
      }
      days[day] = intervals(raw, `opening_hours.regular.${day}`);
    }
    out.regular = days;
  }
  if (value['exceptions'] !== undefined) {
    const raw = value['exceptions'];
    if (!Array.isArray(raw)) throw invalid('opening_hours.exceptions', 'invalid');
    if (raw.length > MAX_OPENING_EXCEPTIONS) throw invalid('opening_hours.exceptions', 'too_many');
    const seen = new Set<string>();
    out.exceptions = raw.map((entry: unknown, index) => {
      const path = `opening_hours.exceptions[${String(index)}]`;
      const item = (entry ?? {}) as Record<string, unknown>;
      const date = item['date'];
      if (typeof date !== 'string' || !DATE.test(date))
        throw invalid(`${path}.date`, 'invalid_date');
      const [y, m, d] = date.split('-').map(Number) as [number, number, number];
      if (!realDate(y, m, d)) throw invalid(`${path}.date`, 'invalid_date');
      if (seen.has(date)) throw invalid(`${path}.date`, 'duplicate');
      seen.add(date);
      const note = item['note'];
      if (note !== undefined && (typeof note !== 'string' || note.length > 500)) {
        throw invalid(`${path}.note`, 'too_long');
      }
      return {
        date,
        intervals: intervals(item['intervals'] ?? [], `${path}.intervals`),
        ...(typeof note === 'string' ? { note } : {}),
      };
    });
  }
  if (value['note'] !== undefined) {
    if (typeof value['note'] !== 'string' || value['note'].length > 500) {
      throw invalid('opening_hours.note', 'too_long');
    }
    out.note = value['note'];
  }
  return out;
}

export type Holiday = { date: string; name: string } | { month_day: string; name: string };

/** F10 §5.1.2; a legacy `recurring: "MM-DD"` key is read as `month_day`. */
export function checkHolidays(value: readonly Record<string, unknown>[]): Holiday[] {
  if (value.length > MAX_WAREHOUSE_HOLIDAYS) throw invalid('holidays', 'too_many');
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const path = `holidays[${String(index)}]`;
    const name = entry['name'];
    if (typeof name !== 'string' || name.trim() === '' || name.length > 100) {
      throw invalid(`${path}.name`, 'invalid_name');
    }
    const monthDay = entry['month_day'] ?? entry['recurring'];
    const date = entry['date'];
    if ((date === undefined) === (monthDay === undefined)) {
      throw invalid(path, 'date_or_month_day');
    }
    let key: string;
    let holiday: Holiday;
    if (date !== undefined) {
      if (typeof date !== 'string' || !DATE.test(date))
        throw invalid(`${path}.date`, 'invalid_date');
      const [y, m, d] = date.split('-').map(Number) as [number, number, number];
      if (!realDate(y, m, d)) throw invalid(`${path}.date`, 'invalid_date');
      key = date;
      holiday = { date, name: name.trim() };
    } else {
      if (typeof monthDay !== 'string' || !MONTH_DAY.test(monthDay)) {
        throw invalid(`${path}.month_day`, 'invalid_month_day');
      }
      const [m, d] = monthDay.split('-').map(Number) as [number, number];
      // 2000 is a leap year, so 02-29 is allowed as a recurring day.
      if (!realDate(2000, m, d)) throw invalid(`${path}.month_day`, 'invalid_month_day');
      key = monthDay;
      holiday = { month_day: monthDay, name: name.trim() };
    }
    if (seen.has(key)) throw invalid(path, 'duplicate');
    seen.add(key);
    return holiday;
  });
}

export function checkTimezone(value: string, field = 'timezone'): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw invalid(field, 'invalid_timezone');
  }
  return value;
}

export function checkCutoff(value: string, field = 'fulfillment_cutoff_time'): string {
  if (!TIME.test(value)) throw invalid(field, 'invalid_time');
  return value;
}

export function normalizeBusinessDays(days: readonly number[]): number[] {
  const unique = [...new Set(days)].sort((a, b) => a - b);
  if (unique.length === 0 || unique.some((day) => day < 1 || day > 7)) {
    throw invalid('business_days', 'invalid_days');
  }
  return unique;
}

export function normalizePhone(value: string, field = 'phone'): string {
  const cleaned = value.replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) throw invalid(field, 'invalid_phone');
  return cleaned;
}

export function checkEmail(value: string, field = 'email'): string {
  const trimmed = value.trim();
  if (trimmed.length > 254 || !EMAIL.test(trimmed)) throw invalid(field, 'invalid_email');
  return trimmed;
}

export const textOrNull = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** BR-F10-03: a pickup point needs a locatable address and published regular hours. */
export function assertPickupReady(input: {
  option: string;
  address: Record<string, unknown>;
  latitude: number | null;
  longitude: number | null;
  openingHours: OpeningHours;
}): void {
  if (input.option === 'disabled') return;
  const located = input.latitude !== null && input.longitude !== null;
  const a = input.address;
  if (!located && (!a['postal_code'] || !a['city'] || !a['country'])) {
    throw invalid('address.postal_code', 'pickup_address_incomplete');
  }
  const published = Object.values(input.openingHours.regular ?? {}).some((day) => day.length > 0);
  if (!published) throw warehouseError('PICKUP_HOURS_REQUIRED', 'opening_hours');
}

/** F10 §5.1.2 convenience templates: fixed-date national holidays (moveable feasts are not included). */
const HOLIDAY_TEMPLATES: Readonly<Record<string, readonly [string, string][]>> = {
  BA: [
    ['01-01', 'New Year'],
    ['01-02', 'New Year (second day)'],
    ['05-01', 'Labour Day'],
    ['05-02', 'Labour Day (second day)'],
    ['11-25', 'Statehood Day'],
  ],
  HR: [
    ['01-01', 'New Year'],
    ['01-06', 'Epiphany'],
    ['05-01', 'Labour Day'],
    ['05-30', 'Statehood Day'],
    ['06-22', 'Anti-Fascist Struggle Day'],
    ['08-05', 'Victory Day'],
    ['08-15', 'Assumption Day'],
    ['11-01', 'All Saints Day'],
    ['11-18', 'Remembrance Day'],
    ['12-25', 'Christmas Day'],
    ['12-26', 'Saint Stephen Day'],
  ],
  RS: [
    ['01-01', 'New Year'],
    ['01-02', 'New Year (second day)'],
    ['01-07', 'Orthodox Christmas'],
    ['02-15', 'Statehood Day'],
    ['02-16', 'Statehood Day (second day)'],
    ['05-01', 'Labour Day'],
    ['05-02', 'Labour Day (second day)'],
    ['11-11', 'Armistice Day'],
  ],
  DE: [
    ['01-01', 'New Year'],
    ['05-01', 'Labour Day'],
    ['10-03', 'German Unity Day'],
    ['12-25', 'Christmas Day'],
    ['12-26', 'Second Day of Christmas'],
  ],
};

export function holidayTemplate(country: string, year: number): Holiday[] | undefined {
  const entries = HOLIDAY_TEMPLATES[country.toUpperCase()];
  return entries?.map(([monthDay, name]) => ({ date: `${String(year)}-${monthDay}`, name }));
}
