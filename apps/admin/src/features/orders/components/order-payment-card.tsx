import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { orderCapture, orderMarkAsPaid, orderVoid, type Order } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Input, StatusBadge, Textarea } from '../../../shared/ui';
import { orderStatusTones } from '../lib/orders-list';
import { orderMessages as m } from '../messages';
import { OrderRefunds, RefundAction } from './order-refunds';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
  canRefund: boolean;
};

const isZero = (value: string) => Number(value) === 0;

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <>
      <dt className={strong ? 'font-medium' : 'text-muted-fg'}>{label}</dt>
      <dd className={`num text-right ${strong ? 'font-medium' : ''}`}>{value}</dd>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * The payment summary of the order detail (§12.2 card 5, slice F18.3): totals, tenders, what was
 * charged, authorized and refunded, the balance, and capture / void / mark as paid from
 * `available_actions`.
 */
export function OrderPaymentCard({ client, order, canRefund }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const money = (amount: string) => format.money(amount, order.currency);
  const p = order.payment;
  const actions = new Set(order.available_actions);
  const [dialog, setDialog] = useState<'capture' | 'void' | 'mark_as_paid' | null>(null);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const charge = orderStatusTones.charge[p.charge_status];
  const due = Number(p.amount_due);

  const open = (next: 'capture' | 'void' | 'mark_as_paid') => {
    setProblem(null);
    setAmount(
      next === 'capture' && due > 0 && Number(p.total_authorized) > due ? p.amount_due : '',
    );
    setReference('');
    setNote('');
    setDialog(next);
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
      setProblem(first?.message ?? t(m.payment.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-border rounded-lg border p-3" aria-labelledby="order-payment">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="order-payment" className="text-sm font-semibold">
          {t(m.detail.payment)}
        </h2>
        {charge ? <StatusBadge tone={charge.tone}>{t(charge.label)}</StatusBadge> : null}
      </div>
      <dl className="grid grid-cols-2 gap-y-1 text-sm">
        <Row label={t(m.detail.subtotal)} value={money(order.totals.subtotal.gross)} />
        {isZero(order.totals.total_discount) ? null : (
          <Row label={t(m.detail.discount)} value={money(order.totals.total_discount)} />
        )}
        <Row label={t(m.detail.shipping)} value={money(order.totals.shipping.gross)} />
        <Row label={t(m.detail.tax)} value={money(order.totals.tax)} />
        <Row label={t(m.detail.total)} value={money(order.totals.total.gross)} strong />
        {isZero(p.gift_card_tender) ? null : (
          <Row label={t(m.payment.giftCards)} value={money(`-${p.gift_card_tender}`)} />
        )}
        {isZero(p.store_credit_tender) ? null : (
          <Row label={t(m.payment.storeCredit)} value={money(`-${p.store_credit_tender}`)} />
        )}
        <Row label={t(m.detail.charged)} value={money(p.total_charged)} />
        {isZero(p.total_authorized) ? null : (
          <Row label={t(m.payment.authorized)} value={money(p.total_authorized)} />
        )}
        {isZero(p.total_refunded) ? null : (
          <Row label={t(m.detail.refunded)} value={money(p.total_refunded)} />
        )}
        <Row
          label={due < 0 ? t(m.payment.overpaid) : t(m.detail.due)}
          value={money(due < 0 ? p.amount_due.replace('-', '') : p.amount_due)}
          strong
        />
      </dl>
      {p.payment_method_summary ? (
        <p className="text-muted-fg mt-2 text-xs">
          {t(m.payment.method, { method: p.payment_method_summary })}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {actions.has('capture') ? (
          <Button
            variant="primary"
            onClick={() => {
              open('capture');
            }}
          >
            {t(m.payment.capture)}
          </Button>
        ) : null}
        {actions.has('mark_as_paid') ? (
          <Button
            onClick={() => {
              open('mark_as_paid');
            }}
          >
            {t(m.payment.markAsPaid)}
          </Button>
        ) : null}
        {actions.has('refund') && canRefund ? <RefundAction client={client} order={order} /> : null}
        {actions.has('void') ? (
          <Button
            onClick={() => {
              open('void');
            }}
          >
            {t(m.payment.void)}
          </Button>
        ) : null}
      </div>

      <OrderRefunds client={client} order={order} canRefund={canRefund} />

      <Dialog
        open={dialog === 'capture'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.payment.captureTitle)}
        description={t(m.payment.captureBody, { authorized: money(p.total_authorized) })}
        footer={
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(() =>
                callOperation(client, orderCapture, {
                  id: order.id,
                  ...(amount.trim() === '' ? {} : { amount: amount.trim() }),
                }),
              );
            }}
          >
            {t(m.payment.capture)}
          </Button>
        }
      >
        <Field label={t(m.payment.amount)}>
          <Input
            inputMode="decimal"
            value={amount}
            placeholder={p.total_authorized}
            onChange={(event) => {
              setAmount(event.target.value);
            }}
          />
        </Field>
        {problem ? (
          <p role="alert" className="text-bad-fg mt-2 text-sm">
            {problem}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={dialog === 'mark_as_paid'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.payment.markAsPaidTitle)}
        description={t(m.payment.markAsPaidBody, { due: money(p.amount_due) })}
        footer={
          <Button
            variant="primary"
            disabled={busy || reference.trim() === ''}
            onClick={() => {
              void run(() =>
                callOperation(client, orderMarkAsPaid, {
                  id: order.id,
                  reference: reference.trim(),
                  ...(amount.trim() === '' ? {} : { amount: amount.trim() }),
                  ...(note.trim() === '' ? {} : { note: note.trim() }),
                }),
              );
            }}
          >
            {t(m.payment.markAsPaid)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.payment.amount)}>
            <Input
              inputMode="decimal"
              value={amount}
              placeholder={p.amount_due}
              onChange={(event) => {
                setAmount(event.target.value);
              }}
            />
          </Field>
          <Field label={t(m.payment.reference)}>
            <Input
              value={reference}
              onChange={(event) => {
                setReference(event.target.value);
              }}
            />
          </Field>
          <Field label={t(m.payment.note)}>
            <Textarea
              rows={2}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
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

      <ConfirmDialog
        open={dialog === 'void'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.payment.voidTitle)}
        body={problem ?? t(m.payment.voidBody, { authorized: money(p.total_authorized) })}
        confirmLabel={t(m.payment.void)}
        destructive
        onConfirm={() => {
          void run(() => callOperation(client, orderVoid, { id: order.id }));
        }}
      />
    </section>
  );
}
