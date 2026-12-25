import type { Order } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { PageHeader, StatusBadge, cn } from '../../../shared/ui';
import { orderQuery } from '../api/queries';
import { BundleHint } from '../components/bundle-hint';
import { OrderActions } from '../components/order-actions';
import { OrderFulfillments } from '../components/order-fulfillments';
import { OrderInvoices } from '../components/order-invoices';
import { OrderPaymentCard } from '../components/order-payment-card';
import { OrderTimeline } from '../components/order-timeline';
import { OrderHoldBanner, OrderRiskCard } from '../components/order-hold';
import { OrderUnpaidBanner } from '../components/order-unpaid-banner';
import { orderStatusTones } from '../lib/orders-list';
import { orderMessages as m } from '../messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/orders/$orderId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Address = Order['shipping_address'];

function AddressBlock({ address }: { address: Address }) {
  const t = useT();
  if (!address) return <p className="text-muted-fg">{t(m.detail.noAddress)}</p>;
  const name = [address.first_name, address.last_name].filter(Boolean).join(' ');
  return (
    <address className="not-italic">
      {name ? <p>{name}</p> : null}
      {address.company_name ? <p>{address.company_name}</p> : null}
      <p>{address.street_address_1}</p>
      {address.street_address_2 ? <p>{address.street_address_2}</p> : null}
      <p>{[address.postal_code, address.city].filter(Boolean).join(' ')}</p>
      <p>{address.country}</p>
      {address.phone ? <p className="num">{address.phone}</p> : null}
    </address>
  );
}

/** The order detail: cards, payment actions (F18.3), confirm and cancel (F18.5), unpaid banners (F18.14), holds and risk (F18.15), the timeline and notes. */
export function OrderPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { orderId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: order } = useSuspenseQuery(orderQuery(api, environmentId, orderId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canNote =
    order.available_actions.includes('add_note') && can(dashboard.permissions, 'orders:write');
  const money = (amount: string) => format.money(amount, order.currency);
  const status = orderStatusTones.status[order.status];
  const charge = orderStatusTones.charge[order.payment.charge_status];
  const shipment = orderStatusTones.shipment[order.shipment_status];

  return (
    <>
      <PageHeader
        title={t(m.detail.heading, { number: order.number ?? '' })}
        actions={<OrderActions client={client} order={order} />}
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {order.placed_at ? (
              <span className="text-muted-fg text-sm">
                {t(m.detail.placed, { date: format.dateTime(order.placed_at) })}
              </span>
            ) : null}
            {status ? <StatusBadge tone={status.tone}>{t(status.label)}</StatusBadge> : null}
            {charge ? <StatusBadge tone={charge.tone}>{t(charge.label)}</StatusBadge> : null}
            {shipment ? <StatusBadge tone={shipment.tone}>{t(shipment.label)}</StatusBadge> : null}
            {order.is_on_hold ? <StatusBadge tone="bad">{t(m.detail.onHold)}</StatusBadge> : null}
            {order.is_test ? <StatusBadge tone="neutral">{t(m.detail.test)}</StatusBadge> : null}
          </div>
          <OrderHoldBanner client={client} order={order} />
          <OrderUnpaidBanner client={client} order={order} />
          <section className="border-border rounded-lg border">
            <h2 className="border-border border-b p-3 text-sm font-semibold">
              {t(m.detail.items)}
            </h2>
            <ul>
              {order.lines.map((line) => (
                <li
                  key={line.id}
                  className={cn(
                    'border-border flex items-start justify-between gap-4 border-b p-3 text-sm last:border-b-0',
                    line.bundle_parent_line_id !== null && 'pl-8',
                  )}
                >
                  <div className="min-w-0">
                    <p className="font-medium">{line.product_name}</p>
                    {line.variant_name ? (
                      <p className="text-muted-fg">{line.variant_name}</p>
                    ) : null}
                    <BundleHint order={order} line={line} />
                    {line.sku ? (
                      <p className="text-muted-fg num text-xs">
                        {t(m.detail.sku, { sku: line.sku })}
                      </p>
                    ) : null}
                  </div>
                  <div className="num shrink-0 text-right">
                    <p className="text-muted-fg flex justify-end gap-1">
                      <span>{t(m.detail.quantity, { quantity: line.quantity })}</span>
                      <span>
                        {money(
                          order.display_gross_prices ? line.unit_price.gross : line.unit_price.net,
                        )}
                      </span>
                    </p>
                    <p>
                      {money(
                        order.display_gross_prices ? line.total_price.gross : line.total_price.net,
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <OrderFulfillments
            client={client}
            order={order}
            canFulfill={can(dashboard.permissions, 'orders:fulfill')}
            canBuyLabels={can(dashboard.permissions, 'shipping:labels')}
          />
          <OrderTimeline client={client} orderId={order.id} canNote={canNote} />
        </div>
        <aside className="flex flex-col gap-4">
          <OrderPaymentCard
            client={client}
            order={order}
            canRefund={can(dashboard.permissions, 'orders:refund')}
          />
          <OrderInvoices
            client={client}
            order={order}
            canWrite={can(dashboard.permissions, 'orders:write')}
          />
          <OrderRiskCard order={order} />
          <section className="border-border rounded-lg border p-3 text-sm">
            <h2 className="mb-2 font-semibold">{t(m.detail.customer)}</h2>
            {order.customer ? (
              <>
                <p>
                  {[order.customer.first_name, order.customer.last_name].filter(Boolean).join(' ')}
                </p>
                <p>{order.customer.email}</p>
                {order.customer.is_guest ? (
                  <StatusBadge tone="neutral">{t(m.detail.guest)}</StatusBadge>
                ) : null}
              </>
            ) : (
              <p className="text-muted-fg">{t(m.detail.noCustomer)}</p>
            )}
            {order.customer_note ? (
              <>
                <h3 className="mt-3 mb-1 font-semibold">{t(m.detail.customerNote)}</h3>
                <p className="whitespace-pre-wrap">{order.customer_note}</p>
              </>
            ) : null}
            {order.gift_message ? (
              <>
                <h3 className="mt-3 mb-1 font-semibold">{t(m.detail.giftMessage)}</h3>
                <p className="whitespace-pre-wrap">{order.gift_message}</p>
              </>
            ) : null}
            {order.purchase_order_number ? (
              <>
                <h3 className="mt-3 mb-1 font-semibold">{t(m.detail.poNumber)}</h3>
                <p className="whitespace-pre-wrap">{order.purchase_order_number}</p>
              </>
            ) : null}
          </section>
          <section className="border-border rounded-lg border p-3 text-sm">
            <h2 className="mb-2 font-semibold">{t(m.detail.shippingAddress)}</h2>
            <AddressBlock address={order.shipping_address} />
            <h2 className="mt-3 mb-2 font-semibold">{t(m.detail.billingAddress)}</h2>
            <AddressBlock address={order.billing_address} />
          </section>
          <section className="border-border rounded-lg border p-3 text-sm">
            <h2 className="mb-2 font-semibold">{t(m.detail.tags)}</h2>
            {order.tags.length === 0 ? (
              <p className="text-muted-fg">{t(m.detail.noTags)}</p>
            ) : (
              <ul className="flex flex-wrap gap-1">
                {order.tags.map((tag) => (
                  <li key={tag}>
                    <StatusBadge tone="neutral">{tag}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
