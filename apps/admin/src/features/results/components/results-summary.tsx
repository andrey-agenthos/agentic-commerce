import type { ResultCounts } from '@commerce/contracts';
import { DROP_REASON_TEXTS, EXPIRED_SKIP_TEXT } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { cn } from '../../../shared/ui';
import { resultsMessages as m } from '../lib/messages';

/** Which orders count, in one sentence (BR-F19-110). */
export function AttributionRule({
  rule,
}: {
  rule: { click_window_hours: number; open_window_hours: number };
}) {
  const t = useT();
  return (
    <p className="text-muted-fg text-xs">
      {t(m.rule, { days: Math.round(rule.click_window_hours / 24) })}
      {rule.open_window_hours > 0 ? ` ${t(m.ruleOpens, { hours: rule.open_window_hours })}` : null}
    </p>
  );
}

type StatProps = { label: string; value: string; hint?: string | undefined; wide?: boolean };

function Stat({ label, value, hint, wide = false }: StatProps) {
  return (
    <div
      className={cn(
        'border-border bg-panel flex min-w-0 flex-col gap-0.5 rounded-lg border p-3',
        wide && 'col-span-2',
      )}
    >
      <dt className="text-muted-fg text-xs">{label}</dt>
      <dd className="num text-lg font-semibold break-words">{value}</dd>
      {hint === undefined ? null : <dd className="text-muted-fg text-xs">{hint}</dd>}
    </div>
  );
}

/** The numbers of one email, step or automation, and why some were skipped (§8.20.4). */
export function ResultsSummary({
  counts,
  audience,
}: {
  counts: ResultCounts;
  /** A one-time email counts customers; an automation counts emails. */
  audience: 'customers' | 'emails';
}) {
  const t = useT();
  const format = useFormat();
  const money = (amount: string, currency: string) => format.money(amount, currency);
  const net = counts.revenue.map((item) => money(item.net, item.currency));
  const refunded = counts.revenue.some((item) => item.net !== item.gross);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        <Stat
          label={t(audience === 'customers' ? m.recipients : m.emails)}
          value={format.number(counts.recipients)}
        />
        {counts.waiting > 0 ? (
          <Stat label={t(m.waiting)} value={format.number(counts.waiting)} />
        ) : null}
        <Stat label={t(m.sent)} value={format.number(counts.sent)} />
        <Stat label={t(m.delivered)} value={format.number(counts.delivered)} />
        <Stat label={t(m.clicked)} value={format.number(counts.clicked)} />
        <Stat label={t(m.skipped)} value={format.number(counts.skipped)} />
        {counts.failed > 0 ? (
          <Stat label={t(m.failed)} value={format.number(counts.failed)} />
        ) : null}
        <Stat label={t(m.orders)} value={format.number(counts.orders)} />
        <Stat
          wide
          label={t(m.revenue)}
          value={net.length === 0 ? t(m.noRevenue) : format.list(net)}
          hint={
            refunded
              ? t(m.refunded, {
                  amount: format.list(
                    counts.revenue.map((item) => money(item.gross, item.currency)),
                  ),
                })
              : undefined
          }
        />
      </dl>
      <SkipReasons reasons={counts.skipped_by_reason} />
    </div>
  );
}

export function SkipReasons({ reasons }: { reasons: ResultCounts['skipped_by_reason'] }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t(m.whySkipped)}</h3>
      {reasons.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.nobodySkipped)}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {reasons.map((item) => (
            <li
              key={item.reason}
              className="border-border flex flex-wrap justify-between gap-2 border-b py-1.5 text-sm"
            >
              <span>
                {t(item.reason === 'expired' ? EXPIRED_SKIP_TEXT : DROP_REASON_TEXTS[item.reason])}
              </span>
              <span className="text-muted-fg">{t(m.skippedCount, { count: item.count })}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
