import type { ComponentProps } from 'react';
import { Select } from '../ui';

/** Every half hour of the day; a stored value off the grid stays selectable. */
const TIMES = Array.from(
  { length: 48 },
  (_, index) => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`,
);

type TimeSelectProps = Omit<ComponentProps<typeof Select>, 'options'> & {
  /** Label of the "no time" option; without it a time is required. */
  noneLabel?: string;
};

/** A time of day, `HH:MM`, chosen from a list instead of typed. */
export function TimeSelect({ noneLabel, value, ...props }: TimeSelectProps) {
  const times = value === '' || TIMES.includes(value) ? TIMES : [...TIMES, value].sort();
  return (
    <Select
      {...props}
      value={value}
      options={[
        ...(noneLabel === undefined ? [] : [{ value: '', label: noneLabel }]),
        ...times.map((time) => ({ value: time, label: time })),
      ]}
    />
  );
}
