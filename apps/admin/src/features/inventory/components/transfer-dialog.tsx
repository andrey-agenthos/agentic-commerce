import { callOperation } from '@commerce/api-client';
import { stockTransferCreate, stockTransferUpdate, type StockTransfer } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DatePicker,
  Dialog,
  Input,
  Select,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { useInventory } from '../hooks/use-inventory';
import { wholeNumber } from '../lib/paste-lines';
import { transferProblem } from '../lib/transfer-errors';
import { transferMessages as m } from '../lib/transfer-messages';
import { TransferLinesEditor, useTransferStock, type DraftLine } from './transfer-lines-editor';

const textOrNull = (value: string) => (value.trim() === '' ? null : value.trim());

const linesOf = (transfer: StockTransfer | undefined): DraftLine[] =>
  (transfer?.lines ?? []).map((line) => ({
    variantId: line.variant_id,
    name: line.name,
    sku: line.sku,
    quantity: String(line.quantity),
    note: line.note ?? '',
  }));

type TransferDialogProps = {
  /** The transfer to edit; without it the dialog creates one. */
  transfer?: StockTransfer;
  /** Prefilled from a selection of stock rows (§12.4). */
  initial?: { sourceId: string; lines: DraftLine[] };
  onClose: () => void;
  onSaved: (transfer: StockTransfer) => void;
};

/** §12.8 create a transfer, or change one: the lines and warehouses are fixed once it shipped. */
export function TransferDialog({ transfer, initial, onClose, onSaved }: TransferDialogProps) {
  const t = useT();
  const id = useId();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { client, warehouses, warehouseName } = useInventory();
  const [sourceId, setSourceId] = useState(
    transfer?.source_warehouse_id ?? initial?.sourceId ?? '',
  );
  const [destinationId, setDestinationId] = useState(transfer?.destination_warehouse_id ?? '');
  const [expected, setExpected] = useState(transfer?.expected_arrival_on ?? '');
  const [carrier, setCarrier] = useState(transfer?.carrier ?? '');
  const [trackingNumber, setTrackingNumber] = useState(transfer?.tracking_number ?? '');
  const [trackingUrl, setTrackingUrl] = useState(transfer?.tracking_url ?? '');
  const [note, setNote] = useState(transfer?.note ?? '');
  const [reference, setReference] = useState(transfer?.external_reference ?? '');
  const [lines, setLines] = useState<DraftLine[]>(() => initial?.lines ?? linesOf(transfer));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stock = useTransferStock(client, lines, sourceId, destinationId);

  const linesEditable = transfer === undefined || transfer.status === 'draft';
  const same = sourceId !== '' && sourceId === destinationId;
  const ready = sourceId !== '' && destinationId !== '' && !same && lines.length > 0;
  const short = lines.some((line) => {
    const available = stock.available(line);
    return available !== undefined && (wholeNumber(line.quantity) ?? 0) > available;
  });
  const choices = warehouses
    .filter((item) => item.is_active)
    .map((item) => ({ value: item.id, label: item.name }));

  const check = (): string | null => {
    if (linesEditable && lines.some((line) => wholeNumber(line.quantity, 1) === undefined)) {
      return t(m.form.quantityInvalid);
    }
    const url = trackingUrl.trim();
    return url === '' || /^https:\/\/\S+$/.test(url) ? null : t(m.form.trackingUrlInvalid);
  };

  const header = {
    expected_arrival_on: textOrNull(expected),
    carrier: textOrNull(carrier),
    tracking_number: textOrNull(trackingNumber),
    tracking_url: textOrNull(trackingUrl),
    note: textOrNull(note),
    external_reference: textOrNull(reference),
  };
  const items = lines.map((line) => ({
    variant_id: line.variantId,
    quantity: Number(line.quantity),
    note: textOrNull(line.note),
  }));

  const save = async (shipNow: boolean) => {
    const invalid = check();
    setProblem(invalid);
    if (invalid !== null) return;
    setBusy(true);
    try {
      const kept = new Set(lines.map((line) => line.variantId));
      const saved = transfer
        ? await callOperation(client, stockTransferUpdate, {
            id: transfer.id,
            expected_version: transfer.version,
            ...header,
            ...(linesEditable
              ? {
                  lines_upsert: items,
                  lines_delete: transfer.lines
                    .filter((line) => !kept.has(line.variant_id))
                    .map((line) => line.id),
                }
              : {}),
          })
        : await callOperation(client, stockTransferCreate, {
            source_warehouse_id: sourceId,
            destination_warehouse_id: destinationId,
            lines: items,
            ship_now: shipNow,
            ...header,
          });
      const done = transfer ? m.form.saved : shipNow ? m.form.shipped : m.form.created;
      show({ message: t(done, { number: saved.number }) });
      await queryClient.invalidateQueries();
      onSaved(saved);
    } catch (error) {
      setProblem(transferProblem(t, error, t(m.form.failed)));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="wide"
      title={transfer ? t(m.form.editTitle, { number: transfer.number }) : t(m.form.createTitle)}
      footer={
        transfer ? (
          <Button
            variant="primary"
            disabled={busy || lines.length === 0}
            onClick={() => void save(false)}
          >
            {t(m.form.save)}
          </Button>
        ) : (
          <>
            <Button disabled={busy || !ready} onClick={() => void save(false)}>
              {t(m.form.saveDraft)}
            </Button>
            <Button
              variant="primary"
              disabled={busy || !ready || short}
              onClick={() => {
                const invalid = check();
                setProblem(invalid);
                if (invalid === null) setConfirming(true);
              }}
            >
              {t(m.form.ship)}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-5 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-source`}>{t(m.form.source)}</label>
            {transfer ? (
              <p id={`${id}-source`}>{warehouseName(sourceId)}</p>
            ) : (
              <Select
                id={`${id}-source`}
                value={sourceId}
                onValueChange={setSourceId}
                placeholder={t(m.form.choose)}
                options={choices}
              />
            )}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-destination`}>{t(m.form.destination)}</label>
            {transfer ? (
              <p id={`${id}-destination`}>{warehouseName(destinationId)}</p>
            ) : (
              <Select
                id={`${id}-destination`}
                value={destinationId}
                onValueChange={setDestinationId}
                placeholder={t(m.form.choose)}
                options={choices}
              />
            )}
            {same ? (
              <p role="alert" className="text-bad-fg text-xs">
                {t(m.form.sameWarehouse)}
              </p>
            ) : null}
          </div>
        </div>
        {linesEditable ? (
          <TransferLinesEditor
            client={client}
            lines={lines}
            onChange={setLines}
            stock={stock}
            sourceName={warehouseName(sourceId)}
          />
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-expected`}>{t(m.form.expected)}</label>
            <DatePicker id={`${id}-expected`} value={expected} onChange={setExpected} />
          </div>
          {(
            [
              ['carrier', m.form.carrier, carrier, setCarrier, 100],
              ['number', m.form.trackingNumber, trackingNumber, setTrackingNumber, 100],
              ['url', m.form.trackingUrl, trackingUrl, setTrackingUrl, 2000],
              ['reference', m.form.reference, reference, setReference, 255],
            ] as const
          ).map(([key, label, value, change, maxLength]) => (
            <div key={key} className="flex flex-col gap-1">
              <label htmlFor={`${id}-${key}`}>{t(label)}</label>
              <Input
                id={`${id}-${key}`}
                maxLength={maxLength}
                value={value}
                onChange={(event) => {
                  change(event.target.value);
                }}
              />
            </div>
          ))}
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor={`${id}-note`}>{t(m.form.note)}</label>
            <Textarea
              id={`${id}-note`}
              rows={2}
              maxLength={2000}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </div>
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.form.ship)}
        body={t(m.sheet.shipBody, {
          count: items.reduce((sum, item) => sum + item.quantity, 0),
          source: warehouseName(sourceId),
          destination: warehouseName(destinationId),
        })}
        confirmLabel={t(m.form.ship)}
        onConfirm={() => {
          setConfirming(false);
          void save(true);
        }}
      />
    </Dialog>
  );
}
