import type { ReactNode } from 'react';
import { useT } from '../i18n';
import type { Formatting, ListColumn, StatusTone } from './definition';
import { GLYPH_CHECK, GLYPH_DASH, GLYPH_EMPTY } from './glyphs';
import { listMessages } from './messages';

/** Reads a dotted path (`customer.name`, `metadata.erp_id`) out of a row. */
export function valueAt(row: Readonly<Record<string, unknown>>, path: string): unknown {
  if (Object.hasOwn(row, path)) return row[path];
  let current: unknown = row;
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Text of any scalar; objects as JSON, never `[object Object]`. */
export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return value === null || value === undefined ? '' : JSON.stringify(value);
}

const TONE_CLASS: Record<StatusTone, string> = {
  ok: 'bg-ok-bg text-ok-fg',
  warn: 'bg-warn-bg text-warn-fg',
  bad: 'bg-bad-bg text-bad-fg',
  info: 'bg-info-bg text-info-fg',
  neutral: 'bg-subtle text-muted-fg',
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function asDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateTime(
  date: Date,
  formatting: Formatting,
  now: number,
): { text: string; full: string } {
  const full = new Intl.DateTimeFormat(formatting.locale, {
    dateStyle: 'medium',
    timeStyle: 'long',
    timeZone: formatting.timeZone,
  }).format(date);
  const age = now - date.getTime();
  // Relative under 24 h, absolute otherwise (8.3).
  if (age >= 0 && age < DAY_MS) {
    const formatter = new Intl.RelativeTimeFormat(formatting.locale, { numeric: 'auto' });
    const text =
      age < HOUR_MS
        ? formatter.format(-Math.max(1, Math.round(age / 60_000)), 'minute')
        : formatter.format(-Math.round(age / HOUR_MS), 'hour');
    return { text, full };
  }
  const text = new Intl.DateTimeFormat(formatting.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: formatting.timeZone,
  }).format(date);
  return { text, full };
}

function flag(code: string): string {
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '';
  return String.fromCodePoint(...Array.from(upper, (char) => 0x1f1a5 + char.charCodeAt(0)));
}

type CellProps = {
  column: ListColumn;
  value: unknown;
  formatting: Formatting;
  /** Wall clock for relative dates; tests pin it. */
  now: number;
  /** The row's detail link, for `link` columns. */
  href: string;
  onOpen: (href: string) => void;
};

function Pill({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASS[tone]}`}>
      {children}
    </span>
  );
}

/** The default renderer of each column type (F25 8.3). */
export function Cell({ column, value, formatting, now, href, onOpen }: CellProps) {
  const t = useT();
  if (value === null || value === undefined || value === '') {
    return <span className="text-muted-fg">{GLYPH_EMPTY}</span>;
  }
  switch (column.type) {
    case 'link':
      return (
        <a
          href={href}
          className="font-medium underline-offset-2 hover:underline"
          onClick={(event) => {
            // A plain click stays in the SPA; modified and middle clicks open a tab natively.
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            onOpen(href);
          }}
        >
          {textOf(value)}
        </a>
      );
    case 'number':
      return <span>{new Intl.NumberFormat(formatting.locale).format(Number(textOf(value)))}</span>;
    case 'percent':
      return (
        <span>
          {new Intl.NumberFormat(formatting.locale, {
            style: 'percent',
            maximumFractionDigits: 1,
          }).format(Number(textOf(value)) / 100)}
        </span>
      );
    case 'money': {
      const money = value as { amount?: unknown; currency?: unknown };
      if (typeof money.amount !== 'string' || typeof money.currency !== 'string') {
        return <span>{textOf(value)}</span>;
      }
      return (
        <span className="tabular-nums">
          {new Intl.NumberFormat(formatting.locale, {
            style: 'currency',
            currency: money.currency,
          }).format(Number(money.amount))}
        </span>
      );
    }
    case 'date': {
      const date = asDate(value);
      return date ? (
        <time dateTime={date.toISOString()}>
          {new Intl.DateTimeFormat(formatting.locale, {
            dateStyle: 'medium',
            timeZone: formatting.timeZone,
          }).format(date)}
        </time>
      ) : null;
    }
    case 'datetime': {
      const date = asDate(value);
      if (!date) return null;
      const { text, full } = formatDateTime(date, formatting, now);
      return (
        <time dateTime={date.toISOString()} title={full}>
          {text}
        </time>
      );
    }
    case 'status': {
      const key = textOf(value);
      const status = column.statuses?.[key];
      return <Pill tone={status?.tone ?? 'neutral'}>{status ? t(status.label) : key}</Pill>;
    }
    case 'tags':
      return (
        <ul className="flex flex-wrap gap-1">
          {(Array.isArray(value) ? value : []).map((tag) => (
            <li key={String(tag)}>
              <Pill tone="neutral">{String(tag)}</Pill>
            </li>
          ))}
        </ul>
      );
    case 'person': {
      const person = value as { name?: string; email?: string };
      return (
        <span className="flex flex-col leading-tight">
          <span>{person.name ?? person.email}</span>
          {person.name && person.email ? (
            <span className="text-muted-fg text-xs">{person.email}</span>
          ) : null}
        </span>
      );
    }
    case 'channel': {
      const channel = value as { code?: string; color?: string };
      return (
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2 rounded-full"
            // A runtime colour from the channel record (FE-50 allows computed values).
            style={{ background: channel.color ?? 'currentColor' }}
          />
          {channel.code}
        </span>
      );
    }
    case 'image': {
      const image = value as { url?: string; alt?: string };
      return image.url ? (
        <img src={image.url} alt={image.alt ?? ''} className="size-8 rounded object-cover" />
      ) : null;
    }
    case 'boolean':
      return value === true ? (
        <span role="img" aria-label={t(listMessages.yes)}>
          {GLYPH_CHECK}
        </span>
      ) : (
        <span role="img" aria-label={t(listMessages.no)}>
          {GLYPH_DASH}
        </span>
      );
    case 'progress':
      return (
        <progress
          className="w-20"
          max={100}
          value={Number(textOf(value))}
          aria-label={t(column.label)}
        />
      );
    case 'country': {
      const code = textOf(value);
      return (
        <span>
          <span aria-hidden="true">{flag(code)}</span> {code}
        </span>
      );
    }
    case 'text':
      return <span>{textOf(value)}</span>;
  }
}
