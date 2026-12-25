import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  RESTOCK_DECISION_VALUES,
  RETURN_CONDITION_VALUES,
  RETURN_METHOD_VALUES,
  returnApprove,
  returnCancel,
  returnComplete,
  returnMarkInTransit,
  returnReceive,
  returnReject,
  type Return,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { useAccess } from '../../../shared/access';
import { returnWarehousesQuery } from '../api/queries';
import { returnMessages as m } from '../lib/return-messages';
import { ReturnResolution } from './return-resolution';

type Condition = (typeof RETURN_CONDITION_VALUES)[number];
type Restock = (typeof RESTOCK_DECISION_VALUES)[number];
type Method = (typeof RETURN_METHOD_VALUES)[number];
type Kind = 'approve' | 'reject' | 'transit' | 'receive' | 'complete' | 'cancel';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  item: Return;
  permissions: { approve: boolean; write: boolean; receive: boolean; refund: boolean };
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

const count = (value: string | undefined) => {
  const parsed = Number(value ?? '');
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};

/**
 * The status actions of a return (§12.5): Approve and Reject while requested, Mark as shipped
 * back and Receive items once approved, Complete once received (or approved with `keep_item`),
 * Cancel until received. Each needs its own permission.
 */
export function ReturnActions({ client, item, permissions }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Kind | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [conditions, setConditions] = useState<Record<string, Condition>>({});
  const [restocks, setRestocks] = useState<Record<string, Restock>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [lineWarehouses, setLineWarehouses] = useState<Record<string, string>>({});
  const [scan, setScan] = useState('');
  const [scanned, setScanned] = useState(false);
  const [scanProblem, setScanProblem] = useState<string | null>(null);
  const [method, setMethod] = useState<Method>(item.return_method);
  const [warehouse, setWarehouse] = useState(item.return_warehouse_id ?? '');
  const access = useAccess();
  const warehouses = useQuery({
    ...returnWarehousesQuery(client, client.environmentId),
    enabled: access.can('warehouses:read') && (dialog === 'approve' || dialog === 'receive'),
  });
  const warehouseOptions = (warehouses.data?.items ?? []).map((entry) => ({
    value: entry.id,
    label: entry.name,
  }));
  const [waive, setWaive] = useState(false);
  const [notify, setNotify] = useState(true);
  const [closeRemaining, setCloseRemaining] = useState(false);
  const [text, setText] = useState('');
  const [carrier, setCarrier] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const status = item.status;
  const outstanding = (line: Return['lines'][number]) =>
    line.quantity_approved - line.quantity_received;
  const receivable = item.lines.filter((line) => outstanding(line) > 0);

  const open = (kind: Kind) => {
    setProblem(null);
    setText('');
    setCarrier('');
    setWaive(false);
    setNotify(true);
    setCloseRemaining(false);
    setConditions({});
    setRestocks(
      Object.fromEntries(
        item.lines.flatMap((line) =>
          line.restock_decision === null ? [] : [[line.id, line.restock_decision]],
        ),
      ),
    );
    setNotes({});
    setLineWarehouses({});
    setScan('');
    setScanned(false);
    setScanProblem(null);
    setMethod(item.return_method);
    setWarehouse(item.return_warehouse_id ?? '');
    setQuantities(
      Object.fromEntries(
        item.lines.map((line) => [
          line.id,
          String(kind === 'approve' ? line.quantity_requested : outstanding(line)),
        ]),
      ),
    );
    setDialog(kind);
  };

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      setDialog(null);
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.actions.failed));
    } finally {
      setBusy(false);
    }
  };

  /** A barcode reader types the SKU and Enter: one more unit of that line. */
  const addScanned = () => {
    const sku = scan.trim();
    if (sku === '') return;
    setScan('');
    const lines = receivable.filter((line) => line.sku?.toLowerCase() === sku.toLowerCase());
    if (lines.length === 0) {
      setScanProblem(t(m.receive.scanUnknown, { sku }));
      return;
    }
    const counted = scanned
      ? quantities
      : Object.fromEntries(receivable.map((line) => [line.id, '0']));
    const open = lines.find((line) => (count(counted[line.id]) ?? 0) < outstanding(line));
    setScanned(true);
    setScanProblem(open ? null : t(m.receive.scanTooMany, { sku }));
    setQuantities(
      open ? { ...counted, [open.id]: String((count(counted[open.id]) ?? 0) + 1) } : counted,
    );
  };

  const invalidApprove = item.lines.some((line) => {
    const value = count(quantities[line.id]);
    return value === null || value > line.quantity_requested;
  });
  const invalidReceive = receivable.some((line) => {
    const value = count(quantities[line.id]);
    return value === null || value > outstanding(line);
  });

  const button = (kind: Kind, label: string, primary = false) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      disabled={busy}
      onClick={() => {
        open(kind);
      }}
    >
      {label}
    </Button>
  );
  const problemLine = problem ? (
    <p role="alert" className="text-bad-fg text-sm">
      {problem}
    </p>
  ) : null;
  const dialogProps = (kind: Kind) => ({
    open: dialog === kind,
    onOpenChange: (next: boolean) => {
      if (!next) setDialog(null);
    },
  });
  const submit = (label: string, action: () => Promise<unknown>, disabled = false) => (
    <Button
      variant="primary"
      disabled={busy || disabled}
      onClick={() => {
        void run(action);
      }}
    >
      {label}
    </Button>
  );

  const canComplete =
    permissions.write &&
    permissions.refund &&
    (status === 'received' || (status === 'approved' && item.return_method === 'keep_item'));
  const canReceive =
    permissions.receive &&
    (status === 'approved' || status === 'in_transit') &&
    receivable.length > 0;

  return (
    <>
      {status === 'requested' && permissions.approve
        ? button('approve', t(m.actions.approve), true)
        : null}
      {status === 'requested' && permissions.approve ? button('reject', t(m.actions.reject)) : null}
      {status === 'approved' && permissions.write && item.return_method !== 'keep_item'
        ? button('transit', t(m.actions.markInTransit))
        : null}
      {canReceive ? button('receive', t(m.actions.receive), true) : null}
      {canComplete ? button('complete', t(m.actions.complete), true) : null}
      {(status === 'requested' || status === 'approved' || status === 'in_transit') &&
      permissions.write
        ? button('cancel', t(m.actions.cancel))
        : null}

      <Dialog
        {...dialogProps('approve')}
        title={t(m.approve.title)}
        description={t(m.approve.body)}
        footer={submit(
          t(m.actions.approve),
          () =>
            callOperation(client, returnApprove, {
              id: item.id,
              lines: item.lines.map((line) => ({
                return_line_id: line.id,
                quantity_approved: count(quantities[line.id]) ?? 0,
              })),
              return_method: method,
              ...(warehouse === '' ? {} : { return_warehouse_id: warehouse }),
              waive_fees: waive,
            }),
          invalidApprove,
        )}
      >
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-2">
            {item.lines.map((line) => (
              <li key={line.id} className="flex items-end justify-between gap-3 text-sm">
                <p className="min-w-0 font-medium">{line.product_name}</p>
                <Field label={t(m.approve.quantityOf, { max: line.quantity_requested })}>
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    value={quantities[line.id] ?? ''}
                    onChange={(event) => {
                      setQuantities({ ...quantities, [line.id]: event.target.value });
                    }}
                  />
                </Field>
              </li>
            ))}
          </ul>
          <Field label={t(m.approve.method)}>
            <Select
              aria-label={t(m.approve.method)}
              value={method}
              onValueChange={(value) => {
                setMethod(value as Method);
              }}
              options={RETURN_METHOD_VALUES.map((value) => ({ value, label: t(m.method[value]) }))}
            />
          </Field>
          {warehouseOptions.length > 0 && method !== 'keep_item' ? (
            <Field label={t(m.approve.warehouse)}>
              <Select
                aria-label={t(m.approve.warehouse)}
                value={warehouse}
                onValueChange={setWarehouse}
                options={warehouseOptions}
              />
            </Field>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={waive} onCheckedChange={setWaive} />
            <span>{t(m.approve.waiveFees)}</span>
          </label>
          {problemLine}
        </div>
      </Dialog>

      <Dialog
        {...dialogProps('reject')}
        title={t(m.reject.title)}
        footer={submit(
          t(m.actions.reject),
          () =>
            callOperation(client, returnReject, {
              id: item.id,
              rejection_reason: text.trim(),
              notify_customer: notify,
            }),
          text.trim() === '',
        )}
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.reject.reason)}>
            <Textarea
              rows={3}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={notify} onCheckedChange={setNotify} />
            <span>{t(m.reject.notify)}</span>
          </label>
          {problemLine}
        </div>
      </Dialog>

      <Dialog
        {...dialogProps('transit')}
        title={t(m.transit.title)}
        footer={submit(t(m.actions.markInTransit), () =>
          callOperation(client, returnMarkInTransit, {
            id: item.id,
            ...(text.trim() === '' ? {} : { tracking_number: text.trim() }),
            ...(carrier.trim() === '' ? {} : { carrier: carrier.trim() }),
          }),
        )}
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.transit.trackingNumber)}>
            <Input
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </Field>
          <Field label={t(m.transit.carrier)}>
            <Input
              value={carrier}
              onChange={(event) => {
                setCarrier(event.target.value);
              }}
            />
          </Field>
          {problemLine}
        </div>
      </Dialog>

      <Dialog
        {...dialogProps('receive')}
        title={t(m.receive.title)}
        description={t(m.receive.body)}
        variant="large"
        footer={submit(
          t(m.actions.receive),
          () =>
            callOperation(client, returnReceive, {
              id: item.id,
              items: receivable.map((line) => {
                const condition = conditions[line.id];
                const restock = restocks[line.id];
                const note = (notes[line.id] ?? '').trim();
                const lineWarehouse = lineWarehouses[line.id];
                return {
                  return_line_id: line.id,
                  quantity_received: count(quantities[line.id]) ?? 0,
                  ...(condition ? { condition } : {}),
                  ...(restock ? { restock_decision: restock } : {}),
                  ...(lineWarehouse ? { restock_warehouse_id: lineWarehouse } : {}),
                  ...(note === '' ? {} : { note }),
                };
              }),
              close_remaining: closeRemaining,
            }),
          invalidReceive,
        )}
      >
        <div className="flex flex-col gap-3">
          {receivable.some((line) => line.sku !== null) ? (
            <div className="flex flex-col gap-1">
              <Field label={t(m.receive.scan)}>
                <Input
                  value={scan}
                  onChange={(event) => {
                    setScan(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    addScanned();
                  }}
                />
              </Field>
              <p
                className={scanProblem === null ? 'text-muted-fg text-xs' : 'text-bad-fg text-xs'}
                role="status"
              >
                {scanProblem ?? t(m.receive.scanHelp)}
              </p>
            </div>
          ) : null}
          <ul className="flex flex-col gap-3">
            {receivable.map((line) => (
              <li key={line.id} className="flex flex-col gap-2 text-sm">
                <p className="font-medium">{line.product_name}</p>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label={t(m.receive.quantityOf, { max: outstanding(line) })}>
                    <Input
                      className="w-24"
                      inputMode="numeric"
                      value={quantities[line.id] ?? ''}
                      onChange={(event) => {
                        setQuantities({ ...quantities, [line.id]: event.target.value });
                      }}
                    />
                  </Field>
                  <Field label={t(m.receive.condition)}>
                    <Select
                      aria-label={t(m.receive.condition)}
                      value={conditions[line.id] ?? ''}
                      onValueChange={(value) => {
                        setConditions({ ...conditions, [line.id]: value as Condition });
                      }}
                      options={RETURN_CONDITION_VALUES.map((value) => ({
                        value,
                        label: t(m.condition[value]),
                      }))}
                    />
                  </Field>
                  <Field label={t(m.receive.restock)}>
                    <Select
                      aria-label={t(m.receive.restock)}
                      value={restocks[line.id] ?? ''}
                      onValueChange={(value) => {
                        setRestocks({ ...restocks, [line.id]: value as Restock });
                      }}
                      options={RESTOCK_DECISION_VALUES.map((value) => ({
                        value,
                        label: t(m.restock[value]),
                      }))}
                    />
                  </Field>
                  {warehouseOptions.length > 1 && restocks[line.id] !== 'do_not_restock' ? (
                    <Field label={t(m.receive.warehouse)}>
                      <Select
                        aria-label={t(m.receive.warehouse)}
                        value={lineWarehouses[line.id] ?? item.return_warehouse_id ?? ''}
                        onValueChange={(value) => {
                          setLineWarehouses({ ...lineWarehouses, [line.id]: value });
                        }}
                        options={warehouseOptions}
                      />
                    </Field>
                  ) : null}
                  <Field label={t(m.receive.note)}>
                    <Input
                      maxLength={1000}
                      value={notes[line.id] ?? ''}
                      onChange={(event) => {
                        setNotes({ ...notes, [line.id]: event.target.value });
                      }}
                    />
                  </Field>
                </div>
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={closeRemaining} onCheckedChange={setCloseRemaining} />
            <span>{t(m.receive.closeRemaining)}</span>
          </label>
          {problemLine}
        </div>
      </Dialog>

      <Dialog
        {...dialogProps('complete')}
        title={t(m.complete.title, { number: item.number })}
        description={t(m.complete.body)}
        footer={submit(t(m.actions.complete), () =>
          callOperation(client, returnComplete, { id: item.id }),
        )}
      >
        <div className="flex flex-col gap-3">
          <ReturnResolution client={client} item={item} />
          {problemLine}
        </div>
      </Dialog>

      <Dialog
        {...dialogProps('cancel')}
        title={t(m.cancel.title)}
        footer={submit(
          t(m.actions.cancel),
          () => callOperation(client, returnCancel, { id: item.id, reason: text.trim() }),
          text.trim() === '',
        )}
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.cancel.reason)}>
            <Textarea
              rows={2}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </Field>
          {problemLine}
        </div>
      </Dialog>
    </>
  );
}
