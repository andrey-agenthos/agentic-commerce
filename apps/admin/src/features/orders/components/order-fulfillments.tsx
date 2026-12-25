import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  fulfillmentApprove,
  fulfillmentCancel,
  fulfillmentConfirmPacked,
  fulfillmentMarkDelivered,
  fulfillmentMarkReadyForPickup,
  fulfillmentMarkShipped,
  orderFulfill,
  type Fulfillment,
  type Order,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { FulfillmentLabels, FulfillmentTracking } from '../../shipping';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  Select,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { returnWarehousesQuery } from '../api/queries';
import { workLines } from '../lib/bundles';
import { orderMessages as m } from '../messages';
import { BundleHint } from './bundle-hint';

type Client = ApiClientOptions & { environmentId: string };

const TONES: Record<Fulfillment['status'], StatusTone> = {
  waiting_for_approval: 'warn',
  pending: 'info',
  fulfilled: 'info',
  shipped: 'info',
  ready_for_pickup: 'info',
  delivered: 'ok',
  cancelled: 'neutral',
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Runs one mutation, then refreshes every order query; keeps the API message on failure. */
function useRun(fallback: string) {
  const t = useT();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      done?.();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      // No allocation says where the units are: the dialog asks for the warehouse.
      setProblem(
        first?.code === 'REQUIRED' && first.field === 'warehouse_id'
          ? t(m.fulfillment.warehouseRequired)
          : (first?.message ?? fallback),
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, setProblem, run };
}

/** The Fulfill items action and dialog of §12.3 (slice F18.6). */
export function FulfillAction({ client, order }: { client: Client; order: Order }) {
  const t = useT();
  const { busy, problem, setProblem, run } = useRun(t(m.fulfillment.failed));
  const [open, setOpen] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [tracking, setTracking] = useState('');
  const [carrier, setCarrier] = useState('');
  const [shipNow, setShipNow] = useState(false);
  const [notify, setNotify] = useState(true);
  const [separately, setSeparately] = useState(false);
  const [warehouse, setWarehouse] = useState('');
  const { data: warehouses } = useQuery({
    ...returnWarehousesQuery(client, client.environmentId),
    enabled: open,
    retry: false,
  });
  const fulfillable = workLines(order).filter((line) => line.quantity_to_fulfill > 0);
  const hasBundle = fulfillable.some((line) => line.bundle_parent_line_id !== null);
  const quantityOf = (id: string) => {
    const value = Number(quantities[id] ?? '');
    return Number.isInteger(value) && value > 0 ? value : 0;
  };
  const chosen = fulfillable.filter((line) => quantityOf(line.id) > 0);
  const tooMany = chosen.some((line) => quantityOf(line.id) > line.quantity_to_fulfill);
  if (fulfillable.length === 0) return null;

  return (
    <>
      <Button
        variant="primary"
        onClick={() => {
          setProblem(null);
          setQuantities(
            Object.fromEntries(
              fulfillable.map((line) => [line.id, String(line.quantity_to_fulfill)]),
            ),
          );
          setWarehouse('');
          setTracking('');
          setCarrier('');
          setShipNow(false);
          setNotify(true);
          setSeparately(false);
          setOpen(true);
        }}
      >
        {t(m.fulfillment.fulfill)}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t(m.fulfillment.dialogTitle)}
        description={t(m.fulfillment.dialogBody)}
        footer={
          <Button
            variant="primary"
            disabled={busy || chosen.length === 0 || tooMany}
            onClick={() => {
              void run(
                () =>
                  callOperation(client, orderFulfill, {
                    id: order.id,
                    ...(warehouse === '' ? {} : { warehouse_id: warehouse }),
                    lines: chosen.map((line) => ({
                      order_line_id: line.id,
                      quantity: quantityOf(line.id),
                    })),
                    notify_customer: notify,
                    mark_as_shipped: shipNow,
                    allow_stock_to_be_exceeded: false,
                    confirm_order: false,
                    allow_partial_bundle: separately,
                    ...(tracking.trim() ? { tracking_number: tracking.trim() } : {}),
                    ...(carrier.trim() ? { carrier: carrier.trim() } : {}),
                  }),
                () => {
                  setOpen(false);
                },
              );
            }}
          >
            {t(m.fulfillment.submit)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-2">
            {fulfillable.map((line) => (
              <li key={line.id} className="flex items-end justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{line.product_name}</p>
                  {line.variant_name ? <p className="text-muted-fg">{line.variant_name}</p> : null}
                  <BundleHint order={order} line={line} />
                </div>
                <Field label={t(m.fulfillment.quantityOf, { max: line.quantity_to_fulfill })}>
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    aria-invalid={quantityOf(line.id) > line.quantity_to_fulfill ? true : undefined}
                    value={quantities[line.id] ?? ''}
                    onChange={(event) => {
                      setQuantities({ ...quantities, [line.id]: event.target.value });
                    }}
                  />
                </Field>
              </li>
            ))}
          </ul>
          {(warehouses?.items.length ?? 0) > 0 ? (
            <Field label={t(m.fulfillment.fromWarehouse)}>
              <Select
                aria-label={t(m.fulfillment.fromWarehouse)}
                value={warehouse}
                onValueChange={setWarehouse}
                options={[
                  { value: '', label: t(m.fulfillment.allocatedWarehouse) },
                  ...(warehouses?.items ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  })),
                ]}
              />
            </Field>
          ) : null}
          {order.requires_shipping ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t(m.fulfillment.tracking)}>
                <Input
                  value={tracking}
                  onChange={(event) => {
                    setTracking(event.target.value);
                  }}
                />
              </Field>
              <Field label={t(m.fulfillment.carrier)}>
                <Input
                  value={carrier}
                  onChange={(event) => {
                    setCarrier(event.target.value);
                  }}
                />
              </Field>
            </div>
          ) : null}
          {order.requires_shipping ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={shipNow} onCheckedChange={setShipNow} />
              <span>{t(m.fulfillment.markShippedNow)}</span>
            </label>
          ) : null}
          {hasBundle ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={separately} onCheckedChange={setSeparately} />
              <span>{t(m.fulfillment.bundleSeparately)}</span>
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={notify} onCheckedChange={setNotify} />
            <span>{t(m.fulfillment.notify)}</span>
          </label>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/** One fulfillment card with its next step (§12.2 fulfillment cards, slice F18.6). */
function FulfillmentCard({
  client,
  order,
  fulfillment,
  canFulfill,
  canBuyLabels,
}: {
  client: Client;
  order: Order;
  fulfillment: Fulfillment;
  canFulfill: boolean;
  canBuyLabels: boolean;
}) {
  const t = useT();
  const { busy, problem, setProblem, run } = useRun(t(m.fulfillment.failed));
  const [dialog, setDialog] = useState<'cancel' | 'pickup' | null>(null);
  const [restock, setRestock] = useState(true);
  const [code, setCode] = useState('');
  const [readyCode, setReadyCode] = useState<string | null>(null);
  const names = new Map(order.lines.map((line) => [line.id, line.product_name]));
  const id = fulfillment.id;
  const status = fulfillment.status;
  const step = (label: string, action: () => Promise<unknown>) => (
    <Button
      disabled={busy}
      onClick={() => {
        void run(action);
      }}
    >
      {label}
    </Button>
  );

  return (
    <section className="border-border rounded-lg border p-3 text-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-semibold">
          {t(m.fulfillment.heading, { number: fulfillment.number })}
        </h2>
        <StatusBadge tone={TONES[status]}>{t(m.fulfillment.statuses[status])}</StatusBadge>
      </div>
      {fulfillment.warehouse ? (
        <p className="text-muted-fg">
          {t(m.fulfillment.warehouse, { name: fulfillment.warehouse.name })}
        </p>
      ) : null}
      <ul className="my-2">
        {fulfillment.lines.map((line) => (
          <li key={line.order_line_id} className="num">
            {t(m.fulfillment.units, {
              quantity: line.quantity,
              name: names.get(line.order_line_id) ?? '',
            })}
          </li>
        ))}
      </ul>
      {order.requires_shipping && fulfillment.delivery_type !== 'collection_point' ? (
        <FulfillmentTracking client={client} fulfillment={fulfillment} canTrack={canFulfill} />
      ) : null}
      {(readyCode ?? fulfillment.pickup_code_hint) ? (
        <p className="num">
          {t(m.fulfillment.pickupCode, { code: readyCode ?? fulfillment.pickup_code_hint ?? '' })}
        </p>
      ) : null}
      {canFulfill && status !== 'cancelled' && status !== 'delivered' ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {status === 'waiting_for_approval'
            ? step(t(m.fulfillment.approve), () =>
                callOperation(client, fulfillmentApprove, {
                  id,
                  allow_stock_to_be_exceeded: false,
                }),
              )
            : null}
          {status === 'pending'
            ? step(t(m.fulfillment.confirmPacked), () =>
                callOperation(client, fulfillmentConfirmPacked, {
                  id,
                  allow_stock_to_be_exceeded: false,
                }),
              )
            : null}
          {status === 'fulfilled' && fulfillment.delivery_type === 'collection_point' ? (
            <Button
              disabled={busy}
              onClick={() => {
                void run(async () => {
                  const ready = await callOperation(client, fulfillmentMarkReadyForPickup, { id });
                  setReadyCode(ready.pickup_code);
                });
              }}
            >
              {t(m.fulfillment.readyForPickup)}
            </Button>
          ) : null}
          {status === 'fulfilled' && fulfillment.delivery_type !== 'collection_point'
            ? step(t(m.fulfillment.markShipped), () =>
                callOperation(client, fulfillmentMarkShipped, { id }),
              )
            : null}
          {status === 'shipped'
            ? step(t(m.fulfillment.markDelivered), () =>
                callOperation(client, fulfillmentMarkDelivered, { id }),
              )
            : null}
          {status === 'ready_for_pickup' ? (
            <Button
              onClick={() => {
                setProblem(null);
                setCode('');
                setDialog('pickup');
              }}
            >
              {t(m.fulfillment.markDelivered)}
            </Button>
          ) : null}
          <Button
            onClick={() => {
              setProblem(null);
              setRestock(true);
              setDialog('cancel');
            }}
          >
            {t(m.fulfillment.cancel)}
          </Button>
        </div>
      ) : null}
      {order.requires_shipping && fulfillment.delivery_type !== 'collection_point' ? (
        <FulfillmentLabels
          client={client}
          fulfillmentId={id}
          status={status}
          canBuy={canFulfill ? canBuyLabels : false}
          canTrack={canFulfill}
        />
      ) : null}
      {problem && dialog === null ? (
        <p role="alert" className="text-bad-fg mt-2">
          {problem}
        </p>
      ) : null}

      <Dialog
        open={dialog === 'cancel'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.fulfillment.cancelTitle, { number: fulfillment.number })}
        description={t(m.fulfillment.cancelBody)}
        footer={
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(
                () =>
                  callOperation(client, fulfillmentCancel, {
                    id,
                    restock,
                    force: status === 'shipped',
                  }),
                () => {
                  setDialog(null);
                },
              );
            }}
          >
            {t(m.fulfillment.cancel)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {status !== 'waiting_for_approval' && status !== 'pending' ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={restock} onCheckedChange={setRestock} />
              <span>{t(m.fulfillment.restock)}</span>
            </label>
          ) : null}
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>

      <Dialog
        open={dialog === 'pickup'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.fulfillment.markDelivered)}
        footer={
          <Button
            variant="primary"
            disabled={busy || code.trim().length !== 6}
            onClick={() => {
              void run(
                () =>
                  callOperation(client, fulfillmentMarkDelivered, { id, pickup_code: code.trim() }),
                () => {
                  setDialog(null);
                },
              );
            }}
          >
            {t(m.fulfillment.markDelivered)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.fulfillment.pickupCodeLabel)}>
            <Input
              className="num w-32"
              inputMode="numeric"
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
              }}
            />
          </Field>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}

/** The fulfillments of the order, newest last, with their actions for `orders:fulfill`. */
export function OrderFulfillments({
  client,
  order,
  canFulfill,
  canBuyLabels = false,
}: {
  client: Client;
  order: Order;
  canFulfill: boolean;
  /** `shipping:labels`: buy and void labels (F17.10). */
  canBuyLabels?: boolean;
}) {
  if (order.fulfillments.length === 0) return null;
  return (
    <>
      {order.fulfillments.map((fulfillment) => (
        <FulfillmentCard
          key={fulfillment.id}
          client={client}
          order={order}
          fulfillment={fulfillment}
          canFulfill={canFulfill}
          canBuyLabels={canBuyLabels}
        />
      ))}
    </>
  );
}
