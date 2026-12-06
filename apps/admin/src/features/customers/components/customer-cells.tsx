import type { CellContext } from '../../../shared/list';
import { useFormat, useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { customersMessages as m } from '../lib/messages';
import { customerName, type CustomerRow } from '../lib/types';

/** Name (the row link) with the Guest, Disabled and B2B badges of F14 §12.1. */
export function NameCell({ row, context }: { row: CustomerRow; context: CellContext }) {
  const t = useT();
  return (
    <span className="flex items-center gap-2">
      <a
        href={context.href}
        className="font-medium underline-offset-2 hover:underline"
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          context.onOpen(context.href);
        }}
      >
        {customerName(row)}
      </a>
      {row.is_guest_profile ? <StatusBadge tone="neutral">{t(m.badges.guest)}</StatusBadge> : null}
      {row.status === 'disabled' ? (
        <StatusBadge tone="warn">{t(m.badges.disabled)}</StatusBadge>
      ) : null}
      {row.status === 'deleted' ? (
        <StatusBadge tone="bad">{t(m.badges.deleted)}</StatusBadge>
      ) : null}
      {row.company_name ? <StatusBadge tone="info">{t(m.badges.company)}</StatusBadge> : null}
    </span>
  );
}

/** The email with a check mark when ownership is proven. */
export function EmailCell({ row }: { row: CustomerRow }) {
  const t = useT();
  return (
    <span className="flex items-center gap-1">
      <span>{row.email}</span>
      {row.is_email_confirmed ? (
        <span role="img" aria-label={t(m.badges.confirmed)} title={t(m.badges.confirmed)}>
          {CHECK}
        </span>
      ) : null}
    </span>
  );
}

export function TagsCell({ row }: { row: CustomerRow }) {
  const format = useFormat();
  return (
    <span className="flex flex-wrap gap-1">
      {row.tags.slice(0, 3).map((tag) => (
        <StatusBadge key={tag} tone="neutral">
          {tag}
        </StatusBadge>
      ))}
      {row.tags.length > 3 ? (
        <span className="num text-xs">
          {format.number(row.tags.length - 3, { signDisplay: 'always' })}
        </span>
      ) : null}
    </span>
  );
}

const DASH = '—';
const CHECK = '✓';

export function OrdersCell({ row }: { row: CustomerRow }) {
  const format = useFormat();
  return <span className="num">{format.number(row.stats.orders_count)}</span>;
}

/** Total spent in the reporting currency; a dash until the stats job has run. */
export function MoneyCell({ amount, currency }: { amount: string; currency: string | null }) {
  const format = useFormat();
  return (
    <span className="num">
      {currency === null || Number(amount) === 0 ? DASH : format.money(amount, currency)}
    </span>
  );
}

export function DateCell({ value }: { value: string | null }) {
  const format = useFormat();
  return <span>{value === null ? DASH : format.date(value)}</span>;
}
