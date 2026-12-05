import { useState } from 'react';
import { useT } from '../i18n';
import { Button } from '../ui/button';
import { inputClass } from '../ui/input';
import { addDays, dateInZone, instantFromWallTime, isIsoDate, wallTimeInZone } from './date-time';
import { inputMessages } from './messages';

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
 * type into, plus presets; the time zone is always named under it.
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

  const today = dateInZone(now ?? new Date(), timeZone);
  const presetList = [
    { message: inputMessages.dateToday, date: today },
    { message: inputMessages.dateTomorrow, date: addDays(today, 1) },
    { message: inputMessages.dateInWeek, date: addDays(today, 7) },
  ];

  return (
    <div className="flex flex-col gap-1">
      <input
        type="text"
        aria-label={label}
        placeholder={example}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={text}
        aria-invalid={invalid || bad ? true : undefined}
        className={`${inputClass} num`}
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
