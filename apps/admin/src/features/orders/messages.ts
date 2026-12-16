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
    placedAt: defineMessage({ key: 'orders.column.placed_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.column.customer', source: 'Customer' }),
    channel: defineMessage({ key: 'orders.column.channel', source: 'Channel' }),
    total: defineMessage({ key: 'orders.column.total', source: 'Total' }),
    status: defineMessage({ key: 'orders.column.status', source: 'Status' }),
    chargeStatus: defineMessage({ key: 'orders.column.charge_status', source: 'Payment' }),
    shipmentStatus: defineMessage({ key: 'orders.column.shipment_status', source: 'Shipment' }),
    items: defineMessage({ key: 'orders.column.items', source: 'Items' }),
    tags: defineMessage({ key: 'orders.column.tags', source: 'Tags' }),
  },
  status: {
    draft: defineMessage({ key: 'orders.status.draft', source: 'Draft' }),
    unconfirmed: defineMessage({ key: 'orders.status.unconfirmed', source: 'Unconfirmed' }),
    unfulfilled: defineMessage({ key: 'orders.status.unfulfilled', source: 'Unfulfilled' }),
    partially_fulfilled: defineMessage({
      key: 'orders.status.partially_fulfilled',
      source: 'Partially fulfilled',
    }),
    fulfilled: defineMessage({ key: 'orders.status.fulfilled', source: 'Fulfilled' }),
    partially_returned: defineMessage({
      key: 'orders.status.partially_returned',
      source: 'Partially returned',
    }),
    returned: defineMessage({ key: 'orders.status.returned', source: 'Returned' }),
    cancelled: defineMessage({ key: 'orders.status.cancelled', source: 'Cancelled' }),
    expired: defineMessage({ key: 'orders.status.expired', source: 'Expired' }),
  },
  charge: {
    none: defineMessage({ key: 'orders.charge.none', source: 'Unpaid' }),
    partial: defineMessage({ key: 'orders.charge.partial', source: 'Partially paid' }),
    full: defineMessage({ key: 'orders.charge.full', source: 'Paid' }),
    overcharged: defineMessage({ key: 'orders.charge.overcharged', source: 'Overpaid' }),
  },
  shipment: {
    not_applicable: defineMessage({
      key: 'orders.shipment.not_applicable',
      source: 'No shipping',
    }),
    none: defineMessage({ key: 'orders.shipment.none', source: 'Not shipped' }),
    partially_shipped: defineMessage({
      key: 'orders.shipment.partially_shipped',
      source: 'Partially shipped',
    }),
    shipped: defineMessage({ key: 'orders.shipment.shipped', source: 'Shipped' }),
    partially_delivered: defineMessage({
      key: 'orders.shipment.partially_delivered',
      source: 'Partially delivered',
    }),
    delivered: defineMessage({ key: 'orders.shipment.delivered', source: 'Delivered' }),
  },
  filters: {
    status: defineMessage({ key: 'orders.filter.status', source: 'Status' }),
    chargeStatus: defineMessage({ key: 'orders.filter.charge_status', source: 'Payment' }),
    shipmentStatus: defineMessage({ key: 'orders.filter.shipment_status', source: 'Shipment' }),
    placedAt: defineMessage({ key: 'orders.filter.placed_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.filter.customer', source: 'Customer' }),
  },
  detail: {
    heading: defineMessage({ key: 'orders.detail.heading', source: 'Order #{number}' }),
    placed: defineMessage({ key: 'orders.detail.placed', source: 'Placed {date}' }),
    onHold: defineMessage({ key: 'orders.detail.on_hold', source: 'On hold' }),
    test: defineMessage({ key: 'orders.detail.test', source: 'Test order' }),
    items: defineMessage({ key: 'orders.detail.items', source: 'Items' }),
    quantity: defineMessage({ key: 'orders.detail.quantity', source: '{quantity} ×' }),
    sku: defineMessage({ key: 'orders.detail.sku', source: 'SKU {sku}' }),
    totals: defineMessage({ key: 'orders.detail.totals', source: 'Summary' }),
    subtotal: defineMessage({ key: 'orders.detail.subtotal', source: 'Subtotal' }),
    discount: defineMessage({ key: 'orders.detail.discount', source: 'Discounts' }),
    shipping: defineMessage({ key: 'orders.detail.shipping', source: 'Shipping' }),
    tax: defineMessage({ key: 'orders.detail.tax', source: 'Tax' }),
    total: defineMessage({ key: 'orders.detail.total', source: 'Total' }),
    payment: defineMessage({ key: 'orders.detail.payment', source: 'Payment' }),
    charged: defineMessage({ key: 'orders.detail.charged', source: 'Paid' }),
    refunded: defineMessage({ key: 'orders.detail.refunded', source: 'Refunded' }),
    due: defineMessage({ key: 'orders.detail.due', source: 'Amount due' }),
    customer: defineMessage({ key: 'orders.detail.customer', source: 'Customer' }),
    guest: defineMessage({ key: 'orders.detail.guest', source: 'Guest' }),
    noCustomer: defineMessage({ key: 'orders.detail.no_customer', source: 'No customer' }),
    shippingAddress: defineMessage({
      key: 'orders.detail.shipping_address',
      source: 'Shipping address',
    }),
    billingAddress: defineMessage({
      key: 'orders.detail.billing_address',
      source: 'Billing address',
    }),
    noAddress: defineMessage({ key: 'orders.detail.no_address', source: 'No address' }),
    customerNote: defineMessage({ key: 'orders.detail.customer_note', source: 'Customer note' }),
    tags: defineMessage({ key: 'orders.detail.tags', source: 'Tags' }),
    noTags: defineMessage({ key: 'orders.detail.no_tags', source: 'No tags' }),
  },
  payment: {
    giftCards: defineMessage({ key: 'orders.payment.gift_cards', source: 'Gift cards' }),
    storeCredit: defineMessage({ key: 'orders.payment.store_credit', source: 'Store credit' }),
    authorized: defineMessage({
      key: 'orders.payment.authorized',
      source: 'Authorized (not captured)',
    }),
    overpaid: defineMessage({ key: 'orders.payment.overpaid', source: 'Overpaid' }),
    method: defineMessage({ key: 'orders.payment.method', source: 'Paid with {method}' }),
    capture: defineMessage({ key: 'orders.payment.capture', source: 'Capture' }),
    captureTitle: defineMessage({ key: 'orders.payment.capture_title', source: 'Capture payment' }),
    captureBody: defineMessage({
      key: 'orders.payment.capture_body',
      source: '{authorized} is authorized. Leave the amount empty to capture up to the amount due.',
    }),
    void: defineMessage({ key: 'orders.payment.void', source: 'Void authorization' }),
    voidTitle: defineMessage({ key: 'orders.payment.void_title', source: 'Void authorization?' }),
    voidBody: defineMessage({
      key: 'orders.payment.void_body',
      source:
        'The authorized {authorized} is released to the customer and can no longer be captured.',
    }),
    markAsPaid: defineMessage({ key: 'orders.payment.mark_as_paid', source: 'Mark as paid' }),
    markAsPaidTitle: defineMessage({
      key: 'orders.payment.mark_as_paid_title',
      source: 'Mark order as paid',
    }),
    markAsPaidBody: defineMessage({
      key: 'orders.payment.mark_as_paid_body',
      source: 'Record a payment received outside the store, such as a bank transfer. {due} is due.',
    }),
    amount: defineMessage({ key: 'orders.payment.amount', source: 'Amount' }),
    reference: defineMessage({ key: 'orders.payment.reference', source: 'Payment reference' }),
    note: defineMessage({ key: 'orders.payment.note', source: 'Note' }),
    failed: defineMessage({
      key: 'orders.payment.failed',
      source: 'The payment action could not be completed.',
    }),
  },
  cancel: {
    confirm: defineMessage({ key: 'orders.cancel.confirm_order', source: 'Confirm order' }),
    cancelOrder: defineMessage({ key: 'orders.cancel.cancel_order', source: 'Cancel order' }),
    cancelItems: defineMessage({ key: 'orders.cancel.cancel_items', source: 'Cancel items' }),
    orderTitle: defineMessage({ key: 'orders.cancel.order_title', source: 'Cancel order' }),
    orderBody: defineMessage({
      key: 'orders.cancel.order_body',
      source:
        'Stock is released, vouchers are released, open authorizations are voided and awaited offline payments are cancelled.',
    }),
    itemsTitle: defineMessage({ key: 'orders.cancel.items_title', source: 'Cancel items' }),
    itemsBody: defineMessage({
      key: 'orders.cancel.items_body',
      source:
        'The cancelled units are removed from the order total. Other items keep their prices.',
    }),
    reason: defineMessage({ key: 'orders.cancel.reason', source: 'Reason' }),
    note: defineMessage({ key: 'orders.cancel.note', source: 'Note' }),
    refund: defineMessage({ key: 'orders.cancel.refund', source: 'Payments' }),
    refundAuto: defineMessage({
      key: 'orders.cancel.refund_auto',
      source: 'Refund payments now',
    }),
    refundGrant: defineMessage({
      key: 'orders.cancel.refund_grant',
      source: 'Create a refund for review',
    }),
    refundNone: defineMessage({
      key: 'orders.cancel.refund_none',
      source: "Don't refund (I'll handle it)",
    }),
    notify: defineMessage({ key: 'orders.cancel.notify', source: 'Notify the customer' }),
    quantityOf: defineMessage({
      key: 'orders.cancel.quantity_of',
      source: 'Units to cancel (up to {max})',
    }),
    removed: defineMessage({
      key: 'orders.cancel.removed',
      source: 'Removed from the order: {amount}',
    }),
    submitOrder: defineMessage({ key: 'orders.cancel.submit_order', source: 'Cancel order' }),
    submitItems: defineMessage({ key: 'orders.cancel.submit_items', source: 'Cancel items' }),
    failed: defineMessage({
      key: 'orders.cancel.failed',
      source: 'The order could not be changed.',
    }),
    reasons: {
      customer_request: defineMessage({
        key: 'orders.cancel_reason.customer_request',
        source: 'Customer request',
      }),
      payment_failed: defineMessage({
        key: 'orders.cancel_reason.payment_failed',
        source: 'Payment failed',
      }),
      payment_expired: defineMessage({
        key: 'orders.cancel_reason.payment_expired',
        source: 'Payment not received',
      }),
      fraud: defineMessage({ key: 'orders.cancel_reason.fraud', source: 'Fraud' }),
      out_of_stock: defineMessage({
        key: 'orders.cancel_reason.out_of_stock',
        source: 'Out of stock',
      }),
      duplicate: defineMessage({
        key: 'orders.cancel_reason.duplicate',
        source: 'Duplicate order',
      }),
      staff_other: defineMessage({ key: 'orders.cancel_reason.staff_other', source: 'Other' }),
    },
  },
  timeline: {
    title: defineMessage({ key: 'orders.timeline.title', source: 'Timeline' }),
    empty: defineMessage({ key: 'orders.timeline.empty', source: 'Nothing has happened yet.' }),
    notePlaceholder: defineMessage({
      key: 'orders.timeline.note_placeholder',
      source: 'Add a note for your team',
    }),
    customerVisible: defineMessage({
      key: 'orders.timeline.customer_visible',
      source: 'Visible to the customer',
    }),
    addNote: defineMessage({ key: 'orders.timeline.add_note', source: 'Add note' }),
    deleteNote: defineMessage({ key: 'orders.timeline.delete_note', source: 'Delete' }),
    noteFailed: defineMessage({
      key: 'orders.timeline.note_failed',
      source: 'The note could not be saved.',
    }),
    edited: defineMessage({ key: 'orders.timeline.edited', source: 'edited' }),
    events: {
      placed: defineMessage({ key: 'orders.event.placed', source: 'Order placed' }),
      confirmed: defineMessage({ key: 'orders.event.confirmed', source: 'Order confirmed' }),
      payment_authorized: defineMessage({
        key: 'orders.event.payment_authorized',
        source: 'Payment authorized',
      }),
      payment_charged: defineMessage({
        key: 'orders.event.payment_charged',
        source: 'Payment received',
      }),
      payment_charge_requested: defineMessage({
        key: 'orders.event.payment_charge_requested',
        source: 'Capture requested',
      }),
      payment_cancel_requested: defineMessage({
        key: 'orders.event.payment_cancel_requested',
        source: 'Void requested',
      }),
      payment_voided: defineMessage({
        key: 'orders.event.payment_voided',
        source: 'Authorization voided',
      }),
      payment_refunded: defineMessage({
        key: 'orders.event.payment_refunded',
        source: 'Payment refunded',
      }),
      marked_as_paid: defineMessage({
        key: 'orders.event.marked_as_paid',
        source: 'Marked as paid',
      }),
      fully_paid: defineMessage({ key: 'orders.event.fully_paid', source: 'Order fully paid' }),
      overcharged: defineMessage({
        key: 'orders.event.overcharged',
        source: 'Customer paid more than the order total',
      }),
      cancelled: defineMessage({ key: 'orders.event.cancelled', source: 'Cancelled' }),
      status_changed: defineMessage({
        key: 'orders.event.status_changed',
        source: 'Status changed',
      }),
      note_added: defineMessage({ key: 'orders.event.note_added', source: 'Note' }),
      note_updated: defineMessage({ key: 'orders.event.note_updated', source: 'Note edited' }),
      note_deleted: defineMessage({ key: 'orders.event.note_deleted', source: 'Note deleted' }),
      metadata_updated: defineMessage({
        key: 'orders.event.metadata_updated',
        source: 'Tags or metadata changed',
      }),
      other: defineMessage({ key: 'orders.event.other', source: 'Order updated' }),
    },
  },
} as const;
