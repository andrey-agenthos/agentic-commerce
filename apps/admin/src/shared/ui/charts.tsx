import { useState } from 'react';
import { cn } from './cn';

/** Series colours in their fixed order; a series keeps its colour when others are hidden. */
const FILL = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3'] as const;
const PLOT_HEIGHT = 180;
const MAX_LABELS = 8;

export type ChartSeries = {
  key: string;
  label: string;
  /** `down`: drawn below the zero line (points out against points in). */
  direction?: 'up' | 'down';
};
export type ChartBucket = { key: string; label: string; values: Readonly<Record<string, number>> };

/** The next of 1, 2, 5 × 10ⁿ at or above `value`, for round axis ends. */
function niceCeil(value: number): number {
  if (value <= 0) return 0;
  const base = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 5, 10].find((step) => step * base >= value) ?? 10) * base;
}

/**
 * Stacked columns per bucket on one axis, with a tooltip per bucket (pointer or keyboard). The
 * same numbers belong in a table next to it.
 */
export function ColumnChart({
  label,
  series,
  buckets,
  formatValue,
}: {
  label: string;
  series: readonly ChartSeries[];
  buckets: readonly ChartBucket[];
  formatValue: (value: number) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const valueOf = (bucket: ChartBucket, key: string) => Math.max(bucket.values[key] ?? 0, 0);
  const side = (direction: 'up' | 'down') =>
    series
      .map((entry, index) => ({ ...entry, fill: FILL[index % FILL.length] ?? FILL[0] }))
      .filter((entry) => (entry.direction ?? 'up') === direction);
  const up = side('up');
  const down = side('down');
  const peak = (entries: typeof up) =>
    niceCeil(
      Math.max(
        0,
        ...buckets.map((bucket) =>
          entries.reduce((sum, entry) => sum + valueOf(bucket, entry.key), 0),
        ),
      ),
    );
  const top = peak(up);
  const bottom = peak(down);
  const span = top + bottom || 1;
  const px = (value: number) => (value / span) * PLOT_HEIGHT;
  const zero = px(top);
  const every = Math.ceil(buckets.length / MAX_LABELS);
  const shown = active === null ? undefined : buckets[active];
  const ticks = [
    { value: top, at: 0 },
    { value: 0, at: zero },
    { value: bottom, at: PLOT_HEIGHT },
  ].filter((tick, index) => index === 1 || tick.value > 0);

  return (
    <figure aria-label={label} className="flex flex-col gap-2">
      {series.length < 2 ? null : (
        <figcaption className="text-muted-fg flex flex-wrap gap-4 text-xs">
          {series.map((entry, index) => (
            <span key={entry.key} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={cn('size-2 rounded-sm', FILL[index % FILL.length])} />
              {entry.label}
            </span>
          ))}
        </figcaption>
      )}
      <div className="relative pl-14">
        <div className="relative" style={{ height: PLOT_HEIGHT }}>
          {ticks.map((tick) => (
            <div
              key={tick.at}
              className="border-border pointer-events-none absolute inset-x-0 border-t"
              style={{ top: tick.at }}
            >
              <span className="num text-muted-fg absolute right-full -translate-y-1/2 pr-2 text-xs whitespace-nowrap">
                {formatValue(tick.value)}
              </span>
            </div>
          ))}
          <div className="absolute inset-0 flex">
            {buckets.map((bucket, index) => (
              <button
                key={bucket.key}
                type="button"
                aria-label={[
                  bucket.label,
                  ...series.map(
                    (entry) => `${entry.label} ${formatValue(valueOf(bucket, entry.key))}`,
                  ),
                ].join(', ')}
                className={cn(
                  'relative h-full min-w-0 flex-1 cursor-default',
                  active === index && 'bg-row-hover',
                )}
                onPointerEnter={() => {
                  setActive(index);
                }}
                onPointerLeave={() => {
                  setActive(null);
                }}
                onFocus={() => {
                  setActive(index);
                }}
                onBlur={() => {
                  setActive(null);
                }}
              >
                <Stack
                  entries={up.map((entry) => ({ ...entry, size: px(valueOf(bucket, entry.key)) }))}
                  className="flex-col-reverse"
                  style={{ bottom: PLOT_HEIGHT - zero }}
                  end="last:rounded-t"
                />
                <Stack
                  entries={down.map((entry) => ({
                    ...entry,
                    size: px(valueOf(bucket, entry.key)),
                  }))}
                  className="flex-col"
                  style={{ top: zero }}
                  end="last:rounded-b"
                />
              </button>
            ))}
          </div>
          {shown === undefined || active === null ? null : (
            <div
              role="status"
              className={cn(
                'border-border bg-card pointer-events-none absolute top-0 z-10 rounded-md border px-3 py-2 text-xs shadow-sm',
                active < buckets.length / 2 ? 'ml-2' : '-ml-2 -translate-x-full',
              )}
              style={{
                left: `${String(((active + (active < buckets.length / 2 ? 1 : 0)) / buckets.length) * 100)}%`,
              }}
            >
              <div className="font-medium">{shown.label}</div>
              {series.map((entry, index) => (
                <div key={entry.key} className="flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    aria-hidden
                    className={cn('size-2 rounded-sm', FILL[index % FILL.length])}
                  />
                  <span className="text-muted-fg grow pr-4">{entry.label}</span>
                  <span className="num">{formatValue(valueOf(shown, entry.key))}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div aria-hidden className="text-muted-fg mt-1 flex text-xs">
          {buckets.map((bucket, index) => (
            <span key={bucket.key} className="min-w-0 flex-1 text-center whitespace-nowrap">
              {index % every === 0 ? bucket.label : null}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

/** The segments of one column on one side of the zero line, 2px apart. */
function Stack({
  entries,
  className,
  style,
  end,
}: {
  entries: readonly { key: string; fill: string; size: number }[];
  className: string;
  style: { top?: number; bottom?: number };
  end: string;
}) {
  return (
    <span
      className={cn('absolute left-1/2 flex w-3/5 max-w-6 -translate-x-1/2 gap-0.5', className)}
      style={style}
    >
      {entries
        .filter((entry) => entry.size > 0)
        .map((entry) => (
          <span
            key={entry.key}
            className={cn('w-full', entry.fill, end)}
            style={{ height: Math.max(entry.size, 1) }}
          />
        ))}
    </span>
  );
}

/** A table cell with a bar of `value` against the largest of its column; the number is beside it. */
export function BarCell({ value, max }: { value: number; max: number }) {
  return (
    <td aria-hidden className="w-2/5 py-1.5 pl-4">
      <div
        className="bg-chart-1 h-2 rounded-r"
        style={{ width: `${String(max <= 0 ? 0 : Math.min(100, (value / max) * 100))}%` }}
      />
    </td>
  );
}
