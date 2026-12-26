import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button, Input, Textarea } from '../../../shared/ui';
import {
  stockKey,
  transferStockQuery,
  variantsBySku,
  variantSearch,
  type Client,
} from '../api/count-queries';
import { apiMessage } from '../lib/api-message';
import { parsePastedLines, wholeNumber } from '../lib/paste-lines';
import { transferMessages as m } from '../lib/transfer-messages';

export type DraftLine = {
  variantId: string;
  name: string;
  sku: string | null;
  quantity: string;
  note: string;
};

/** Free and incoming units per line, and whether a line asks for more than the source has. */
export function useTransferStock(
  client: Client,
  lines: readonly DraftLine[],
  sourceId: string,
  destinationId: string,
) {
  const { data } = useQuery(
    transferStockQuery(
      client,
      lines.map((line) => line.variantId),
      [sourceId, destinationId].filter((id) => id !== ''),
    ),
  );
  const at = (line: DraftLine, warehouseId: string) =>
    data?.get(stockKey(line.variantId, warehouseId));
  return {
    available: (line: DraftLine) =>
      data === undefined || sourceId === '' ? undefined : (at(line, sourceId)?.available ?? 0),
    incoming: (line: DraftLine) =>
      data === undefined || destinationId === ''
        ? undefined
        : (at(line, destinationId)?.incoming ?? 0),
  };
}

function PasteLines({
  client,
  onAdd,
}: {
  client: Client;
  onAdd: (lines: readonly DraftLine[]) => void;
}) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [added, setAdded] = useState(0);

  const add = async () => {
    setBusy(true);
    setAdded(0);
    const { lines, invalid } = parsePastedLines(text);
    try {
      const found = await variantsBySku(
        client,
        lines.map((line) => line.sku),
      );
      const bySku = new Map(found.map((item) => [item.sku?.toLowerCase(), item]));
      const known = lines.flatMap((line) => {
        const variant = bySku.get(line.sku.toLowerCase());
        return variant
          ? [
              {
                variantId: variant.id,
                name: variant.name,
                sku: variant.sku,
                quantity: String(line.quantity),
                note: '',
              },
            ]
          : [];
      });
      const unknown = lines.filter((line) => !bySku.has(line.sku.toLowerCase()));
      setProblems([
        ...(unknown.length > 0
          ? [t(m.form.pasteUnknown, { skus: unknown.map((line) => line.sku).join(', ') })]
          : []),
        ...(invalid.length > 0 ? [t(m.form.pasteInvalid, { lines: invalid.join(' · ') })] : []),
      ]);
      onAdd(known);
      setAdded(known.length);
      // What was not added stays, to be corrected.
      setText(
        [...unknown.map((line) => `${line.sku},${String(line.quantity)}`), ...invalid].join('\n'),
      );
    } catch (error) {
      setProblems([apiMessage(error, t(m.form.failed))]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id}>{t(m.form.paste)}</label>
      <Textarea
        id={id}
        rows={3}
        className="num"
        aria-describedby={`${id}-help`}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <p id={`${id}-help`} className="text-muted-fg text-xs">
        {t(m.form.pasteHelp)}
      </p>
      {problems.map((problem) => (
        <p key={problem} role="alert" className="text-bad-fg">
          {problem}
        </p>
      ))}
      {added > 0 ? <p role="status">{t(m.form.pasteAdded, { count: added })}</p> : null}
      <div>
        <Button size="sm" disabled={busy || text.trim() === ''} onClick={() => void add()}>
          {t(m.form.pasteAdd)}
        </Button>
      </div>
    </div>
  );
}

/** §12.8 the lines of a draft: search or paste, quantities against the stock of both warehouses. */
export function TransferLinesEditor({
  client,
  lines,
  onChange,
  stock,
  sourceName,
}: {
  client: Client;
  lines: readonly DraftLine[];
  onChange: (lines: DraftLine[]) => void;
  stock: ReturnType<typeof useTransferStock>;
  sourceName: string;
}) {
  const t = useT();
  const [pasting, setPasting] = useState(false);
  const change = (variantId: string, patch: Partial<DraftLine>) => {
    onChange(lines.map((line) => (line.variantId === variantId ? { ...line, ...patch } : line)));
  };
  /** A product that is already listed gets the new quantity on top. */
  const add = (more: readonly DraftLine[]) => {
    const next = new Map(lines.map((line) => [line.variantId, line]));
    for (const line of more) {
      const current = next.get(line.variantId);
      next.set(
        line.variantId,
        current
          ? {
              ...current,
              quantity: String((wholeNumber(current.quantity) ?? 0) + Number(line.quantity)),
            }
          : line,
      );
    }
    onChange([...next.values()]);
  };

  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-semibold">{t(m.form.items)}</h3>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <EntityPicker
            label={t(m.form.addVariant)}
            placeholder={t(m.form.addVariant)}
            value={[]}
            queryKey={['transfer-variant-picker', client.environmentId]}
            search={variantSearch(client)}
            onChange={([picked]) => {
              if (!picked) return;
              add([
                {
                  variantId: picked.id,
                  name: picked.label,
                  sku: picked.secondary ?? null,
                  quantity: '1',
                  note: '',
                },
              ]);
            }}
          />
        </div>
        <Button
          aria-expanded={pasting}
          onClick={() => {
            setPasting(!pasting);
          }}
        >
          {t(m.form.paste)}
        </Button>
      </div>
      {pasting ? <PasteLines client={client} onAdd={add} /> : null}
      {lines.length === 0 ? (
        <p className="text-muted-fg">{t(m.form.noItems)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="text-muted-fg text-left text-xs">
              <tr>
                <th className="py-1 pr-3 font-normal">{t(m.form.item)}</th>
                <th className="py-1 pr-3 text-right font-normal">{t(m.form.atSource)}</th>
                <th className="py-1 pr-3 text-right font-normal">{t(m.form.atDestination)}</th>
                <th className="py-1 pr-3 font-normal">{t(m.form.quantity)}</th>
                <th className="py-1 pr-3 font-normal">{t(m.form.lineNote)}</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {lines.map((line) => {
                const available = stock.available(line);
                const quantity = wholeNumber(line.quantity, 1);
                const short =
                  available !== undefined && quantity !== undefined && quantity > available;
                return (
                  <tr key={line.variantId} className="align-top">
                    <td className="py-2 pr-3">
                      <span className="block">{line.name}</span>
                      <span className="num text-muted-fg text-xs">{line.sku}</span>
                    </td>
                    <td className="num py-3 pr-3 text-right">{available}</td>
                    <td className="num py-3 pr-3 text-right">{stock.incoming(line)}</td>
                    <td className="w-36 py-2 pr-3">
                      <Input
                        inputMode="numeric"
                        className="num"
                        aria-label={t(m.form.quantityOf, { name: line.name })}
                        aria-invalid={quantity === undefined ? true : undefined}
                        value={line.quantity}
                        onChange={(event) => {
                          change(line.variantId, { quantity: event.target.value });
                        }}
                      />
                      {short ? (
                        <p className="text-warn-fg mt-1 text-xs">
                          {t(m.form.onlyAvailable, {
                            count: Math.max(available, 0),
                            warehouse: sourceName,
                          })}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <Input
                        maxLength={500}
                        aria-label={t(m.form.lineNoteOf, { name: line.name })}
                        value={line.note}
                        onChange={(event) => {
                          change(line.variantId, { note: event.target.value });
                        }}
                      />
                    </td>
                    <td className="py-2 text-right">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t(m.form.remove, { name: line.name })}
                        onClick={() => {
                          onChange(lines.filter((item) => item.variantId !== line.variantId));
                        }}
                      >
                        <X aria-hidden="true" className="size-4" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
