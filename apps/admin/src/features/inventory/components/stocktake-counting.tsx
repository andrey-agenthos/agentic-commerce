import type { StocktakeDetail } from '@commerce/contracts';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { Button, Input, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { variantByCode, type Client } from '../api/count-queries';
import type { QueuedCount } from '../hooks/use-count-queue';
import { stocktakeMessages as m } from '../lib/stocktake-messages';
import type { StocktakeLine } from '../lib/stocktake-status';
import { AddCountDialog } from './add-count-dialog';
import { CountInput } from './count-input';
import { LineStatus } from './stocktake-cells';

const PAGE = 100;
const FILTERS = [
  { key: 'pending', label: m.counting.filterPending },
  { key: 'counted', label: m.counting.filterCounted },
  { key: 'recount_requested', label: m.counting.filterRecount },
  { key: 'all', label: m.counting.filterAll },
] as const;
type Filter = (typeof FILTERS)[number]['key'];

type Counts = {
  queue: Readonly<Record<string, QueuedCount>>;
  waiting: number;
  offline: boolean;
  count: (variantId: string, entry: QueuedCount) => void;
};

/** The count of a line with what still waits to be saved. */
function countOf(line: StocktakeLine, queued: QueuedCount | undefined): number | null {
  // A line to count again starts empty: its old count is not the answer.
  const saved = line.status === 'recount_requested' ? null : line.counted_quantity;
  if (!queued) return saved;
  return queued.mode === 'set' ? queued.quantity : (line.counted_quantity ?? 0) + queued.quantity;
}

function CountLine({
  line,
  counts,
  takeFocus = false,
}: {
  line: StocktakeLine;
  counts: Counts;
  takeFocus?: boolean;
}) {
  const t = useT();
  const queued = counts.queue[line.variant_id];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2">
      <div className="min-w-40 flex-1">
        <p>{line.name}</p>
        <p className="text-muted-fg flex flex-wrap items-center gap-x-3 text-xs">
          <span className="num">{line.sku}</span>
          {line.expected_quantity === null ? null : (
            <span className="num">{t(m.counting.expected, { count: line.expected_quantity })}</span>
          )}
          {line.is_added ? <StatusBadge tone="info">{t(m.counting.added)}</StatusBadge> : null}
        </p>
      </div>
      <LineStatus status={queued ? 'counted' : line.status} />
      <CountInput
        name={line.name}
        value={countOf(line, queued)}
        takeFocus={takeFocus}
        onCount={(quantity) => {
          counts.count(line.variant_id, { mode: 'set', quantity });
        }}
      />
    </div>
  );
}

function SaveState({ counts }: { counts: Counts }) {
  const t = useT();
  const text = counts.offline
    ? t(m.counting.offline, { count: counts.waiting })
    : counts.waiting > 0
      ? t(m.counting.unsynced, { count: counts.waiting })
      : t(m.counting.saved);
  return (
    <p role="status" className={counts.offline ? 'text-warn-fg text-sm' : 'text-muted-fg text-sm'}>
      {text}
    </p>
  );
}

/** §12.9 the counting view: scan or find a line, type the count; it saves itself. */
export function StocktakeCounting({
  client,
  take,
  counts,
  canCount,
}: {
  client: Client;
  take: StocktakeDetail;
  counts: Counts;
  canCount: boolean;
}) {
  const t = useT();
  const id = useId();
  const [filter, setFilter] = useState<Filter>(() =>
    take.lines.some((line) => line.status === 'recount_requested')
      ? 'recount_requested'
      : 'pending',
  );
  /** Lines counted under this filter stay in view, so a row never leaves while it is typed in. */
  const [touched, setTouched] = useState<readonly string[]>([]);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [mode, setMode] = useState<'set' | 'add'>('set');
  const [code, setCode] = useState('');
  const [scanned, setScanned] = useState<{ lineId: string; scan: number } | null>(null);
  const [scanProblem, setScanProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ found?: PickerOption } | null>(null);

  const wanted = search.trim().toLowerCase();
  const inFilter = (line: StocktakeLine, key: Filter) =>
    key === 'all' ||
    (key === 'counted' ? line.status === 'accepted' : false) ||
    line.status === key;
  const lines = take.lines.filter(
    (line) =>
      (inFilter(line, filter) || touched.includes(line.id)) &&
      (wanted === '' ||
        [line.name, line.sku, line.bin_location].some((text) =>
          text?.toLowerCase().includes(wanted),
        )),
  );
  const bins: { bin: string | null; lines: StocktakeLine[] }[] = [];
  for (const line of lines.slice(0, shown)) {
    const last = bins.at(-1);
    if (last && last.bin === line.bin_location) last.lines.push(line);
    else bins.push({ bin: line.bin_location, lines: [line] });
  }
  const scannedLine = take.lines.find((line) => line.id === scanned?.lineId);

  const scan = async () => {
    const text = code.trim();
    if (text === '') return;
    setCode('');
    setScanProblem(null);
    let line = take.lines.find((item) => item.sku?.toLowerCase() === text.toLowerCase());
    if (!line) {
      const variant = await variantByCode(client, text).catch(() => undefined);
      if (!variant) {
        setScanProblem(t(m.counting.unknown, { code: text }));
        return;
      }
      line = take.lines.find((item) => item.variant_id === variant.id);
      if (!line) {
        setAdding({
          found: { id: variant.id, label: variant.name, secondary: variant.sku ?? undefined },
        });
        return;
      }
    }
    if (mode === 'add') counts.count(line.variant_id, { mode: 'add', quantity: 1 });
    setScanned({ lineId: line.id, scan: (scanned?.scan ?? 0) + 1 });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">
          {t(m.counting.progress, { counted: take.counted_line_count, total: take.line_count })}
        </span>
        <SaveState counts={counts} />
      </div>
      {canCount ? (
        <div className="border-border flex flex-col gap-3 rounded-lg border p-4 text-sm">
          <div className="flex flex-wrap items-end gap-3">
            <form
              className="flex min-w-56 flex-1 flex-col gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                void scan();
              }}
            >
              <label htmlFor={`${id}-scan`}>{t(m.counting.scan)}</label>
              <Input
                id={`${id}-scan`}
                className="num"
                autoComplete="off"
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
              />
            </form>
            <Tabs
              value={mode}
              onValueChange={(value) => {
                setMode(value === 'add' ? 'add' : 'set');
              }}
            >
              <TabsList aria-label={t(m.counting.mode)}>
                <TabsTrigger value="set">{t(m.counting.modeSet)}</TabsTrigger>
                <TabsTrigger value="add">{t(m.counting.modeAdd)}</TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              onClick={() => {
                setAdding({});
              }}
            >
              {t(m.counting.add)}
            </Button>
          </div>
          {scanProblem ? (
            <p role="alert" className="text-bad-fg">
              {scanProblem}
            </p>
          ) : null}
          {scannedLine ? (
            <section aria-label={t(m.counting.scanned)} className="bg-subtle rounded-md px-3">
              <CountLine
                key={scanned?.scan}
                line={scannedLine}
                counts={counts}
                takeFocus={mode === 'set'}
              />
            </section>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          value={filter}
          onValueChange={(value) => {
            setFilter(value as Filter);
            setTouched([]);
            setShown(PAGE);
          }}
        >
          <TabsList aria-label={t(m.counting.filter)}>
            {FILTERS.map(({ key, label }) => (
              <TabsTrigger key={key} value={key}>
                {t(label, { count: take.lines.filter((line) => inFilter(line, key)).length })}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="w-56">
          <Input
            type="search"
            aria-label={t(m.counting.search)}
            placeholder={t(m.counting.search)}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setShown(PAGE);
            }}
          />
        </div>
      </div>
      {lines.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.counting.none)}</p>
      ) : (
        bins.map((group) => (
          <section key={group.lines[0]?.id} className="text-sm">
            <h2 className="text-muted-fg border-border border-b pb-1 text-xs">
              {group.bin === null ? t(m.counting.noBin) : t(m.counting.bin, { bin: group.bin })}
            </h2>
            <ul className="divide-border divide-y">
              {group.lines.map((line) => (
                <li key={line.id}>
                  {canCount ? (
                    <CountLine
                      line={line}
                      counts={{
                        ...counts,
                        count: (variantId, entry) => {
                          if (!touched.includes(line.id)) setTouched([...touched, line.id]);
                          counts.count(variantId, entry);
                        },
                      }}
                    />
                  ) : (
                    <div className="flex items-center justify-between gap-3 py-2">
                      <span>{line.name}</span>
                      <LineStatus status={line.status} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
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
      {adding ? (
        <AddCountDialog
          client={client}
          id={take.id}
          {...(adding.found ? { found: adding.found } : {})}
          onClose={() => {
            setAdding(null);
          }}
        />
      ) : null}
    </div>
  );
}
