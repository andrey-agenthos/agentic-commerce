import { ApiRequestError, callOperation } from '@commerce/api-client';
import { inventoryAdjust } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, inputClass } from '../../../shared/ui';
import { reasonsQuery, warehouseChoicesQuery } from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F10 §12.4: the adjustment form (SKU, warehouse, change, reason, note, unit cost on receipts). */
export function AdjustPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: reasons } = useSuspenseQuery(reasonsQuery(api, environmentId));
  const { data: warehouses } = useSuspenseQuery(warehouseChoicesQuery(api, environmentId));
  const [sku, setSku] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [setMode, setSetMode] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [reasonCode, setReasonCode] = useState('');
  const [note, setNote] = useState('');
  const [cost, setCost] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reason = reasons.items.find((item) => item.code === reasonCode);
  const choices = reasons.items.filter((item) => item.is_active);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    setMessage(null);
    try {
      const amount = Number(quantity);
      const result = await callOperation({ ...api, environmentId }, inventoryAdjust, {
        items: [
          {
            variant_id: `sku:${sku.trim()}`,
            warehouse_id: warehouseId,
            ...(setMode ? { set_quantity: amount } : { delta: amount }),
            reason_code: reasonCode,
            ...(note === '' ? {} : { note }),
            ...(reason?.captures_unit_cost === true && cost !== ''
              ? { unit_cost: { amount: cost } }
              : {}),
          },
        ],
      });
      setMessage(
        t(m.adjust.saved, {
          quantity: String(result.results[0]?.stock?.quantity_on_hand ?? ''),
        }),
      );
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.adjust.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t(m.adjust.title)} />
      <form
        className="flex max-w-xl flex-col gap-4 p-6"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.sku)}
          <input
            className={inputClass}
            required
            value={sku}
            onChange={(event) => {
              setSku(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.warehouse)}
          <select
            className={inputClass}
            required
            value={warehouseId}
            onChange={(event) => {
              setWarehouseId(event.target.value);
            }}
          >
            <option value="">{t(m.adjust.choose)}</option>
            {warehouses.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.mode)}
          <select
            className={inputClass}
            value={setMode ? 'set' : 'delta'}
            onChange={(event) => {
              setSetMode(event.target.value === 'set');
            }}
          >
            <option value="delta">{t(m.adjust.modeDelta)}</option>
            <option value="set">{t(m.adjust.modeSet)}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.quantity)}
          <input
            className={inputClass}
            type="number"
            step={1}
            required
            value={quantity}
            onChange={(event) => {
              setQuantity(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.reason)}
          <select
            className={inputClass}
            required
            value={reasonCode}
            onChange={(event) => {
              setReasonCode(event.target.value);
            }}
          >
            <option value="">{t(m.adjust.choose)}</option>
            {choices.map((item) => (
              <option key={item.id} value={item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {reason?.captures_unit_cost === true ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.adjust.unitCost)}
            <input
              className={inputClass}
              inputMode="decimal"
              value={cost}
              onChange={(event) => {
                setCost(event.target.value);
              }}
            />
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.note)}
          <input
            className={inputClass}
            required={reason?.requires_note === true}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        {message === null ? null : <p role="status">{message}</p>}
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {t(m.adjust.submit)}
          </Button>
        </div>
      </form>
    </>
  );
}
