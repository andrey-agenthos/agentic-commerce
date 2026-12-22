import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { PageHeader, StatusBadge } from '../../../shared/ui';
import { returnQuery } from '../api/queries';
import { ReturnActions } from '../components/return-actions';
import { returnMessages as m } from '../lib/return-messages';
import { RETURN_STATUS } from '../lib/returns-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/returns/$returnId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-fg">{label}</dt>
      <dd className="num text-right">{children}</dd>
    </div>
  );
}

/** The return detail (§12.5): lines with their quantities, the summary and the status actions. */
export function ReturnPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: item } = useSuspenseQuery(returnQuery(api, environmentId, params.returnId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const money = (amount: string) => format.money(amount, item.currency);
  const status = RETURN_STATUS[item.status];
  const orderParams = {
    orgSlug: params.orgSlug,
    storeSlug: params.storeSlug,
    envSlug: params.envSlug,
  };

  return (
    <>
      <PageHeader
        title={t(m.detail.heading, { number: item.number })}
        actions={
          <ReturnActions
            client={client}
            item={item}
            permissions={{
              approve: can(dashboard.permissions, 'returns:approve'),
              write: can(dashboard.permissions, 'returns:write'),
              receive: can(dashboard.permissions, 'returns:receive'),
              refund: can(dashboard.permissions, 'orders:refund'),
            }}
          />
        }
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge tone={status.tone}>{t(status.label)}</StatusBadge>
            <Link
              to="/$orgSlug/$storeSlug/$envSlug/orders/$orderId"
              params={{ ...orderParams, orderId: item.order_id }}
              className="underline"
            >
              {t(m.detail.order, { number: item.order_number ?? '' })}
            </Link>
            <span className="text-muted-fg">
              {t(m.detail.requested, { date: format.dateTime(item.requested_at) })}
            </span>
            {item.return_deadline_at && item.status === 'approved' ? (
              <span className="text-muted-fg">
                {t(m.detail.deadline, { date: format.date(item.return_deadline_at) })}
              </span>
            ) : null}
          </div>
          <section className="border-border rounded-lg border">
            <h2 className="border-border border-b p-3 text-sm font-semibold">
              {t(m.detail.items)}
            </h2>
            <ul>
              {item.lines.map((line) => (
                <li
                  key={line.id}
                  className="border-border flex items-start justify-between gap-4 border-b p-3 text-sm last:border-b-0"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="font-medium">{line.product_name}</p>
                    {line.sku ? (
                      <p className="text-muted-fg num text-xs">
                        {t(m.detail.sku, { sku: line.sku })}
                      </p>
                    ) : null}
                    <p className="text-muted-fg num">
                      {t(m.detail.quantities, {
                        requested: line.quantity_requested,
                        approved: line.quantity_approved,
                        received: line.quantity_received,
                        restocked: line.quantity_restocked,
                      })}
                    </p>
                    {line.reason ? (
                      <p>
                        {line.reason.name}
                        {line.reason_comment ? ` · ${line.reason_comment}` : ''}
                      </p>
                    ) : null}
                    {line.condition ? (
                      <p className="text-muted-fg">
                        {t(m.detail.condition, { condition: t(m.condition[line.condition]) })}
                      </p>
                    ) : null}
                    {line.resolution === 'exchange' && line.exchange_quantity !== null ? (
                      <p className="text-muted-fg">
                        {t(m.detail.exchangeFor, { quantity: line.exchange_quantity })}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <StatusBadge tone="neutral">{t(m.resolution[line.resolution])}</StatusBadge>
                    <span className="num">{money(line.value_amount)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <aside className="flex flex-col gap-4">
          <section className="border-border rounded-lg border p-3 text-sm">
            <h2 className="mb-2 font-semibold">{t(m.detail.summary)}</h2>
            <dl className="flex flex-col gap-1">
              <Row label={t(m.detail.method)}>{t(m.method[item.return_method])}</Row>
              <Row label={t(m.detail.itemsValue)}>{money(item.items_value_amount)}</Row>
              <Row label={t(m.detail.shippingFee)}>{money(item.return_shipping_fee_amount)}</Row>
              <Row label={t(m.detail.restockingFee)}>{money(item.restocking_fee_amount)}</Row>
              {item.tracking_number ? (
                <Row label={t(m.detail.tracking)}>
                  {[item.carrier, item.tracking_number].filter(Boolean).join(' · ')}
                </Row>
              ) : null}
            </dl>
            {item.fees_waived ? (
              <p className="mt-2">
                <StatusBadge tone="info">{t(m.detail.feesWaived)}</StatusBadge>
              </p>
            ) : null}
            {item.refund_ids.length > 0 ? (
              <p className="mt-2">{t(m.detail.refunds, { count: item.refund_ids.length })}</p>
            ) : null}
            {item.exchange_order_id ? (
              <p className="mt-2">
                <Link
                  to="/$orgSlug/$storeSlug/$envSlug/orders/$orderId"
                  params={{ ...orderParams, orderId: item.exchange_order_id }}
                  className="underline"
                >
                  {t(m.detail.exchangeOrder)}
                </Link>
              </p>
            ) : null}
          </section>
          {(
            [
              [m.detail.customerComment, item.customer_comment],
              [m.detail.staffNote, item.staff_note],
              [m.detail.rejection, item.rejection_reason],
              [m.detail.cancellation, item.cancellation_reason],
            ] as const
          ).map(([label, text]) =>
            text ? (
              <section key={label.key} className="border-border rounded-lg border p-3 text-sm">
                <h2 className="mb-1 font-semibold">{t(label)}</h2>
                <p className="whitespace-pre-wrap">{text}</p>
              </section>
            ) : null,
          )}
        </aside>
      </div>
    </>
  );
}
