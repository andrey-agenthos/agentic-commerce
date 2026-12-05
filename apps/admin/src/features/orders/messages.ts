import { defineMessage } from '../../shared/i18n';

export const orderMessages = {
  title: defineMessage({ key: 'orders.title', source: 'Orders' }),
  resource: defineMessage({ key: 'orders.resource', source: 'Orders' }),
  count: defineMessage({ key: 'orders.count', source: '{count} orders' }),
  emptyTitle: defineMessage({ key: 'orders.empty.title', source: 'No orders yet' }),
  emptyBody: defineMessage({
    key: 'orders.empty.body',
    source: 'Orders from your storefront will show up here.',
  }),
  createDraft: defineMessage({ key: 'orders.create_draft', source: 'Create draft order' }),
  columns: {
    number: defineMessage({ key: 'orders.column.number', source: 'Order' }),
    createdAt: defineMessage({ key: 'orders.column.created_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.column.customer', source: 'Customer' }),
    channel: defineMessage({ key: 'orders.column.channel', source: 'Channel' }),
    total: defineMessage({ key: 'orders.column.total', source: 'Total' }),
    chargeStatus: defineMessage({ key: 'orders.column.charge_status', source: 'Payment' }),
    fulfillmentStatus: defineMessage({
      key: 'orders.column.fulfillment_status',
      source: 'Fulfillment',
    }),
    tags: defineMessage({ key: 'orders.column.tags', source: 'Tags' }),
  },
  charge: {
    unpaid: defineMessage({ key: 'orders.charge.unpaid', source: 'Unpaid' }),
    paid: defineMessage({ key: 'orders.charge.paid', source: 'Paid' }),
    refunded: defineMessage({ key: 'orders.charge.refunded', source: 'Refunded' }),
  },
  fulfillment: {
    unfulfilled: defineMessage({ key: 'orders.fulfillment.unfulfilled', source: 'Unfulfilled' }),
    partial: defineMessage({
      key: 'orders.fulfillment.partial',
      source: 'Partially fulfilled',
    }),
    fulfilled: defineMessage({ key: 'orders.fulfillment.fulfilled', source: 'Fulfilled' }),
  },
  filters: {
    chargeStatus: defineMessage({ key: 'orders.filter.charge_status', source: 'Payment' }),
    fulfillmentStatus: defineMessage({
      key: 'orders.filter.fulfillment_status',
      source: 'Fulfillment',
    }),
    createdAt: defineMessage({ key: 'orders.filter.created_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.filter.customer', source: 'Customer' }),
    tags: defineMessage({ key: 'orders.filter.tags', source: 'Tag' }),
  },
} as const;
