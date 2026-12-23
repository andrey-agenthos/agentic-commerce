import { useFormat, useT } from '../../../shared/i18n';
import { giftCardMessages as m } from '../lib/messages';

const DASH = '—';

/** `current of initial` with a bar of what is left (F13 §12.8). */
export function BalanceCell({
  current,
  initial,
  currency,
}: {
  current: string;
  initial: string;
  currency: string;
}) {
  const t = useT();
  const format = useFormat();
  const share = Number(initial) > 0 ? Math.min(1, Number(current) / Number(initial)) : 0;
  return (
    <div className="flex min-w-32 flex-col gap-1">
      <span className="num text-sm">
        {t(m.balanceOf, {
          current: format.money(current, currency),
          initial: format.money(initial, currency),
        })}
      </span>
      <span aria-hidden="true" className="bg-subtle block h-1 w-full rounded">
        <span
          className="bg-accent block h-1 rounded"
          style={{ width: `${String(Math.round(share * 100))}%` }}
        />
      </span>
    </div>
  );
}

/** The masked code with the promotional marker. */
export function CodeCell({ masked, promotional }: { masked: string; promotional: boolean }) {
  const t = useT();
  return (
    <span className="flex items-center gap-2">
      <span className="num font-mono text-sm">{masked}</span>
      {promotional ? <span className="text-muted-fg text-xs">{t(m.promotional)}</span> : null}
    </span>
  );
}

/** The customer email or the recipient, whichever the card has. */
export function RecipientCell({
  email,
  recipient,
}: {
  email: string | null;
  recipient: string | null;
}) {
  const value = email ?? recipient;
  return <span className="text-sm">{value ?? DASH}</span>;
}

/** A source label. */
export function SourceCell({ source }: { source: keyof typeof m.sources }) {
  const t = useT();
  return <span className="text-sm">{t(m.sources[source])}</span>;
}
