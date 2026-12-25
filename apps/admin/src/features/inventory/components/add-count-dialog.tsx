import { callOperation } from '@commerce/api-client';
import { stocktakeRecordCounts } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Button, Dialog, Input } from '../../../shared/ui';
import { stocktakeQuery, variantSearch, type Client } from '../api/count-queries';
import { apiMessage } from '../lib/api-message';
import { wholeNumber } from '../lib/paste-lines';
import { stocktakeMessages as m } from '../lib/stocktake-messages';

/** §12.9 "Add item not on list": a found product becomes a line of the stocktake. */
export function AddCountDialog({
  client,
  id,
  found,
  onClose,
}: {
  client: Client;
  id: string;
  /** A scanned product that is not on the list. */
  found?: PickerOption;
  onClose: () => void;
}) {
  const t = useT();
  const fieldId = useId();
  const queryClient = useQueryClient();
  const [variant, setVariant] = useState<PickerOption[]>(found ? [found] : []);
  const [text, setText] = useState('1');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picked = variant[0];
  const quantity = wholeNumber(text);

  const save = async () => {
    if (!picked || quantity === undefined) return;
    setBusy(true);
    setProblem(null);
    try {
      const take = await callOperation(client, stocktakeRecordCounts, {
        id,
        counts: [{ variant_id: picked.id, counted_quantity: quantity }],
        add_if_missing: true,
      });
      queryClient.setQueryData(stocktakeQuery(client, id).queryKey, take);
      onClose();
    } catch (error) {
      setProblem(apiMessage(error, t(m.counting.rejected)));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.counting.add)}
      description={t(m.counting.addBody)}
      footer={
        <Button
          variant="primary"
          disabled={busy || !picked || quantity === undefined}
          onClick={() => void save()}
        >
          {t(m.counting.addSave)}
        </Button>
      }
    >
      <div className="flex min-h-40 flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <span>{t(m.counting.addVariant)}</span>
          <EntityPicker
            label={t(m.counting.addVariant)}
            value={variant}
            onChange={setVariant}
            queryKey={['stocktake-variants', client.environmentId]}
            search={variantSearch(client)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={fieldId}>{t(m.counting.addQuantity)}</label>
          <Input
            id={fieldId}
            inputMode="numeric"
            className="num w-28"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
