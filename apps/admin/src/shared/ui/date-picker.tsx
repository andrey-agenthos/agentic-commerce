import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { cn } from './cn';
import { inputClass } from './input';
import { Popover } from './popover';

type DatePickerProps = {
  /** An ISO date, `YYYY-MM-DD`, or '' for none. */
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  onBlur?: () => void;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true | undefined;
};

function parse(value: string): Date | undefined {
  const [y, m, d] = value.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : undefined;
}

function format(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** One month of days on the tokens; `value` and what it reports are `YYYY-MM-DD` ('' for none). */
export function Calendar({
  value,
  onSelect,
}: {
  value: string;
  onSelect: (value: string) => void;
}) {
  const selected = parse(value);
  return (
    <DayPicker
      mode="single"
      {...(selected ? { selected, defaultMonth: selected } : {})}
      onSelect={(date) => {
        onSelect(date ? format(date) : '');
      }}
      classNames={{
        root: 'text-sm',
        months: 'flex flex-col gap-2',
        month_caption: 'flex h-8 items-center justify-center font-medium',
        nav: 'absolute inset-x-0 top-0 flex h-8 items-center justify-between',
        month_grid: 'w-full border-collapse',
        weekday: 'text-muted-fg size-8 text-xs font-normal',
        day: 'p-0 text-center',
        day_button: 'hover:bg-subtle size-8 rounded-md',
        selected: '[&>button]:bg-accent [&>button]:text-white [&>button]:glow-selected',
        today: 'font-semibold',
        outside: 'text-muted-fg opacity-50',
      }}
      className="relative"
    />
  );
}

/** shadcn date picker (Calendar in a Popover, FE-48a): replaces `<input type="date">`. */
export function DatePicker({
  value,
  onChange,
  placeholder,
  id,
  disabled,
  className,
  'aria-label': ariaLabel,
  ...rest
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = parse(value);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button
          type="button"
          {...rest}
          {...(id === undefined ? {} : { id })}
          {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
          {...(disabled === undefined ? {} : { disabled })}
          className={cn(
            inputClass,
            'flex items-center justify-between gap-2 text-left disabled:opacity-50',
            className,
          )}
        >
          <span className={cn('num', !selected && 'text-muted-fg')}>
            {selected ? value : (placeholder ?? '')}
          </span>
          <CalendarDays aria-hidden="true" className="text-muted-fg size-4" />
        </button>
      }
    >
      <Calendar
        value={value}
        onSelect={(date) => {
          onChange(date);
          setOpen(false);
        }}
      />
    </Popover>
  );
}
