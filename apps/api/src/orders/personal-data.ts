import { db, inArray, schema, sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type DataSubject,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';
import { anonymizeOrder } from './privacy.handlers.js';

// F14 §8.16, §8.17 the orders of a person (F18): exported whole; erased by §8.19, which keeps the
// amounts and the invoice documents for the books.

const ordersOf = (subject: DataSubject) =>
  belongsTo(subject, sql`o.customer_id`, sql`o.customer_email`);

export const orderData: PersonalDataSection = {
  section: 'orders',
  module: 'F18',
  async export(subject) {
    const mine = ordersOf(subject);
    return [
      {
        name: 'orders',
        records: await records(sql`
          select o.number, o.status, o.placed_at, o.currency, o.total_gross_amount as total,
            o.total_tax_amount as tax, o.total_refunded_amount as refunded, o.charge_status,
            o.payment_method_summary, o.shipping_method_name, o.customer_email, o.customer_phone,
            o.customer_note, o.gift_message, o.purchase_order_number, o.billing_address,
            o.shipping_address, o.client_ip, o.client_user_agent
          from sales_order o where ${mine} and o.status <> 'draft' order by o.placed_at`),
      },
      {
        name: 'order_lines',
        records: await records(sql`
          select o.number as order_number, l.product_name, l.variant_name, l.sku, l.quantity,
            l.quantity_cancelled, l.quantity_returned, l.unit_price_gross_amount as unit_price,
            l.total_price_gross_amount as total, o.currency
          from order_line l join sales_order o on o.id = l.order_id
          where ${mine} and o.status <> 'draft' order by o.placed_at, l.sort`),
      },
      {
        name: 'fulfillments',
        records: await records(sql`
          select f.number, o.number as order_number, f.status, f.carrier, f.tracking_number,
            f.tracking_url, f.picked_up_by_name, f.shipped_at, f.delivered_at, f.created_at
          from order_fulfillment f join sales_order o on o.id = f.order_id
          where ${mine} order by f.created_at`),
      },
      {
        name: 'returns',
        records: await records(sql`
          select r.number, o.number as order_number, r.status, r.items_value_amount, r.currency,
            r.customer_comment, r.tracking_number, r.requested_at, r.completed_at
          from order_return r join sales_order o on o.id = r.order_id
          where ${mine} order by r.requested_at`),
      },
      {
        name: 'refunds',
        records: await records(sql`
          select o.number as order_number, r.status, r.method, r.amount, r.currency, r.requested_at,
            r.completed_at
          from order_refund r join sales_order o on o.id = r.order_id
          where ${mine} order by r.requested_at`),
      },
      {
        name: 'invoices',
        records: await records(sql`
          select i.number, i.kind, i.status, o.number as order_number, i.issued_on,
            i.total_gross_amount as total, i.currency, i.sent_to
          from order_invoice i join sales_order o on o.id = i.order_id
          where ${mine} order by i.created_at`),
      },
    ];
  },

  async erase(subject, run) {
    const found = await records(sql`select o.id from sales_order o where ${ordersOf(subject)}`);
    const ids = found.map((row) => String(row['id']));
    if (ids.length === 0) return { records: 0 };
    const orders = await db
      .select()
      .from(schema.salesOrder)
      .where(inArray(schema.salesOrder.id, ids))
      .for('update');
    for (const order of orders) {
      await anonymizeOrder({ audit: run.audit, now: () => run.now }, run.context, order);
    }
    const theirs = sql`order_id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`;
    await touched(sql`
      update order_return set customer_comment = null where ${theirs} and customer_comment is not null`);
    await touched(sql`
      update order_fulfillment set picked_up_by_name = null
      where ${theirs} and picked_up_by_name is not null`);
    // Who picked the parcel up (§5.10 `picked_up`).
    await touched(sql`
      update order_event set data = data - 'by' where ${theirs} and type = 'picked_up'`);
    // The issued documents are the accounting record; only the address they went to is removed.
    await touched(
      sql`update order_invoice set sent_to = null where ${theirs} and sent_to is not null`,
    );
    const [invoices] = await records(sql`
      select count(*)::int as n from order_invoice where ${theirs} and number is not null`);
    const kept = Number(invoices?.['n'] ?? 0);
    return {
      records: orders.length,
      ...(kept === 0 ? {} : { retained: { records: kept, reason: 'accounting' as const } }),
    };
  },

  async openOrders(subject) {
    const [row] = await records(sql`
      select count(*)::int as n from sales_order o
      where ${ordersOf(subject)}
        and o.status in ('unconfirmed', 'unfulfilled', 'partially_fulfilled')`);
    return Number(row?.['n'] ?? 0);
  },
};
