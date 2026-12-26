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
  authorize: {
    none: defineMessage({ key: 'orders.authorize.none', source: 'Nothing' }),
    partial: defineMessage({ key: 'orders.authorize.partial', source: 'Part of the amount' }),
    full: defineMessage({ key: 'orders.authorize.full', source: 'Whole amount' }),
  },
  filters: {
    status: defineMessage({ key: 'orders.filter.status', source: 'Status' }),
    chargeStatus: defineMessage({ key: 'orders.filter.charge_status', source: 'Payment' }),
    shipmentStatus: defineMessage({ key: 'orders.filter.shipment_status', source: 'Shipment' }),
    authorizeStatus: defineMessage({
      key: 'orders.filter.authorize_status',
      source: 'Reserved on the card',
    }),
    onHold: defineMessage({ key: 'orders.filter.on_hold', source: 'On hold' }),
    placedAt: defineMessage({ key: 'orders.filter.placed_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.filter.customer', source: 'Customer' }),
  },
  detail: {
    heading: defineMessage({ key: 'orders.detail.heading', source: 'Order #{number}' }),
    inBundle: defineMessage({ key: 'orders.detail.in_bundle', source: 'In {name}' }),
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
    giftMessage: defineMessage({ key: 'orders.detail.gift_message', source: 'Gift message' }),
    poNumber: defineMessage({
      key: 'orders.detail.purchase_order_number',
      source: 'Purchase order number',
    }),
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
  refund: {
    refund: defineMessage({ key: 'orders.refund.refund', source: 'Refund' }),
    title: defineMessage({ key: 'orders.refund.title', source: 'Refund' }),
    body: defineMessage({
      key: 'orders.refund.body',
      source:
        'Refund fulfilled items, shipping or an additional amount. Unfulfilled items are cancelled instead.',
    }),
    quantityOf: defineMessage({
      key: 'orders.refund.quantity_of',
      source: 'Units to refund (up to {max})',
    }),
    lineAmount: defineMessage({ key: 'orders.refund.line_amount', source: 'Amount (optional)' }),
    noLines: defineMessage({
      key: 'orders.refund.no_lines',
      source: 'No fulfilled items are left to refund. To refund unfulfilled items, cancel them.',
    }),
    shipping: defineMessage({ key: 'orders.refund.shipping', source: 'Refund shipping' }),
    adjustment: defineMessage({ key: 'orders.refund.adjustment', source: 'Additional amount' }),
    method: defineMessage({ key: 'orders.refund.method', source: 'Refund to' }),
    split: defineMessage({ key: 'orders.refund.split', source: 'Split over payments' }),
    reasonCode: defineMessage({ key: 'orders.refund.reason_code', source: 'Reason' }),
    reason: defineMessage({ key: 'orders.refund.reason', source: 'Reason details' }),
    reasonVisible: defineMessage({
      key: 'orders.refund.reason_visible',
      source: 'Show the reason to the customer',
    }),
    manualReference: defineMessage({
      key: 'orders.refund.manual_reference',
      source: 'Reference (e.g. bank transfer title)',
    }),
    notify: defineMessage({ key: 'orders.refund.notify', source: 'Notify the customer' }),
    giftCardNew: defineMessage({
      key: 'orders.refund.gift_card_new',
      source: 'Issue a new gift card',
    }),
    summary: defineMessage({ key: 'orders.refund.summary', source: 'Summary' }),
    linesTotal: defineMessage({ key: 'orders.refund.lines_total', source: 'Items' }),
    shippingTotal: defineMessage({ key: 'orders.refund.shipping_total', source: 'Shipping' }),
    adjustmentTotal: defineMessage({
      key: 'orders.refund.adjustment_total',
      source: 'Additional amount',
    }),
    total: defineMessage({ key: 'orders.refund.total', source: 'Refund total' }),
    tax: defineMessage({ key: 'orders.refund.tax', source: 'of which tax' }),
    bonus: defineMessage({ key: 'orders.refund.bonus', source: 'Store credit bonus' }),
    remaining: defineMessage({
      key: 'orders.refund.remaining',
      source: 'Left to refund after this',
    }),
    allocation: defineMessage({
      key: 'orders.refund.allocation',
      source: '{name}: {amount} of {available} available',
    }),
    allocationPlain: defineMessage({
      key: 'orders.refund.allocation_plain',
      source: '{name}: {amount}',
    }),
    notReturned: defineMessage({
      key: 'orders.refund.not_returned',
      source: 'These items have not been returned.',
    }),
    submit: defineMessage({ key: 'orders.refund.submit', source: 'Refund {amount}' }),
    grant: defineMessage({ key: 'orders.refund.grant', source: 'Save as granted refund' }),
    failed: defineMessage({
      key: 'orders.refund.failed',
      source: 'The refund could not be completed.',
    }),
    heading: defineMessage({ key: 'orders.refund.heading', source: 'Refunds' }),
    methodReason: defineMessage({
      key: 'orders.refund.method_reason',
      source: '{method} · {reason}',
    }),
    execute: defineMessage({ key: 'orders.refund.execute', source: 'Execute' }),
    retry: defineMessage({ key: 'orders.refund.retry', source: 'Retry' }),
    reroute: defineMessage({ key: 'orders.refund.reroute', source: 'Refund manually' }),
    cancel: defineMessage({ key: 'orders.refund.cancel', source: 'Cancel refund' }),
    statuses: {
      granted: defineMessage({ key: 'orders.refund.status.granted', source: 'Granted' }),
      pending: defineMessage({ key: 'orders.refund.status.pending', source: 'Pending' }),
      succeeded: defineMessage({ key: 'orders.refund.status.succeeded', source: 'Refunded' }),
      failed: defineMessage({ key: 'orders.refund.status.failed', source: 'Failed' }),
      cancelled: defineMessage({ key: 'orders.refund.status.cancelled', source: 'Cancelled' }),
    },
    methods: {
      original_payment: defineMessage({
        key: 'orders.refund.method.original_payment',
        source: 'Original payment',
      }),
      store_credit: defineMessage({
        key: 'orders.refund.method.store_credit',
        source: 'Store credit',
      }),
      gift_card: defineMessage({ key: 'orders.refund.method.gift_card', source: 'Gift card' }),
      manual: defineMessage({ key: 'orders.refund.method.manual', source: 'Manual / offline' }),
    },
    splits: {
      latest_first: defineMessage({
        key: 'orders.refund.split.latest_first',
        source: 'Latest payment first',
      }),
      proportional: defineMessage({
        key: 'orders.refund.split.proportional',
        source: 'Proportionally',
      }),
      manual: defineMessage({ key: 'orders.refund.split.manual', source: 'Manually' }),
    },
    reasons: {
      return: defineMessage({ key: 'orders.refund.reason.return', source: 'Return' }),
      cancellation: defineMessage({
        key: 'orders.refund.reason.cancellation',
        source: 'Cancellation',
      }),
      order_edit: defineMessage({ key: 'orders.refund.reason.order_edit', source: 'Order edit' }),
      goodwill: defineMessage({ key: 'orders.refund.reason.goodwill', source: 'Goodwill' }),
      shipping_delay: defineMessage({
        key: 'orders.refund.reason.shipping_delay',
        source: 'Shipping delay',
      }),
      damaged: defineMessage({ key: 'orders.refund.reason.damaged', source: 'Damaged' }),
      price_adjustment: defineMessage({
        key: 'orders.refund.reason.price_adjustment',
        source: 'Price adjustment',
      }),
      duplicate_charge: defineMessage({
        key: 'orders.refund.reason.duplicate_charge',
        source: 'Duplicate charge',
      }),
      fraud: defineMessage({ key: 'orders.refund.reason.fraud', source: 'Fraud' }),
      other: defineMessage({ key: 'orders.refund.reason.other', source: 'Other' }),
    },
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
  fulfillment: {
    heading: defineMessage({ key: 'orders.fulfillment.heading', source: 'Fulfillment {number}' }),
    fulfill: defineMessage({ key: 'orders.fulfillment.fulfill', source: 'Fulfill items' }),
    dialogTitle: defineMessage({ key: 'orders.fulfillment.dialog_title', source: 'Fulfill items' }),
    dialogBody: defineMessage({
      key: 'orders.fulfillment.dialog_body',
      source:
        'Units are taken from the warehouse that holds their allocation, unless you choose another. Stock is deducted when the fulfillment is fulfilled.',
    }),
    quantityOf: defineMessage({
      key: 'orders.fulfillment.quantity_of',
      source: 'Units to fulfill (up to {max})',
    }),
    tracking: defineMessage({ key: 'orders.fulfillment.tracking', source: 'Tracking number' }),
    carrier: defineMessage({ key: 'orders.fulfillment.carrier', source: 'Carrier' }),
    markShippedNow: defineMessage({
      key: 'orders.fulfillment.mark_shipped_now',
      source: 'Mark as shipped',
    }),
    notify: defineMessage({ key: 'orders.fulfillment.notify', source: 'Notify the customer' }),
    bundleSeparately: defineMessage({
      key: 'orders.fulfillment.bundle_separately',
      source: 'Fulfill the items of a set separately',
    }),
    submit: defineMessage({ key: 'orders.fulfillment.submit', source: 'Fulfill' }),
    warehouse: defineMessage({ key: 'orders.fulfillment.warehouse', source: 'From {name}' }),
    pickupCode: defineMessage({
      key: 'orders.fulfillment.pickup_code',
      source: 'Pickup code: {code}',
    }),
    fromWarehouse: defineMessage({ key: 'orders.fulfillment.from_warehouse', source: 'Warehouse' }),
    allocatedWarehouse: defineMessage({
      key: 'orders.fulfillment.allocated_warehouse',
      source: 'Where the stock is allocated',
    }),
    warehouseRequired: defineMessage({
      key: 'orders.fulfillment.warehouse_required',
      source: 'No stock is allocated for these units. Choose the warehouse they leave from.',
    }),
    units: defineMessage({ key: 'orders.fulfillment.units', source: '{quantity} × {name}' }),
    approve: defineMessage({ key: 'orders.fulfillment.approve', source: 'Approve' }),
    confirmPacked: defineMessage({
      key: 'orders.fulfillment.confirm_packed',
      source: 'Confirm packed',
    }),
    markShipped: defineMessage({ key: 'orders.fulfillment.mark_shipped', source: 'Mark shipped' }),
    readyForPickup: defineMessage({
      key: 'orders.fulfillment.ready_for_pickup',
      source: 'Ready for pickup',
    }),
    markDelivered: defineMessage({
      key: 'orders.fulfillment.mark_delivered',
      source: 'Mark delivered',
    }),
    cancel: defineMessage({ key: 'orders.fulfillment.cancel', source: 'Cancel fulfillment' }),
    cancelTitle: defineMessage({
      key: 'orders.fulfillment.cancel_title',
      source: 'Cancel fulfillment {number}?',
    }),
    cancelBody: defineMessage({
      key: 'orders.fulfillment.cancel_body',
      source: 'Its units become unfulfilled again and are allocated again.',
    }),
    restock: defineMessage({
      key: 'orders.fulfillment.restock',
      source: 'Put deducted units back in stock',
    }),
    pickupCodeLabel: defineMessage({
      key: 'orders.fulfillment.pickup_code_label',
      source: "Customer's pickup code",
    }),
    failed: defineMessage({
      key: 'orders.fulfillment.failed',
      source: 'The fulfillment could not be changed.',
    }),
    statuses: {
      waiting_for_approval: defineMessage({
        key: 'orders.fulfillment_status.waiting_for_approval',
        source: 'Waiting for approval',
      }),
      pending: defineMessage({ key: 'orders.fulfillment_status.pending', source: 'Pending' }),
      fulfilled: defineMessage({ key: 'orders.fulfillment_status.fulfilled', source: 'Fulfilled' }),
      shipped: defineMessage({ key: 'orders.fulfillment_status.shipped', source: 'Shipped' }),
      ready_for_pickup: defineMessage({
        key: 'orders.fulfillment_status.ready_for_pickup',
        source: 'Ready for pickup',
      }),
      delivered: defineMessage({ key: 'orders.fulfillment_status.delivered', source: 'Delivered' }),
      cancelled: defineMessage({ key: 'orders.fulfillment_status.cancelled', source: 'Cancelled' }),
    },
  },
  timeline: {
    title: defineMessage({ key: 'orders.timeline.title', source: 'Timeline' }),
    notes: defineMessage({ key: 'orders.timeline.notes', source: 'Notes' }),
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
      fulfillment_created: defineMessage({
        key: 'orders.event.fulfillment_created',
        source: 'Fulfillment created',
      }),
      fulfillment_fulfilled: defineMessage({
        key: 'orders.event.fulfillment_fulfilled',
        source: 'Items fulfilled',
      }),
      fulfillment_cancelled: defineMessage({
        key: 'orders.event.fulfillment_cancelled',
        source: 'Fulfillment cancelled',
      }),
      shipped: defineMessage({ key: 'orders.event.shipped', source: 'Shipped' }),
      delivered: defineMessage({ key: 'orders.event.delivered', source: 'Delivered' }),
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
      refund_granted: defineMessage({
        key: 'orders.event.refund_granted',
        source: 'Refund granted',
      }),
      refund_updated: defineMessage({
        key: 'orders.event.refund_updated',
        source: 'Refund updated',
      }),
      refund_requested: defineMessage({
        key: 'orders.event.refund_requested',
        source: 'Refund requested',
      }),
      refund_succeeded: defineMessage({
        key: 'orders.event.refund_succeeded',
        source: 'Refund succeeded',
      }),
      refund_failed: defineMessage({ key: 'orders.event.refund_failed', source: 'Refund failed' }),
      refund_cancelled: defineMessage({
        key: 'orders.event.refund_cancelled',
        source: 'Refund cancelled',
      }),
      store_credit_issued: defineMessage({
        key: 'orders.event.store_credit_issued',
        source: 'Store credit issued',
      }),
      gift_card_refund_issued: defineMessage({
        key: 'orders.event.gift_card_refund_issued',
        source: 'Refunded to a gift card',
      }),
      payment_reminder_sent: defineMessage({
        key: 'orders.event.payment_reminder_sent',
        source: 'Payment reminder sent',
      }),
      expired: defineMessage({ key: 'orders.event.expired', source: 'Order expired unpaid' }),
      risk_assessed: defineMessage({ key: 'orders.event.risk_assessed', source: 'Risk assessed' }),
      hold_placed: defineMessage({ key: 'orders.event.hold_placed', source: 'Put on hold' }),
      hold_released: defineMessage({ key: 'orders.event.hold_released', source: 'Hold released' }),
      other: defineMessage({ key: 'orders.event.other', source: 'Order updated' }),
    },
  },
  hold: {
    place: defineMessage({ key: 'orders.hold.place', source: 'Put on hold' }),
    placeTitle: defineMessage({ key: 'orders.hold.place_title', source: 'Put the order on hold' }),
    placeBody: defineMessage({
      key: 'orders.hold.place_body',
      source:
        'A held order cannot be confirmed, fulfilled or captured until the hold is released. Cancelling, refunding and notes still work.',
    }),
    reason: defineMessage({ key: 'orders.hold.reason', source: 'Reason' }),
    note: defineMessage({ key: 'orders.hold.note', source: 'Note (optional)' }),
    submit: defineMessage({ key: 'orders.hold.submit', source: 'Put on hold' }),
    release: defineMessage({ key: 'orders.hold.release', source: 'Release hold' }),
    banner: defineMessage({
      key: 'orders.hold.banner',
      source: 'On hold: {reason}. Fulfillment, confirmation and capture wait until it is released.',
    }),
    failed: defineMessage({ key: 'orders.hold.failed', source: 'The hold could not be changed.' }),
    reasons: {
      risk_review: defineMessage({ key: 'orders.hold.reason.risk_review', source: 'Risk review' }),
      payment_review: defineMessage({
        key: 'orders.hold.reason.payment_review',
        source: 'Payment review',
      }),
      address_verification: defineMessage({
        key: 'orders.hold.reason.address_verification',
        source: 'Address verification',
      }),
      customer_request: defineMessage({
        key: 'orders.hold.reason.customer_request',
        source: 'Customer request',
      }),
      stock_issue: defineMessage({ key: 'orders.hold.reason.stock_issue', source: 'Stock issue' }),
      manual: defineMessage({ key: 'orders.hold.reason.manual', source: 'Other' }),
    },
  },
  risk: {
    title: defineMessage({ key: 'orders.risk.title', source: 'Risk' }),
    level: {
      unknown: defineMessage({ key: 'orders.risk.level.unknown', source: 'Not assessed' }),
      low: defineMessage({ key: 'orders.risk.level.low', source: 'Low risk' }),
      medium: defineMessage({ key: 'orders.risk.level.medium', source: 'Medium risk' }),
      high: defineMessage({ key: 'orders.risk.level.high', source: 'High risk' }),
    },
    score: defineMessage({ key: 'orders.risk.score', source: 'Score {score} of 100' }),
    noSignals: defineMessage({ key: 'orders.risk.no_signals', source: 'No risk signals.' }),
  },
  unpaid: {
    due: defineMessage({
      key: 'orders.unpaid.due',
      source:
        'Payment due {when}. {count, plural, =0 {No reminders sent yet.} one {# reminder sent.} other {# reminders sent.}}',
    }),
    overdue: defineMessage({
      key: 'orders.unpaid.overdue',
      source: 'Payment was due {date}. The order is partly paid, so it does not expire.',
    }),
    expired: defineMessage({
      key: 'orders.unpaid.expired',
      source: 'This order expired unpaid on {date}. Its stock and discounts were released.',
    }),
    paidAfterExpiry: defineMessage({
      key: 'orders.unpaid.paid_after_expiry',
      source:
        'A payment arrived after the order expired. Reactivate the order to fulfill it, or refund the payment.',
    }),
    reactivate: defineMessage({ key: 'orders.unpaid.reactivate', source: 'Reactivate order' }),
    reactivateFailed: defineMessage({
      key: 'orders.unpaid.reactivate_failed',
      source: 'The order could not be reactivated.',
    }),
  },
} as const;
