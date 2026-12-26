import type { StocktakeDetail } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { stocktakeMessages as m } from '../lib/stocktake-messages';
import { isUncounted, signed, type StocktakeLine } from '../lib/stocktake-status';
import { LineStatus, Variance } from './stocktake-cells';

const PAGE = 100;
const FILTERS = [
  {
    key: 'variances',
    label: m.review.variances,
    has: (line: StocktakeLine) => !!line.adjustment_quantity,
  },
  {
    key: 'over',
    label: m.review.over,
    has: (line: StocktakeLine) => (line.adjustment_quantity ?? 0) > 0,
  },
  {
    key: 'under',
    label: m.review.under,
    has: (line: StocktakeLine) => (line.adjustment_quantity ?? 0) < 0,
  },
  {
    key: 'uncounted',
    label: m.review.uncounted,
    has: (line: StocktakeLine) => isUncounted(line) || line.status === 'skipped',
  },
  { key: 'all', label: m.review.all, has: () => true },
] as const;

/** §12.9 the review table: what was expected at the moment of the count, what was counted. */
export function StocktakeLinesTable({
  take,
  selected,
  onSelect,
}: {
  take: StocktakeDetail;
  /** Line ids; without `onSelect` the table only reads. */
  selected: readonly string[];
  onSelect?: (ids: string[]) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<string>('variances');
  const [shown, setShown] = useState(PAGE);
  const active = FILTERS.find((item) => item.key === filter) ?? FILTERS[0];
  const lines = take.lines.filter(active.has);
  const numbers = [
    m.review.expected,
    m.review.moved,
    m.review.system,
    m.review.counted,
    m.review.variance,
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <Tabs
        value={active.key}
        onValueChange={(value) => {
          setFilter(value);
          setShown(PAGE);
        }}
      >
        <TabsList aria-label={t(m.review.filter)}>
          {FILTERS.map(({ key, label }) => (
            <TabsTrigger key={key} value={key}>
              {t(label)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {lines.length === 0 ? (
        <p className="text-muted-fg">{t(m.counting.none)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="text-muted-fg text-left text-xs">
              <tr>
                {onSelect ? <th className="w-8" /> : null}
                <th className="py-1 pr-3 font-normal">{t(m.review.item)}</th>
                <th className="py-1 pr-3 font-normal">{t(m.review.bin)}</th>
                {numbers.map((label) => (
                  <th key={label.key} className="py-1 pr-3 text-right font-normal">
                    {t(label)}
                  </th>
                ))}
                <th className="py-1 font-normal">{t(m.review.status)}</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {lines.slice(0, shown).map((line) => {
                const system = line.system_quantity_at_count;
                return (
                  <tr key={line.id} className="align-top">
                    {onSelect ? (
                      <td className="py-2.5">
                        {isUncounted(line) ? null : (
                          <Checkbox
                            aria-label={t(m.review.select, { name: line.name })}
                            checked={selected.includes(line.id)}
                            onCheckedChange={(checked) => {
                              onSelect(
                                checked
                                  ? [...selected, line.id]
                                  : selected.filter((id) => id !== line.id),
                              );
                            }}
                          />
                        )}
                      </td>
                    ) : null}
                    <td className="py-2 pr-3">
                      <span className="block">{line.name}</span>
                      <span className="num text-muted-fg text-xs">{line.sku}</span>
                    </td>
                    <td className="num py-2 pr-3">{line.bin_location}</td>
                    <td className="num py-2 pr-3 text-right">{line.expected_quantity}</td>
                    <td className="num py-2 pr-3 text-right">
                      {system === null || line.expected_quantity === null
                        ? null
                        : signed(system - line.expected_quantity)}
                    </td>
                    <td className="num py-2 pr-3 text-right">{system}</td>
                    <td className="num py-2 pr-3 text-right">{line.counted_quantity}</td>
                    <td className="py-2 pr-3 text-right">
                      <Variance value={line.adjustment_quantity} />
                    </td>
                    <td className="py-2">
                      <LineStatus status={line.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {lines.length > shown ? (
        <div>
          <Button
            onClick={() => {
              setShown(shown + PAGE);
            }}
          >
            {t(m.counting.showMore)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
