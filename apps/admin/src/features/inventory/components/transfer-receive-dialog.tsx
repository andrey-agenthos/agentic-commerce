import { callOperation } from '@commerce/api-client';
import { stockTransferReceive, type StockTransfer } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, useToast } from '../../../shared/ui';
import { variantByCode, type Client } from '../api/count-queries';
import { apiMessage } from '../lib/api-message';
import { wholeNumber } from '../lib/paste-lines';
import { transferMessages as m } from '../lib/transfer-messages';

type Line = StockTransfer['lines'][number];
type Entry = { received: string; damaged: string };
const NONE: Entry = { received: '0', damaged: '0' };

/** §12.8 receive mode: units per line, a scan adds one, damaged units are written off. */
export function TransferReceiveDialog({
  client,
  transfer,
  destination,
  onClose,
}: {
  client: Client;
  transfer: StockTransfer;
  destination: string;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [code, setCode] = useState('');
  const [scanProblem, setScanProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = transfer.lines.filter((line) => line.quantity_remaining > 0);
  const entryOf = (line: Line) => entries[line.id] ?? NONE;
  const unitsOf = (line: Line) => {
    const entry = entryOf(line);
    const received = wholeNumber(entry.received === '' ? '0' : entry.received);
    const damaged = wholeNumber(entry.damaged === '' ? '0' : entry.damaged);
    return received === undefined || damaged === undefined ? undefined : { received, damaged };
  };
  const invalid = (line: Line) => {
    const units = unitsOf(line);
    return units === undefined || units.received + units.damaged > line.quantity_remaining;
  };
  const items = open.flatMap((line) => {
    const units = unitsOf(line);
    return units && units.received + units.damaged > 0 ? [{ line_id: line.id, ...units }] : [];
  });
  const change = (line: Line, patch: Partial<Entry>) => {
    setEntries((current) => ({
      ...current,
      [line.id]: { ...(current[line.id] ?? NONE), ...patch },
    }));
  };

  const scan = async () => {
    const wanted = code.trim();
    if (wanted === '') return;
    setCode('');
    setScanProblem(null);
    let line = transfer.lines.find((item) => item.sku?.toLowerCase() === wanted.toLowerCase());
    if (!line) {
      // Not a SKU of the transfer: the code may be the barcode of one of its products.
      const variant = await variantByCode(client, wanted).catch(() => undefined);
      line = transfer.lines.find((item) => item.variant_id === variant?.id);
    }
    if (!line) {
      setScanProblem(t(m.receive.unknown, { code: wanted }));
      return;
    }
    const found = line;
    const units = unitsOf(found);
    if (!units || units.received + units.damaged >= found.quantity_remaining) {
      setScanProblem(t(m.receive.full, { code: wanted }));
      return;
    }
    setEntries((current) => {
      const entry = current[found.id] ?? NONE;
      return {
        ...current,
        [found.id]: { ...entry, received: String((wholeNumber(entry.received) ?? 0) + 1) },
      };
    });
  };

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, stockTransferReceive, { id: transfer.id, items });
      show({
        message: t(m.receive.done, {
          count: items.reduce((sum, item) => sum + item.received, 0),
          warehouse: destination,
        }),
      });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(apiMessage(error, t(m.receive.failed)));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      variant="large"
      title={t(m.receive.title, { number: transfer.number })}
      description={t(m.receive.body)}
      footerStart={
        <Button
          onClick={() => {
            setEntries(
              Object.fromEntries(
                open.map((line) => {
                  const damaged = unitsOf(line)?.damaged ?? 0;
                  return [
                    line.id,
                    {
                      received: String(Math.max(line.quantity_remaining - damaged, 0)),
                      damaged: String(damaged),
                    },
                  ];
                }),
              ),
            );
          }}
        >
          {t(m.receive.all)}
        </Button>
      }
      footer={
        <Button
          variant="primary"
          disabled={busy || items.length === 0 || open.some(invalid)}
          onClick={() => void submit()}
        >
          {t(m.receive.submit)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <form
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void scan();
          }}
        >
          <label htmlFor={`${id}-scan`}>{t(m.receive.scan)}</label>
          <Input
            id={`${id}-scan`}
            className="num"
            autoComplete="off"
            aria-describedby={`${id}-scan-help`}
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
            }}
          />
          <p id={`${id}-scan-help`} className="text-muted-fg text-xs">
            {t(m.receive.scanHelp)}
          </p>
          {scanProblem ? (
            <p role="alert" className="text-bad-fg">
              {scanProblem}
            </p>
          ) : null}
        </form>
        <table className="w-full">
          <thead className="text-muted-fg text-left text-xs">
            <tr>
              <th className="py-1 pr-3 font-normal">{t(m.receive.item)}</th>
              <th className="py-1 pr-3 text-right font-normal">{t(m.receive.remaining)}</th>
              <th className="py-1 pr-3 font-normal">{t(m.receive.received)}</th>
              <th className="py-1 font-normal">{t(m.receive.damaged)}</th>
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {open.map((line) => (
              <tr key={line.id} className="align-top">
                <td className="py-2 pr-3">
                  <span className="block">{line.name}</span>
                  <span className="num text-muted-fg text-xs">{line.sku}</span>
                  {invalid(line) ? (
                    <p role="alert" className="text-bad-fg text-xs">
                      {t(m.receive.exceeds, { count: line.quantity_remaining })}
                    </p>
                  ) : null}
                </td>
                <td className="num py-3 pr-3 text-right">{line.quantity_remaining}</td>
                <td className="w-28 py-2 pr-3">
                  <Input
                    inputMode="numeric"
                    className="num"
                    aria-label={t(m.receive.receivedOf, { name: line.name })}
                    value={entryOf(line).received}
                    onChange={(event) => {
                      change(line, { received: event.target.value });
                    }}
                  />
                </td>
                <td className="w-28 py-2">
                  <Input
                    inputMode="numeric"
                    className="num"
                    aria-label={t(m.receive.damagedOf, { name: line.name })}
                    value={entryOf(line).damaged}
                    onChange={(event) => {
                      change(line, { damaged: event.target.value });
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
