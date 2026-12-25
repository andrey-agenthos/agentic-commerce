import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  RESTOCK_DECISION_VALUES,
  RETURN_LINE_RESOLUTION_VALUES,
  returnUpdateLines,
  type Return,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import { returnMessages as m } from '../lib/return-messages';
import { ExchangeVariantSelect } from './exchange-variant-select';

type Line = Return['lines'][number];
type Restock = (typeof RESTOCK_DECISION_VALUES)[number];
type Draft = {
  resolution: Line['resolution'];
  variantId: string;
  quantity: string;
  restock: Restock | '';
};

const draftOf = (line: Line): Draft => ({
  resolution: line.resolution,
  variantId: line.exchange_variant_id ?? '',
  quantity: String(line.exchange_quantity ?? (line.quantity_approved || line.quantity_requested)),
  restock: line.restock_decision ?? '',
});

const quantityOf = (draft: Draft) => {
  const value = Number(draft.quantity);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/** §9.6 `return.update_lines`: how each line is resolved and whether its units go back on hand. */
export function ReturnLinesDialog({
  client,
  item,
  onClose,
}: {
  client: ApiClientOptions & { environmentId: string };
  item: Return;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(item.lines.map((line) => [line.id, draftOf(line)])),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const draft = (line: Line) => drafts[line.id] ?? draftOf(line);
  const set = (line: Line, patch: Partial<Draft>) => {
    setDrafts({ ...drafts, [line.id]: { ...draft(line), ...patch } });
  };
  const invalid = item.lines.some((line) => {
    const entry = draft(line);
    return (
      entry.resolution === 'exchange' && (entry.variantId === '' || quantityOf(entry) === null)
    );
  });

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, returnUpdateLines, {
        id: item.id,
        lines: item.lines.map((line) => {
          const entry = draft(line);
          return {
            return_line_id: line.id,
            resolution: entry.resolution,
            ...(entry.resolution === 'exchange'
              ? {
                  exchange_variant_id: entry.variantId,
                  exchange_quantity: quantityOf(entry) ?? 1,
                }
              : {}),
            ...(entry.restock === '' ? {} : { restock_decision: entry.restock }),
          };
        }),
      });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.actions.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.lines.title)}
      description={t(m.lines.body)}
      variant="large"
      footer={
        <Button variant="primary" disabled={busy || invalid} onClick={() => void save()}>
          {t(m.lines.save)}
        </Button>
      }
    >
      <ul className="flex flex-col gap-4">
        {item.lines.map((line) => {
          const entry = draft(line);
          return (
            <li key={line.id} className="flex flex-col gap-2 text-sm">
              <p className="font-medium">{line.product_name}</p>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex w-44 flex-col gap-1">
                  {t(m.create.resolution)}
                  <Select
                    aria-label={t(m.create.resolution)}
                    value={entry.resolution}
                    onValueChange={(value) => {
                      set(line, { resolution: value as Line['resolution'] });
                    }}
                    options={RETURN_LINE_RESOLUTION_VALUES.filter(
                      (value) =>
                        value !== 'exchange' ||
                        line.product_id !== null ||
                        line.resolution === 'exchange',
                    ).map((value) => ({ value, label: t(m.resolution[value]) }))}
                  />
                </label>
                {entry.resolution === 'exchange' && line.product_id !== null ? (
                  <>
                    <label className="flex w-56 flex-col gap-1">
                      {t(m.lines.exchangeVariant)}
                      <ExchangeVariantSelect
                        client={client}
                        productId={line.product_id}
                        value={entry.variantId}
                        onChange={(variantId) => {
                          set(line, { variantId });
                        }}
                      />
                    </label>
                    <label className="flex w-24 flex-col gap-1">
                      {t(m.lines.exchangeQuantity)}
                      <Input
                        inputMode="numeric"
                        value={entry.quantity}
                        onChange={(event) => {
                          set(line, { quantity: event.target.value });
                        }}
                      />
                    </label>
                  </>
                ) : null}
                {line.quantity_received === 0 ? (
                  <label className="flex w-44 flex-col gap-1">
                    {t(m.receive.restock)}
                    <Select
                      aria-label={t(m.receive.restock)}
                      value={entry.restock}
                      placeholder={t(m.lines.restockDefault)}
                      onValueChange={(value) => {
                        set(line, { restock: value as Restock });
                      }}
                      options={RESTOCK_DECISION_VALUES.map((value) => ({
                        value,
                        label: t(m.restock[value]),
                      }))}
                    />
                  </label>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {problem ? (
        <p role="alert" className="text-bad-fg mt-3 text-sm">
          {problem}
        </p>
      ) : null}
    </Dialog>
  );
}
