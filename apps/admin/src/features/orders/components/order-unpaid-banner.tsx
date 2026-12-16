import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { orderReactivate, type Order } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { orderMessages as m } from '../messages';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
};

const OPEN_CHARGE = new Set(['none', 'partial']);

/**
 * The unpaid-order banners of the order detail (§12.2, slice F18.14): the payment due date with the
 * reminders sent, the overdue note of a partly paid order, and an expired order with Reactivate
 * when a late payment arrived (BR-F18-74).
 */
export function OrderUnpaidBanner({ client, order }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const p = order.payment;

  const reactivate = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, orderReactivate, { id: order.id });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.unpaid.reactivateFailed));
    } finally {
      setBusy(false);
    }
  };

  if (order.status === 'expired') {
    return (
      <div
        role="status"
        className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm"
      >
        <p>
          {t(m.unpaid.expired, {
            date: order.expired_at ? format.dateTime(order.expired_at) : '',
          })}
        </p>
        {order.available_actions.includes('reactivate') && p.charge_status === 'overcharged' ? (
          <>
            <p>{t(m.unpaid.paidAfterExpiry)}</p>
            <div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void reactivate();
                }}
              >
                {t(m.unpaid.reactivate)}
              </Button>
            </div>
          </>
        ) : null}
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </div>
    );
  }

  if (p.payment_due_at === null || !OPEN_CHARGE.has(p.charge_status)) return null;
  if (order.status === 'cancelled' || order.status === 'draft') return null;
  return (
    <div role="status" className="border-border rounded-lg border p-3 text-sm">
      {p.payment_overdue_at
        ? t(m.unpaid.overdue, { date: format.dateTime(p.payment_due_at) })
        : t(m.unpaid.due, {
            when: format.relative(p.payment_due_at),
            count: p.payment_reminders_sent,
          })}
    </div>
  );
}
