// Times of one-time emails are chosen and shown in the store's time zone, not the reader's.

export type Wall = { date: string; time: string };

/** The clock of the store at an instant: `YYYY-MM-DD` and `HH:mm`. */
export function toStoreTime(instant: Date, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  };
}

/** The instant the store's clock shows that date and time (an hour skipped by DST moves on). */
export function fromStoreTime({ date, time }: Wall, timeZone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let guess = wanted;
  // Twice: the first correction may cross a change of the clocks.
  for (let i = 0; i < 2; i += 1) {
    const shown = toStoreTime(new Date(guess), timeZone);
    guess += wanted - Date.parse(`${shown.date}T${shown.time}:00Z`);
  }
  return new Date(guess);
}

/** Every quarter of an hour, `00:00` to `23:45`. */
export const QUARTER_HOURS: readonly string[] = Array.from({ length: 96 }, (_, index) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(index / 4))}:${pad((index % 4) * 15)}`;
});
