import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  REFUND_METHOD_VALUES,
  REFUND_REASON_CODE_VALUES,
  REFUND_SPLIT_MODE_VALUES,
  orderRefundCalculate,
  orderRefundCancel,
  orderRefundCreate,
  orderRefundExecute,
  orderRefundRetry,
  type Order,
  type Refund,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Textarea,
  type StatusTone,
} from '../../../shared/ui';
import { workLines } from '../lib/bundles';
import { orderMessages as m } from '../messages';

type Client = ApiClientOptions & { environmentId: string };
type Method = (typeof REFUND_METHOD_VALUES)[number];
type Split = (typeof REFUND_SPLIT_MODE_VALUES)[number];
type ReasonCode = Exclude<(typeof REFUND_REASON_CODE_VALUES)[number], 'cancellation'>;

const REASONS = REFUND_REASON_CODE_VALUES.filter(
  (code): code is ReasonCode => code !== 'cancellation',
);

const TONES: Record<Refund['status'], StatusTone> = {
  granted: 'warn',
  pending: 'info',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
};

const apiMessage = (error: unknown) =>
  error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

const positive = (value: string) => {
  const trimmed = value.trim();
  return trimmed !== '' && Number.isFinite(Number(trimmed)) && Number(trimmed) !== 0
    ? trimmed
    : undefined;
};

/**
 * The refund dialog of §12.4 (slice F18.9): fulfilled units per line, shipping, an additional
 * amount, the method and split, the reason; a live `order_refund.calculate` preview, then refund
 * now or save as a granted refund.
 */
export function RefundAction({ client, order }: { client: Client; order: Order }) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const money = (amount: string) => format.money(amount, order.currency);
  const [open, setOpen] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [shipping, setShipping] = useState(false);
  const [adjustment, setAdjustment] = useState('');
  const [method, setMethod] = useState<Method>('original_payment');
  const [split, setSplit] = useState<Split>('latest_first');
  const [reasonCode, setReasonCode] = useState<ReasonCode>('return');
  const [reason, setReason] = useState('');
  const [visible, setVisible] = useState(false);
  const [notify, setNotify] = useState(true);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const refundable = workLines(order)
    .map((line) => ({ line, max: line.quantity_fulfilled - line.quantity_refunded }))
    .filter((entry) => entry.max > 0);
  const quantityOf = (id: string) => {
    const value = Number(quantities[id] ?? '');
    return Number.isInteger(value) && value > 0 ? value : 0;
  };
  const request = {
    order_id: order.id,
    lines: refundable.flatMap(({ line }) => {
      const quantity = quantityOf(line.id);
      const amount = positive(amounts[line.id] ?? '');
      return quantity > 0 || amount
        ? [{ order_line_id: line.id, quantity, ...(amount ? { amount } : {}) }]
        : [];
    }),
    include_shipping: shipping,
    ...(positive(adjustment) ? { adjustment_amount: adjustment.trim() } : {}),
    method,
    split_mode: split === 'manual' ? ('latest_first' as const) : split,
    ...(method === 'gift_card' ? { gift_card_target: 'new' as const } : {}),
  };
  const isEmpty = (input: typeof request) =>
    input.lines.length === 0 && !input.include_shipping && !input.adjustment_amount;
  const empty = isEmpty(request);
  const debounced = useDebounced(request, 300);
  const preview = useQuery({
    ...operationQueryOptions(client, orderRefundCalculate, debounced),
    enabled: open && !isEmpty(debounced),
    retry: false,
  });
  const calculation = empty ? undefined : preview.data;
  const error = empty ? undefined : apiMessage(preview.error);

  const submit = (execute: boolean) => {
    setBusy(true);
    setProblem(null);
    void (async () => {
      try {
        await callOperation(client, orderRefundCreate, {
          ...request,
          reason_code: reasonCode,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          reason_customer_visible: visible,
          notify_customer: notify,
          ...(method === 'manual' && reference.trim()
            ? { manual_reference: reference.trim() }
            : {}),
          execute,
        });
        setOpen(false);
        await queryClient.invalidateQueries();
      } catch (failure) {
        setProblem(apiMessage(failure) ?? t(m.refund.failed));
      } finally {
        setBusy(false);
      }
    })();
  };

  const row = (label: string, value: string, strong?: boolean) => (
    <>
      <dt className={strong ? 'font-medium' : 'text-muted-fg'}>{label}</dt>
      <dd className={`num text-right ${strong ? 'font-medium' : ''}`}>{money(value)}</dd>
    </>
  );

  return (
    <>
      <Button
        onClick={() => {
          setQuantities({});
          setAmounts({});
          setShipping(false);
          setAdjustment('');
          setMethod('original_payment');
          setSplit('latest_first');
          setReasonCode(refundable.length > 0 ? 'return' : 'goodwill');
          setReason('');
          setVisible(false);
          setNotify(true);
          setReference('');
          setProblem(null);
          setOpen(true);
        }}
      >
        {t(m.refund.refund)}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        variant="large"
        title={t(m.refund.title)}
        description={t(m.refund.body)}
        footerStart={
          <Button
            disabled={busy || empty || !calculation}
            onClick={() => {
              submit(false);
            }}
          >
            {t(m.refund.grant)}
          </Button>
        }
        footer={
          <Button
            variant="primary"
            disabled={busy || empty || !calculation}
            onClick={() => {
              submit(true);
            }}
          >
            {t(m.refund.submit, { amount: money(calculation?.amount ?? '0') })}
          </Button>
        }
      >
        <div className="grid gap-4 md:grid-cols-[1fr_15rem]">
          <div className="flex flex-col gap-3">
            {refundable.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.refund.noLines)}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {refundable.map(({ line, max }) => (
                  <li key={line.id} className="flex items-end justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium">{line.product_name}</p>
                      {line.variant_name ? (
                        <p className="text-muted-fg">{line.variant_name}</p>
                      ) : null}
                    </div>
                    <div className="flex gap-2">
                      <Field label={t(m.refund.quantityOf, { max })}>
                        <Input
                          className="w-24"
                          inputMode="numeric"
                          aria-invalid={quantityOf(line.id) > max ? true : undefined}
                          value={quantities[line.id] ?? ''}
                          onChange={(event) => {
                            setQuantities({ ...quantities, [line.id]: event.target.value });
                          }}
                        />
                      </Field>
                      <Field label={t(m.refund.lineAmount)}>
                        <Input
                          className="w-28"
                          inputMode="decimal"
                          placeholder={
                            calculation?.lines.find((entry) => entry.order_line_id === line.id)
                              ?.amount
                          }
                          value={amounts[line.id] ?? ''}
                          onChange={(event) => {
                            setAmounts({ ...amounts, [line.id]: event.target.value });
                          }}
                        />
                      </Field>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={shipping} onCheckedChange={setShipping} />
              <span>{t(m.refund.shipping)}</span>
            </label>
            <Field label={t(m.refund.adjustment)}>
              <Input
                className="w-32"
                inputMode="decimal"
                value={adjustment}
                onChange={(event) => {
                  setAdjustment(event.target.value);
                }}
              />
            </Field>
            <Field label={t(m.refund.method)}>
              <RadioGroup
                value={method}
                onValueChange={(value) => {
                  setMethod(value as Method);
                }}
              >
                {REFUND_METHOD_VALUES.map((value) => (
                  <label key={value} className="flex items-center gap-2">
                    <RadioGroupItem value={value} />
                    <span>{t(m.refund.methods[value])}</span>
                  </label>
                ))}
              </RadioGroup>
            </Field>
            {method === 'original_payment' ? (
              <Field label={t(m.refund.split)}>
                <Select
                  value={split}
                  onValueChange={(value) => {
                    setSplit(value as Split);
                  }}
                  options={REFUND_SPLIT_MODE_VALUES.filter((mode) => mode !== 'manual').map(
                    (mode) => ({ value: mode, label: t(m.refund.splits[mode]) }),
                  )}
                />
              </Field>
            ) : null}
            {method === 'manual' ? (
              <Field label={t(m.refund.manualReference)}>
                <Input
                  value={reference}
                  onChange={(event) => {
                    setReference(event.target.value);
                  }}
                />
              </Field>
            ) : null}
            {method === 'gift_card' ? (
              <p className="text-muted-fg text-sm">{t(m.refund.giftCardNew)}</p>
            ) : null}
            <Field label={t(m.refund.reasonCode)}>
              <Select
                value={reasonCode}
                onValueChange={(value) => {
                  setReasonCode(value as ReasonCode);
                }}
                options={REASONS.map((code) => ({ value: code, label: t(m.refund.reasons[code]) }))}
              />
            </Field>
            <Field label={t(m.refund.reason)}>
              <Textarea
                rows={2}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                }}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={visible} onCheckedChange={setVisible} />
              <span>{t(m.refund.reasonVisible)}</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={notify} onCheckedChange={setNotify} />
              <span>{t(m.refund.notify)}</span>
            </label>
          </div>
          <aside className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm">
            <h3 className="font-semibold">{t(m.refund.summary)}</h3>
            {calculation ? (
              <>
                <dl className="grid grid-cols-2 gap-y-1">
                  {row(
                    t(m.refund.linesTotal),
                    calculation.lines
                      .reduce((sum, line) => sum + Number(line.amount), 0)
                      .toFixed(2),
                  )}
                  {Number(calculation.shipping) === 0
                    ? null
                    : row(t(m.refund.shippingTotal), calculation.shipping)}
                  {Number(calculation.adjustment) === 0
                    ? null
                    : row(t(m.refund.adjustmentTotal), calculation.adjustment)}
                  {row(t(m.refund.total), calculation.amount, true)}
                  {row(t(m.refund.tax), calculation.tax)}
                  {Number(calculation.store_credit_bonus) === 0
                    ? null
                    : row(t(m.refund.bonus), calculation.store_credit_bonus)}
                  {row(
                    t(m.refund.remaining),
                    (
                      Number(calculation.caps.remaining_refundable) - Number(calculation.amount)
                    ).toFixed(2),
                  )}
                </dl>
                <ul className="text-muted-fg flex flex-col gap-1 text-xs">
                  {calculation.allocations.map((allocation, index) => {
                    const name = allocation.instrument.name ?? t(m.refund.methods[method]);
                    return (
                      <li key={allocation.instrument.transaction_id ?? index} className="num">
                        {allocation.available === null
                          ? t(m.refund.allocationPlain, { name, amount: money(allocation.amount) })
                          : t(m.refund.allocation, {
                              name,
                              amount: money(allocation.amount),
                              available: money(allocation.available),
                            })}
                      </li>
                    );
                  })}
                </ul>
                {calculation.warnings.includes('ITEMS_NOT_RETURNED') ? (
                  <StatusBadge tone="warn">{t(m.refund.notReturned)}</StatusBadge>
                ) : null}
              </>
            ) : null}
            {error ? (
              <p role="alert" className="text-bad-fg">
                {error}
              </p>
            ) : null}
          </aside>
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg mt-2 text-sm">
            {problem}
          </p>
        ) : null}
      </Dialog>
    </>
  );
}

/** The refunds of the order with their next step (§12.4 after submit, slice F18.9). */
export function OrderRefunds({
  client,
  order,
  canRefund,
}: {
  client: Client;
  order: Order;
  canRefund: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (order.refunds.length === 0) return null;

  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    void (async () => {
      try {
        await action();
        await queryClient.invalidateQueries();
      } catch (failure) {
        setProblem(apiMessage(failure) ?? t(m.refund.failed));
      } finally {
        setBusy(false);
      }
    })();
  };
  const step = (label: string, action: () => Promise<unknown>) => (
    <Button
      disabled={busy}
      onClick={() => {
        run(action);
      }}
    >
      {label}
    </Button>
  );

  return (
    <section className="border-border mt-3 border-t pt-3 text-sm" aria-labelledby="order-refunds">
      <h3 id="order-refunds" className="mb-2 font-semibold">
        {t(m.refund.heading)}
      </h3>
      <ul className="flex flex-col gap-3">
        {order.refunds.map((refund) => (
          <li key={refund.id} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="num font-medium">
                {format.money(refund.amount, refund.currency)}
              </span>
              <StatusBadge tone={TONES[refund.status]}>
                {t(m.refund.statuses[refund.status])}
              </StatusBadge>
            </div>
            <p className="text-muted-fg text-xs">
              {t(m.refund.methodReason, {
                method: t(m.refund.methods[refund.method]),
                reason: t(m.refund.reasons[refund.reason_code]),
              })}
            </p>
            {canRefund && (refund.status === 'granted' || refund.status === 'failed') ? (
              <div className="flex flex-wrap gap-2">
                {refund.status === 'granted'
                  ? step(t(m.refund.execute), () =>
                      callOperation(client, orderRefundExecute, { id: refund.id }),
                    )
                  : null}
                {refund.status === 'failed'
                  ? step(t(m.refund.retry), () =>
                      callOperation(client, orderRefundRetry, { id: refund.id }),
                    )
                  : null}
                {refund.status === 'failed' && refund.method === 'original_payment'
                  ? step(t(m.refund.reroute), () =>
                      callOperation(client, orderRefundRetry, {
                        id: refund.id,
                        reroute_failed_to: 'manual',
                      }),
                    )
                  : null}
                {step(t(m.refund.cancel), () =>
                  callOperation(client, orderRefundCancel, { id: refund.id }),
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {problem ? (
        <p role="alert" className="text-bad-fg mt-2">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
