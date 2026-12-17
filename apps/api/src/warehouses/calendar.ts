import { db, sql } from '@commerce/db';
import type { Holiday, WarehouseCalendar } from '../shipping/calendar.js';

// F10 §5.1 the processing calendar of warehouses, as F17 estimates (§8.9) and F10 click & collect
// (§8.20) read it. Runs in the caller's scope.

type CalendarRow = {
  id: string;
  timezone: string;
  fulfillment_cutoff_time: string | null;
  processing_days: number;
  business_days: number[];
  holidays: Record<string, unknown>[] | null;
  address: Record<string, unknown> | null;
};

/** A stored holiday entry; the legacy `recurring` key counts as `month_day`. */
export function holidayOf(entry: Record<string, unknown>): Holiday {
  const date = entry['date'];
  const monthDay = entry['month_day'] ?? entry['recurring'];
  return {
    date: typeof date === 'string' ? date : undefined,
    month_day: typeof monthDay === 'string' ? monthDay : undefined,
  };
}

/** The calendars of the warehouses (raw uuids); deleted or unknown ids are missing. */
export async function warehouseCalendars(
  ids: readonly string[],
): Promise<Map<string, WarehouseCalendar>> {
  const out = new Map<string, WarehouseCalendar>();
  if (ids.length === 0) return out;
  const found = await db.execute<CalendarRow>(sql`
    select id, timezone, fulfillment_cutoff_time::text as fulfillment_cutoff_time, processing_days,
      business_days, holidays, address
    from warehouse
    where deleted_at is null and id in (${sql.join(
      [...new Set(ids)].map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  for (const row of found.rows) {
    out.set(row.id, {
      id: row.id,
      timezone: row.timezone,
      cutoff: row.fulfillment_cutoff_time,
      processingDays: row.processing_days,
      businessDays: row.business_days.map(Number),
      holidays: (row.holidays ?? []).map(holidayOf),
      address: row.address,
    });
  }
  return out;
}
