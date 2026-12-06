// The form edits opening hours as one text line per weekday ("09:00-13:00, 14:00-18:00").
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
type Interval = { open: string; close: string };

/** `09:00-13:00, 14:00-18:00` → intervals; undefined when the text is not in that form. */
export function parseIntervals(text: string): Interval[] | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  const out: Interval[] = [];
  for (const part of trimmed.split(',')) {
    const match = /^\s*(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})\s*$/.exec(part);
    if (!match) return undefined;
    out.push({ open: match[1] as string, close: match[2] as string });
  }
  return out;
}

export function formatIntervals(intervals: readonly Interval[] | undefined): string {
  return (intervals ?? []).map((i) => `${i.open}-${i.close}`).join(', ');
}

/** The weekday lines of a form → `opening_hours.regular`; the keys outside it (exceptions, note) stay. */
export function toOpeningHours(
  lines: Record<Weekday, string>,
  previous: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const regular: Record<string, Interval[]> = {};
  for (const day of WEEKDAYS) {
    const parsed = parseIntervals(lines[day]);
    if (!parsed) return undefined;
    if (parsed.length > 0) regular[day] = parsed;
  }
  return { ...previous, regular };
}

export function fromOpeningHours(hours: Record<string, unknown>): Record<Weekday, string> {
  const regular = (hours['regular'] ?? {}) as Partial<Record<Weekday, Interval[]>>;
  return Object.fromEntries(WEEKDAYS.map((day) => [day, formatIntervals(regular[day])])) as Record<
    Weekday,
    string
  >;
}
