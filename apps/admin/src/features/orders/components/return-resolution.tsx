import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { returnPreviewResolution, type Return } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { returnMessages as m } from '../lib/return-messages';

const OPEN: ReadonlySet<Return['status']> = new Set([
  'requested',
  'approved',
  'in_transit',
  'received',
]);

export const isOpenReturn = (item: Pick<Return, 'status'>) => OPEN.has(item.status);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-fg">{label}</dt>
      <dd className="num text-right">{children}</dd>
    </div>
  );
}

/**
 * §12.5 the resolution preview: what completing the return pays back, credits and sends, after the
 * fees, and what would stop it.
 */
export function ReturnResolution({
  client,
  item,
}: {
  client: ApiClientOptions & { environmentId: string };
  item: Return;
}) {
  const t = useT();
  const format = useFormat();
  const preview = useQuery({
    ...operationQueryOptions(client, returnPreviewResolution, { id: item.id }),
    enabled: isOpenReturn(item),
  });
  const plan = preview.data;
  if (!plan) return null;
  const money = (amount: string) => format.money(amount, plan.currency);
  const positive = (amount: string) => Number(amount) > 0;
  const nothing = plan.refunds.length === 0 && plan.store_credit === null && plan.exchange === null;
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="return-resolution">
      <p className="text-muted-fg text-xs">{t(m.preview.basis[plan.basis])}</p>
      {nothing ? <p>{t(m.preview.nothing)}</p> : null}
      <dl className="flex flex-col gap-1">
        {plan.refunds.map((refund) => (
          <Row
            key={refund.method}
            label={t(refund.method === 'manual' ? m.preview.manualRefund : m.preview.refund)}
          >
            {money(refund.amount)}
          </Row>
        ))}
        {plan.store_credit ? (
          <Row label={t(m.preview.storeCredit)}>
            {positive(plan.store_credit.bonus)
              ? t(m.preview.withBonus, {
                  amount: money(plan.store_credit.amount),
                  bonus: money(plan.store_credit.bonus),
                })
              : money(plan.store_credit.amount)}
          </Row>
        ) : null}
        {plan.exchange ? (
          <>
            {plan.exchange.lines.map((line) => (
              <Row
                key={line.return_line_id}
                label={t(m.preview.exchangeLine, {
                  quantity: line.quantity,
                  name: line.variant_name ?? line.product_name,
                })}
              >
                {money(line.total)}
              </Row>
            ))}
            <Row label={t(m.preview.exchangeCredit)}>{money(plan.exchange.credit)}</Row>
            {positive(plan.exchange.difference) ? (
              <Row label={t(m.preview.customerPays)}>{money(plan.exchange.difference)}</Row>
            ) : null}
            {Number(plan.exchange.difference) < 0 ? (
              <Row label={t(m.preview.customerGets)}>
                {money(plan.exchange.difference.replace('-', ''))}
              </Row>
            ) : null}
          </>
        ) : null}
      </dl>
      {plan.refunds.some((refund) => refund.method === 'manual') ? (
        <p className="text-muted-fg text-xs">{t(m.preview.manualHelp)}</p>
      ) : null}
      {plan.problems.map((problem) => (
        <p key={problem} className="text-warn-fg">
          {t(m.preview.problems[problem])}
        </p>
      ))}
    </div>
  );
}
