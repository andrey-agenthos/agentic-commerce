import type { Stocktake } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { stocktakeMessages as m } from '../lib/stocktake-messages';
import { LINE_STATUS, signed, type StocktakeLine } from '../lib/stocktake-status';

export function StocktakeScopeLabel({ type }: { type: Stocktake['scope']['type'] }) {
  const t = useT();
  return <span>{t(m.scope[type])}</span>;
}

export function StocktakeProgress({ take }: { take: Stocktake }) {
  const t = useT();
  if (take.line_count === 0) return null;
  return (
    <span className="num">
      {t(m.countedOf, { counted: take.counted_line_count, total: take.line_count })}
    </span>
  );
}

export function LineStatus({ status }: { status: StocktakeLine['status'] }) {
  const t = useT();
  const { label, tone } = LINE_STATUS[status];
  return <StatusBadge tone={tone}>{t(label)}</StatusBadge>;
}

export function Variance({ value }: { value: number | null }) {
  if (value === null) return null;
  return (
    <span className={value < 0 ? 'num text-bad-fg' : value > 0 ? 'num text-ok-fg' : 'num'}>
      {signed(value)}
    </span>
  );
}
