/** Wall-clock ↔ instant conversion in a named IANA time zone, with `Intl` only (no date library, 04 §9). */

function wallParts(
  instant: Date,
  timeZone: string,
): Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

const two = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of an instant on the calendar of `timeZone`. */
export function dateInZone(instant: Date, timeZone: string): string {
  const p = wallParts(instant, timeZone);
  return `${String(p.year).padStart(4, '0')}-${two(p.month)}-${two(p.day)}`;
}

/** `YYYY-MM-DDTHH:mm` of an instant on the wall clock of `timeZone`. */
export function wallTimeInZone(instant: Date, timeZone: string): string {
  const p = wallParts(instant, timeZone);
  return `${dateInZone(instant, timeZone)}T${two(p.hour)}:${two(p.minute)}`;
}

/** The instant at which the wall clock of `timeZone` reads `wall` (`YYYY-MM-DDTHH:mm`). */
export function instantFromWallTime(wall: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wall);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  if (Number.isNaN(asUtc)) return null;
  // Two passes settle the offset, also across a daylight-saving change.
  let guess = asUtc;
  for (let pass = 0; pass < 2; pass += 1) {
    const p = wallParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += asUtc - shown;
  }
  const result = new Date(guess);
  return wallTimeInZone(result, timeZone) === wall ? result : null;
}

/** Adds whole days to a `YYYY-MM-DD` date. */
export function addDays(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const result = new Date(Date.UTC(y, m - 1, d + days));
  return `${String(result.getUTCFullYear()).padStart(4, '0')}-${two(result.getUTCMonth() + 1)}-${two(result.getUTCDate())}`;
}

export function isIsoDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  return addDays(text, 0) === text;
}
