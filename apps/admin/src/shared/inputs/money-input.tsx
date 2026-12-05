import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../i18n';
import { cn } from '../ui/cn';
import { inputClass } from '../ui/input';
import { inputMessages } from './messages';
import { decimalSeparator, displayMoney, padMoney, parseMoney } from './money';

type MoneyInputProps = {
  /** Canonical decimal string ("12.50"), or "" when empty. */
  value: string;
  onChange: (value: string) => void;
  currency: { code: string; symbol: string; decimals: number };
  id?: string;
  name?: string;
  allowNegative?: boolean;
  /** From the channel tax config: `gross` shows "incl. VAT", `net` "excl. tax". */
  taxMode?: 'gross' | 'net';
  invalid?: boolean;
  disabled?: boolean;
  describedBy?: string;
  onBlur?: () => void;
  'aria-label'?: string;
};

/**
 * Amount field with a currency adornment. Typing follows the viewer's decimal separator, at most
 * `currency.decimals` digits; the value it reports is always the canonical dotted string (F25 12.11).
 */
export function MoneyInput({
  value,
  onChange,
  currency,
  id,
  name,
  allowNegative = false,
  taxMode,
  invalid = false,
  disabled = false,
  describedBy,
  onBlur,
  'aria-label': ariaLabel,
}: MoneyInputProps) {
  const t = useT();
  const format = useFormat();
  const separator = decimalSeparator(format.number(1.1, { minimumFractionDigits: 1 }));
  // The text being edited; null when the field shows the formatted value.
  const [draft, setDraft] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const shown = draft ?? displayMoney(value, separator);
  const hintId = `${id ?? name ?? 'money'}-hint`;
  const hint =
    taxMode === undefined
      ? null
      : t(taxMode === 'gross' ? inputMessages.moneyIncludesTax : inputMessages.moneyExcludesTax);

  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <span
          aria-hidden="true"
          className="text-muted-fg num pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-sm"
        >
          {currency.symbol}
        </span>
        <input
          {...(id === undefined ? {} : { id })}
          {...(name === undefined ? {} : { name })}
          {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          value={shown}
          aria-invalid={invalid || rejected ? true : undefined}
          aria-describedby={
            [describedBy, hint === null ? null : hintId].filter(Boolean).join(' ') || undefined
          }
          className={cn(inputClass, 'num pl-8 pr-12 text-right')}
          onChange={(event) => {
            const raw = event.target.value;
            const parsed = parseMoney(raw, {
              separator,
              decimals: currency.decimals,
              allowNegative,
            });
            setRejected(!parsed.ok);
            // A rejected keystroke leaves the field as it was.
            if (!parsed.ok) return;
            setDraft(raw);
            onChange(parsed.canonical);
          }}
          onBlur={() => {
            const padded = padMoney(value, currency.decimals);
            if (padded !== value) onChange(padded);
            setDraft(null);
            setRejected(false);
            onBlur?.();
          }}
        />
        <span
          aria-hidden="true"
          className="text-muted-fg num pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs"
        >
          {currency.code}
        </span>
      </div>
      {rejected ? (
        <p role="alert" className="text-bad-fg text-xs">
          {t(inputMessages.moneyInvalid, { decimals: currency.decimals })}
        </p>
      ) : null}
      {hint === null ? null : (
        <p id={hintId} className="text-muted-fg text-xs">
          {hint as ReactNode}
        </p>
      )}
    </div>
  );
}
