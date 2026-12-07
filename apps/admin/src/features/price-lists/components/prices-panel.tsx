import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  PRICE_LIST_ROUNDINGS,
  priceListBulkAdjust,
  priceListEntryDelete,
  priceListEntryUpsert,
  priceListExportEntries,
  priceListImportEntries,
  type PriceListDetail,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select } from '../../../shared/ui';
import { priceListEntriesQuery } from '../api/queries';
import { downloadText } from '../lib/download';
import { priceListMessages as m } from '../lib/messages';

type Props = {
  list: PriceListDetail;
  client: ApiClientOptions;
  environmentId: string;
  readOnly: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
};

type NewRow = { key: number; sku: string; min_quantity: string; price: string; percent: string };
const PAGE = 100;
let rowKey = 0;
const blank = (): NewRow => ({
  key: (rowKey += 1),
  sku: '',
  min_quantity: '1',
  price: '',
  percent: '',
});

/** The Prices tab (F12 §12.9): entries, new prices by SKU, CSV import/export and bulk adjust. */
export function PricesPanel({ list, client, environmentId, readOnly, run }: Props) {
  const t = useT();
  const [limit, setLimit] = useState(PAGE);
  const { data } = useQuery(priceListEntriesQuery(client, environmentId, list.id, limit));
  const entries = data?.items ?? [];
  const [rows, setRows] = useState<NewRow[]>([]);
  const [summary, setSummary] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'import' | 'adjust' | null>(null);

  const setRow = (key: number, patch: Partial<NewRow>) => {
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const save = () =>
    run(async () => {
      const filled = rows.filter((row) => row.sku.trim() !== '');
      const result = await callOperation(client, priceListEntryUpsert, {
        price_list_id: list.id,
        items: filled.map((row) => ({
          sku: row.sku.trim(),
          min_quantity: Number(row.min_quantity) || 1,
          price_amount: row.price.trim() === '' ? null : row.price.trim(),
          adjust_percent: row.percent.trim() === '' ? null : row.percent.trim(),
        })),
      });
      setSummary([
        t(m.prices.saved, {
          created: result.created,
          updated: result.updated,
          failed: result.failed,
        }),
        ...result.results.flatMap((item) =>
          item.error ? [t(m.prices.rowFailed, { row: item.index + 1, code: item.error.code })] : [],
        ),
      ]);
      setRows(filled.filter((_, index) => result.results[index]?.status === 'failed'));
    });

  const exportCsv = () =>
    run(async () => {
      const file = await callOperation(client, priceListExportEntries, { id: list.id });
      downloadText(file.filename, file.content, file.content_type);
    });

  const cell = 'border-border border-b px-2 py-1.5 text-left';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {readOnly ? null : (
          <>
            <Button
              onClick={() => {
                setRows([...rows, blank()]);
              }}
            >
              {t(m.prices.addRow)}
            </Button>
            <Button
              onClick={() => {
                setDialog('import');
              }}
            >
              {t(m.prices.importCsv)}
            </Button>
            <Button
              onClick={() => {
                setDialog('adjust');
              }}
            >
              {t(m.prices.bulkAdjust)}
            </Button>
          </>
        )}
        <Button
          onClick={() => {
            void exportCsv();
          }}
        >
          {t(m.prices.exportCsv)}
        </Button>
      </div>
      {summary.length > 0 ? (
        <ul role="status" className="text-sm">
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {rows.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">{t(m.prices.newRows)}</h2>
          {rows.map((row) => (
            <div key={row.key} className="grid grid-cols-[2fr_1fr_1fr_1fr_auto] gap-2">
              <Input
                aria-label={t(m.prices.sku)}
                className="num"
                value={row.sku}
                onChange={(event) => {
                  setRow(row.key, { sku: event.target.value });
                }}
              />
              <Input
                aria-label={t(m.prices.tier)}
                className="num"
                inputMode="numeric"
                value={row.min_quantity}
                onChange={(event) => {
                  setRow(row.key, { min_quantity: event.target.value });
                }}
              />
              <Input
                aria-label={t(m.prices.price)}
                className="num"
                inputMode="decimal"
                value={row.price}
                onChange={(event) => {
                  setRow(row.key, { price: event.target.value });
                }}
              />
              <Input
                aria-label={t(m.prices.adjust)}
                className="num"
                inputMode="decimal"
                value={row.percent}
                onChange={(event) => {
                  setRow(row.key, { percent: event.target.value });
                }}
              />
              <Button
                onClick={() => {
                  setRows(rows.filter((item) => item.key !== row.key));
                }}
              >
                {t(m.prices.remove)}
              </Button>
            </div>
          ))}
          <div>
            <Button
              variant="primary"
              onClick={() => {
                void save();
              }}
            >
              {t(m.prices.save)}
            </Button>
          </div>
        </section>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.prices.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-muted-fg text-xs">
            <tr>
              <th className={cell}>{t(m.prices.product)}</th>
              <th className={cell}>{t(m.prices.sku)}</th>
              <th className={cell}>{t(m.prices.tier)}</th>
              <th className={cell}>{t(m.prices.price)}</th>
              <th className={cell}>{t(m.prices.adjust)}</th>
              <th className={cell}>{t(m.prices.base)}</th>
              <th className={cell}>{t(m.prices.effective)}</th>
              <th className={cell} />
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className={cell}>
                  {entry.product_name}
                  {entry.variant_id === null ? (
                    <span className="text-muted-fg ml-2">{t(m.prices.allVariants)}</span>
                  ) : null}
                </td>
                <td className={`${cell} num`}>{entry.sku}</td>
                <td className={`${cell} num`}>{entry.min_quantity}</td>
                <td className={`${cell} num`}>{entry.price_amount}</td>
                <td className={`${cell} num`}>{entry.adjust_percent}</td>
                <td className={`${cell} num`}>{entry.base_price}</td>
                <td className={`${cell} num`}>{entry.effective_price}</td>
                <td className={cell}>
                  {readOnly ? null : (
                    <Button
                      onClick={() => {
                        void run(() =>
                          callOperation(client, priceListEntryDelete, {
                            price_list_id: list.id,
                            items: [
                              entry.variant_id
                                ? { variant_id: entry.variant_id, min_quantity: entry.min_quantity }
                                : {
                                    product_id: entry.product_id ?? '',
                                    min_quantity: entry.min_quantity,
                                  },
                            ],
                          }),
                        );
                      }}
                    >
                      {t(m.prices.remove)}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.page_info.has_next_page ? (
        <div>
          <Button
            onClick={() => {
              setLimit(limit + PAGE);
            }}
          >
            {t(m.prices.more)}
          </Button>
        </div>
      ) : null}
      <ImportDialog
        open={dialog === 'import'}
        onClose={() => {
          setDialog(null);
        }}
        list={list}
        client={client}
        run={run}
      />
      <AdjustDialog
        open={dialog === 'adjust'}
        onClose={() => {
          setDialog(null);
        }}
        list={list}
        client={client}
        run={run}
      />
    </div>
  );
}

type DialogProps = {
  open: boolean;
  onClose: () => void;
  list: PriceListDetail;
  client: ApiClientOptions;
  run: (action: () => Promise<unknown>) => Promise<void>;
};

function ImportDialog({ open, onClose, list, client, run }: DialogProps) {
  const t = useT();
  const [content, setContent] = useState<string | null>(null);
  const [mode, setMode] = useState<'upsert' | 'replace'>('upsert');
  const [dryRun, setDryRun] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t(m.prices.importTitle)}
      description={t(m.prices.importFormat)}
      footer={
        <Button
          variant="primary"
          disabled={content === null}
          onClick={() => {
            void run(async () => {
              const result = await callOperation(client, priceListImportEntries, {
                id: list.id,
                content: content ?? '',
                mode,
                dry_run: dryRun,
              });
              setReport([
                t(m.prices.importResult, {
                  rows: result.rows,
                  created: result.created,
                  updated: result.updated,
                  unchanged: result.unchanged,
                  deleted: result.deleted,
                  failed: result.failed,
                }),
                ...result.errors.map((error) =>
                  t(m.prices.importLine, {
                    row: error.row,
                    code: error.code,
                    field: error.field ?? '',
                  }),
                ),
              ]);
            });
          }}
        >
          {t(m.prices.runImport)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="price-import-file" className="text-sm font-medium">
            {t(m.prices.importFile)}
          </label>
          <Input
            id="price-import-file"
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void file.text().then(setContent);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="price-import-mode" className="text-sm font-medium">
            {t(m.prices.importMode)}
          </label>
          <Select
            id="price-import-mode"
            value={mode}
            onValueChange={(value) => {
              setMode(value === 'replace' ? 'replace' : 'upsert');
            }}
            options={[
              { value: 'upsert', label: t(m.prices.modeUpsert) },
              { value: 'replace', label: t(m.prices.modeReplace) },
            ]}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={dryRun}
            onCheckedChange={(checked) => {
              setDryRun(checked);
            }}
          />
          {t(m.prices.dryRun)}
        </label>
        {report.length > 0 ? (
          <ul role="status" className="num max-h-48 overflow-auto text-xs">
            {report.map((line, index) => (
              <li key={`${String(index)}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Dialog>
  );
}

function AdjustDialog({ open, onClose, list, client, run }: DialogProps) {
  const t = useT();
  const [percent, setPercent] = useState('');
  const [rounding, setRounding] = useState<(typeof PRICE_LIST_ROUNDINGS)[number]>('none');
  const [report, setReport] = useState<string[]>([]);
  const adjust = (dryRun: boolean) =>
    run(async () => {
      const result = await callOperation(client, priceListBulkAdjust, {
        id: list.id,
        percent: percent.trim(),
        rounding,
        dry_run: dryRun,
      });
      setReport([
        t(m.prices.bulkResult, { affected: result.affected, skipped: result.skipped }),
        ...result.items
          .slice(0, 20)
          .map((item) =>
            t(m.prices.bulkLine, { from: item.price_amount, to: item.new_price_amount }),
          ),
      ]);
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t(m.prices.bulkTitle)}
      footer={
        <div className="flex gap-2">
          <Button
            disabled={percent.trim() === ''}
            onClick={() => {
              void adjust(true);
            }}
          >
            {t(m.prices.preview)}
          </Button>
          <Button
            variant="primary"
            disabled={percent.trim() === ''}
            onClick={() => {
              void adjust(false);
            }}
          >
            {t(m.prices.apply)}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="price-adjust-percent" className="text-sm font-medium">
            {t(m.prices.bulkPercent)}
          </label>
          <Input
            id="price-adjust-percent"
            className="num"
            inputMode="decimal"
            value={percent}
            onChange={(event) => {
              setPercent(event.target.value);
            }}
          />
          <p className="text-muted-fg text-xs">{t(m.form.adjustPercentHelp)}</p>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="price-adjust-rounding" className="text-sm font-medium">
            {t(m.prices.bulkRounding)}
          </label>
          <Select
            id="price-adjust-rounding"
            value={rounding}
            onValueChange={(value) => {
              const next = PRICE_LIST_ROUNDINGS.find((item) => item === value);
              if (next) setRounding(next);
            }}
            options={PRICE_LIST_ROUNDINGS.map((value) => ({
              value,
              label: t(m.form.roundings[value]),
            }))}
          />
        </div>
        {report.length > 0 ? (
          <ul role="status" className="num text-xs">
            {report.map((line, index) => (
              <li key={`${String(index)}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Dialog>
  );
}
