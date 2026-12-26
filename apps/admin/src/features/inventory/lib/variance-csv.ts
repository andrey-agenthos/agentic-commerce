import type { StocktakeDetail } from '@commerce/contracts';
import { csvText, toCsv } from '../../../shared/csv';
import type { Translate } from '../../../shared/i18n';
import { stocktakeMessages as m } from './stocktake-messages';
import { LINE_STATUS } from './stocktake-status';

const number = (value: number | null) => (value === null ? '' : String(value));

/** §12.9 the variance report: one row per line of a completed stocktake. */
export function varianceCsv(take: StocktakeDetail, t: Translate): string {
  return toCsv([
    [
      t(m.review.item),
      'SKU',
      t(m.review.bin),
      t(m.review.expected),
      t(m.review.system),
      t(m.review.counted),
      t(m.review.variance),
      t(m.review.status),
    ],
    ...take.lines.map((line) => [
      csvText(line.name),
      csvText(line.sku ?? ''),
      csvText(line.bin_location ?? ''),
      number(line.expected_quantity),
      number(line.system_quantity_at_count),
      number(line.counted_quantity),
      number(line.adjustment_quantity),
      t(LINE_STATUS[line.status].label),
    ]),
  ]);
}
