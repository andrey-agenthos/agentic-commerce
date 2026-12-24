import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../i18n';
import { Button } from '../ui/button';
import { Calendar } from '../ui/date-picker';
import { Input } from '../ui/input';
import { Popover } from '../ui/popover';
import { addDays, dateInZone, instantFromWallTime, isIsoDate, wallTimeInZone } from './date-time';
import { inputMessages } from './messages';
import { TimeSelect } from './time-select';

type DateTimeInputProps = {
  /** `date`: value is `YYYY-MM-DD`. `datetime`: value is an ISO instant (UTC, `…Z`). */
  mode: 'date' | 'datetime';
  /** "" when empty. */
  value: string;
  onChange: (value: string) => void;
  /** IANA zone of the store; the label shows it and datetime values read on its wall clock. */
  timeZone: string;
  label: string;
  /** Show Today / Tomorrow / In 7 days. */
  presets?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  /** The instant "today" is computed from; tests pass a fixed one. */
  now?: Date;
};

/**
 * Date or date-time field on the store's time zone (F25 12.11). One ISO text field the user can
 * type into, a calendar (with the time of day) behind the button at its end, plus presets; the time zone is always named under it.
 */
export function DateTimeInput({
  mode,
  value,
  onChange,
  timeZone,
  label,
  presets = false,
  disabled = false,
  invalid = false,
  now,
}: DateTimeInputProps) {
  const t = useT();
  const example = mode === 'date' ? '2026-01-31' : '2026-01-31T14:30';
  const shownValue =
    mode === 'date' || value === '' ? value : wallTimeInZone(new Date(value), timeZone);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? shownValue;
  const bad = draft !== null && draft !== '' && parse(draft) === null;

  function parse(input: string): string | null {
    if (input === '') return '';
    if (mode === 'date') return isIsoDate(input) ? input : null;
    const instant = instantFromWallTime(input.replace(' ', 'T'), timeZone);
    return instant === null ? null : instant.toISOString();
  }

  function applyDate(date: string) {
    setDraft(null);
    if (mode === 'date') onChange(date);
    else {
      const time = value === '' ? '00:00' : wallTimeInZone(new Date(value), timeZone).slice(11);
      const instant = instantFromWallTime(`${date}T${time}`, timeZone);
      if (instant) onChange(instant.toISOString());
    }
  }

  function applyTime(time: string) {
    setDraft(null);
    const day = value === '' ? today : shownValue.slice(0, 10);
    const instant = instantFromWallTime(`${day}T${time}`, timeZone);
    if (instant) onChange(instant.toISOString());
  }

  const today = dateInZone(now ?? new Date(), timeZone);
  const presetList = [
    { message: inputMessages.dateToday, date: today },
    { message: inputMessages.dateTomorrow, date: addDays(today, 1) },
    { message: inputMessages.dateInWeek, date: addDays(today, 7) },
  ];

  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <Input
          type="text"
          aria-label={label}
          placeholder={example}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={text}
          aria-invalid={invalid || bad ? true : undefined}
          className="num pr-9"
          onChange={(event) => {
            const raw = event.target.value;
            setDraft(raw);
            const parsed = parse(raw);
            if (parsed !== null) onChange(parsed);
          }}
          onBlur={() => {
            setDraft(null);
          }}
        />
        <Popover
          open={open}
          onOpenChange={setOpen}
          align="end"
          trigger={
            <Button
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-label={t(inputMessages.datePick, { label })}
              className="text-muted-fg absolute inset-y-0 right-0 h-full"
            >
              <CalendarDays aria-hidden="true" className="size-4" />
            </Button>
          }
        >
          <Calendar
            value={shownValue.slice(0, 10)}
            onSelect={(date) => {
              if (date !== '') applyDate(date);
              if (mode === 'date') setOpen(false);
            }}
          />
          {mode === 'date' ? null : (
            <div className="border-border mt-3 flex items-center justify-between gap-3 border-t pt-3 text-sm">
              {t(inputMessages.dateTimeOfDay)}
              <span className="w-28">
                <TimeSelect
                  aria-label={t(inputMessages.dateTimeOfDay)}
                  value={value === '' ? '00:00' : shownValue.slice(11, 16)}
                  onValueChange={applyTime}
                />
              </span>
            </div>
          )}
        </Popover>
      </div>
      {bad ? (
        <p role="alert" className="text-bad-fg text-xs">
          {t(inputMessages.dateInvalid, { example })}
        </p>
      ) : null}
      <p className="text-muted-fg text-xs">{t(inputMessages.dateTimeZone, { zone: timeZone })}</p>
      {presets ? (
        <div className="flex gap-1">
          {presetList.map((preset) => (
            <Button
              key={preset.date}
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => {
                applyDate(preset.date);
              }}
            >
              {t(preset.message)}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
