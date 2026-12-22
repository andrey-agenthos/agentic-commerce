import type { ResultCounts } from '@commerce/contracts';
import { createContext, useContext } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import type { CellContext, ListRow } from '../../../shared/list';
import { Button } from '../../../shared/ui';
import { resultsMessages } from '../../results';

/** The numbers of the rows on screen; they load beside the list and never hold it back. */
export const ResultsContext = createContext<ReadonlyMap<string, ResultCounts>>(new Map());

type Props = { row: ListRow; context: CellContext; value: 'orders' | 'revenue' };

/** Orders or revenue of one automation; a click opens its results. */
function ResultCell({ row, context, value }: Props) {
  const t = useT();
  const format = useFormat();
  const counts = useContext(ResultsContext).get(row.id);
  if (!counts) return null;
  const text =
    value === 'orders'
      ? format.number(counts.orders)
      : counts.revenue.length === 0
        ? t(resultsMessages.noRevenue)
        : format.list(counts.revenue.map((money) => format.money(money.net, money.currency)));
  return (
    <Button
      variant="ghost"
      className="num h-7 px-1"
      aria-label={`${t(resultsMessages.title)}: ${text}`}
      onClick={(event) => {
        event.stopPropagation();
        context.onOpen(`${context.href}/results`);
      }}
    >
      {text}
    </Button>
  );
}

export const ordersCell = (row: ListRow, context: CellContext) => (
  <ResultCell row={row} context={context} value="orders" />
);
export const revenueCell = (row: ListRow, context: CellContext) => (
  <ResultCell row={row} context={context} value="revenue" />
);
