import { ApiRequestError, callOperation } from '@commerce/api-client';
import { inventoryAdjust, type GridOutput, type GridRow } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Popover, Select } from '../../../shared/ui';
import { reasonsQuery, stockGridQuery } from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';
import { StockDrawer } from './stock-drawer';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The adjust operation takes at most this many items (F10 §9.4). */
export const GRID_BATCH_SIZE = 100;

type Cell = NonNullable<GridRow['cells'][number]>;

export type StagedEdit = {
  key: string;
  variantId: string;
  stockId: string | null;
  sku: string;
  warehouseId: string;
  warehouseName: string;
  from: number | null;
  to: number;
  error?: string;
};

const keyOf = (variantId: string, warehouseId: string) => `${variantId}:${warehouseId}`;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

type EditorProps = {
  cell: Cell | null;
  staged: StagedEdit | undefined;
  disabled: boolean;
  label: string;
  onStage: (to: number) => void;
  onDetails: (stockId: string) => void;
};

function CellEditor({ cell, staged, disabled, label, onStage, onDetails }: EditorProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'set' | 'delta'>('set');
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState(false);
  const current = staged?.to ?? cell?.quantity_on_hand ?? null;

  const apply = () => {
    const amount = Number(value);
    if (value.trim() === '' || !Number.isInteger(amount)) {
      setProblem(true);
      return;
    }
    const base = current ?? 0;
    const next = mode === 'set' ? amount : base + amount;
    if (next < 0) {
      setProblem(true);
      return;
    }
    onStage(next);
    setProblem(false);
    setValue('');
    setOpen(false);
  };

  const shown = current === null ? '—' : String(current);
  const trigger = (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      className={`w-full rounded px-2 py-1 text-right text-sm tabular-nums ${
        staged === undefined ? 'hover:bg-subtle' : 'bg-warn-bg text-warn-fg'
      } ${staged?.error === undefined ? '' : 'ring-bad-dot ring-1'}`}
    >
      {shown}
    </button>
  );
  if (disabled) return trigger;
  return (
    <Popover
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setProblem(false);
      }}
      align="end"
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <Select
          value={mode}
          aria-label={t(m.grid.modeSet)}
          onValueChange={(next) => {
            setMode(next === 'delta' ? 'delta' : 'set');
          }}
          options={[
            { value: 'set', label: t(m.grid.modeSet) },
            { value: 'delta', label: t(m.grid.modeDelta) },
          ]}
        />
        <Input
          type="number"
          step={1}
          aria-label={t(m.grid.quantity)}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        {problem ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(m.grid.invalidQuantity)}
          </p>
        ) : null}
        {cell === null ? null : (
          <p className="text-muted-fg flex gap-2 text-xs">
            <span>{t(m.grid.available, { value: String(cell.quantity_available) })}</span>
            <span>{t(m.grid.incoming, { value: String(cell.quantity_incoming) })}</span>
          </p>
        )}
        <div className="flex items-center justify-between">
          {cell === null ? (
            <span />
          ) : (
            <Button
              type="button"
              onClick={() => {
                setOpen(false);
                onDetails(cell.stock_id);
              }}
            >
              {t(m.grid.details)}
            </Button>
          )}
          <Button type="submit" variant="primary">
            {t(m.grid.stage)}
          </Button>
        </div>
      </form>
    </Popover>
  );
}

type Props = { canAdjust: boolean };

/** F10 §12.4 A: the variant × warehouse grid with inline cell edits and a batch tray. */
export function StockGrid({ canAdjust }: Props) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [search, setSearch] = useState('');
  const [onlyStocked, setOnlyStocked] = useState(false);
  const [edits, setEdits] = useState<Record<string, StagedEdit>>({});
  const [reasonCode, setReasonCode] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [drawerId, setDrawerId] = useState<string | null>(null);

  const grid = useQuery(
    stockGridQuery(api, environmentId, { search, onlyStocked, warehouseIds: [], first: 50 }),
  );
  const reasons = useQuery(reasonsQuery(api, environmentId));
  const data: GridOutput | undefined = grid.data;
  const staged = Object.values(edits);
  const choices = (reasons.data?.items ?? []).filter((item) => item.is_active);

  const stage = (edit: StagedEdit) => {
    setMessage(null);
    setEdits((previous) => {
      const rest = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== edit.key));
      return edit.from === edit.to ? rest : { ...rest, [edit.key]: edit };
    });
  };

  const save = async () => {
    setBusy(true);
    setMessage(null);
    let saved = 0;
    const failures: Record<string, string> = {};
    try {
      for (const group of chunk(staged, GRID_BATCH_SIZE)) {
        const result = await callOperation(client, inventoryAdjust, {
          on_error: 'reject_failed_rows',
          items: group.map((edit) => ({
            ...(edit.stockId === null
              ? { variant_id: edit.variantId, warehouse_id: edit.warehouseId }
              : { stock_id: edit.stockId }),
            set_quantity: edit.to,
            reason_code: reasonCode,
          })),
        });
        for (const row of result.results) {
          const edit = group[row.index];
          if (edit === undefined) continue;
          if (row.error === undefined) saved += 1;
          else failures[edit.key] = row.error.message ?? row.error.code;
        }
      }
      setEdits((previous) => {
        const next: Record<string, StagedEdit> = {};
        for (const [key, edit] of Object.entries(previous)) {
          const error = failures[key];
          if (error !== undefined) next[key] = { ...edit, error };
        }
        return next;
      });
      const failed = Object.keys(failures).length;
      setMessage(
        failed === 0
          ? t(m.grid.saved, { count: String(saved) })
          : t(m.grid.partial, { saved: String(saved), failed: String(failed) }),
      );
      setReviewing(failed > 0);
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setMessage(first?.message ?? t(m.grid.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-6">
      <div className="flex items-center gap-3">
        <Input
          aria-label={t(m.grid.search)}
          placeholder={t(m.grid.search)}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <Checkbox
            checked={onlyStocked}
            onCheckedChange={(next) => {
              setOnlyStocked(next);
            }}
          />
          {t(m.grid.onlyStocked)}
        </label>
      </div>
      {canAdjust ? null : <p className="text-muted-fg text-sm">{t(m.grid.readOnly)}</p>}
      {data === undefined ? null : data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.grid.empty)}</p>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left text-xs">
                <th className="px-2 py-1">{t(m.grid.sku)}</th>
                {data.warehouses.map((warehouse) => (
                  <th key={warehouse.id} className="px-2 py-1 text-right">
                    {warehouse.name}
                  </th>
                ))}
                <th className="px-2 py-1 text-right">{t(m.grid.total)}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => {
                const sku = row.variant.sku ?? row.variant.id;
                return (
                  <tr key={row.variant.id} className="border-border border-t">
                    <td className="px-2 py-1">
                      <div className="font-mono">{sku}</div>
                      <div className="text-muted-fg text-xs">{row.variant.product_name}</div>
                    </td>
                    {data.warehouses.map((warehouse, index) => {
                      const cell = row.cells[index] ?? null;
                      const key = keyOf(row.variant.id, warehouse.id);
                      return (
                        <td key={warehouse.id} className="px-1 py-1">
                          <CellEditor
                            cell={cell}
                            staged={edits[key]}
                            disabled={!canAdjust}
                            label={
                              cell === null
                                ? t(m.grid.emptyCellLabel, { sku, warehouse: warehouse.name })
                                : t(m.grid.cellLabel, {
                                    sku,
                                    warehouse: warehouse.name,
                                    quantity: String(cell.quantity_on_hand),
                                  })
                            }
                            onStage={(to) => {
                              stage({
                                key,
                                variantId: row.variant.id,
                                stockId: cell?.stock_id ?? null,
                                sku,
                                warehouseId: warehouse.id,
                                warehouseName: warehouse.name,
                                from: cell?.quantity_on_hand ?? null,
                                to,
                              });
                            }}
                            onDetails={setDrawerId}
                          />
                        </td>
                      );
                    })}
                    <td className="px-2 py-1 text-right tabular-nums">{row.total_on_hand}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {message === null ? null : <p role="status">{message}</p>}
      {staged.length === 0 ? null : (
        <div className="bg-panel border-border sticky bottom-0 flex items-center gap-3 rounded-lg border p-3">
          <span className="text-sm font-medium">
            {t(m.grid.tray, { count: String(staged.length) })}
          </span>
          <Select
            value={reasonCode}
            onValueChange={setReasonCode}
            placeholder={t(m.grid.choose)}
            aria-label={t(m.grid.reason)}
            options={choices.map((item) => ({ value: item.code, label: item.name }))}
          />
          <span className="ml-auto flex gap-2">
            <Button
              type="button"
              onClick={() => {
                setEdits({});
                setReviewing(false);
              }}
            >
              {t(m.grid.discard)}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={reasonCode === '' || busy}
              onClick={() => {
                setReviewing(true);
              }}
            >
              {t(m.grid.review)}
            </Button>
          </span>
        </div>
      )}
      <Dialog
        open={reviewing}
        onOpenChange={setReviewing}
        title={t(m.grid.reviewTitle)}
        variant="large"
        footer={
          <Button
            type="button"
            variant="primary"
            disabled={busy || staged.length === 0 || reasonCode === ''}
            onClick={() => {
              void save();
            }}
          >
            {busy ? t(m.grid.saving) : t(m.grid.save)}
          </Button>
        }
      >
        <ul className="flex flex-col gap-1 overflow-auto text-sm">
          {staged.map((edit) => (
            <li key={edit.key} className={edit.error === undefined ? '' : 'text-bad-fg'}>
              {edit.error === undefined
                ? t(m.grid.reviewChange, {
                    sku: edit.sku,
                    warehouse: edit.warehouseName,
                    from: edit.from === null ? '—' : String(edit.from),
                    to: String(edit.to),
                  })
                : t(m.grid.rowError, {
                    sku: edit.sku,
                    warehouse: edit.warehouseName,
                    message: edit.error,
                  })}
            </li>
          ))}
        </ul>
      </Dialog>
      <StockDrawer
        stockId={drawerId}
        onClose={() => {
          setDrawerId(null);
        }}
      />
    </div>
  );
}
