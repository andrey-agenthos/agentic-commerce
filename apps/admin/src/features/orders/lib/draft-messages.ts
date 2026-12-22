import { defineMessage } from '../../../shared/i18n';

const msg = (key: string, source: string) => defineMessage({ key: `orders.drafts.${key}`, source });

/** F18 §12.6 draft orders (slice F18.4, dashboard part). */
export const draftMessages = {
  title: msg('title', 'Draft orders'),
  resource: msg('resource', 'draft orders'),
  count: msg('count', '{count, plural, one {# draft order} other {# draft orders}}'),
  create: msg('create', 'Create draft order'),
  emptyTitle: msg('empty_title', 'No draft orders'),
  emptyBody: msg(
    'empty_body',
    'Create an order for a customer by phone, email or in store, then complete it or send a payment link.',
  ),
  columns: {
    number: msg('column.number', 'Draft'),
    created: msg('column.created', 'Created'),
    customer: msg('column.customer', 'Customer'),
    channel: msg('column.channel', 'Channel'),
    total: msg('column.total', 'Total'),
    expires: msg('column.expires', 'Expires'),
  },
  new: {
    title: msg('new.title', 'New draft order'),
    channel: msg('new.channel', 'Channel'),
    body: msg(
      'new.body',
      'The channel sets the currency, prices and delivery. It cannot change later.',
    ),
    submit: msg('new.submit', 'Create draft'),
  },
  heading: msg('heading', 'Draft {number}'),
  expires: msg('expires', 'Expires {date}'),
  failed: msg('failed', 'The draft could not be updated. Try again.'),
  conflict: msg('conflict', 'This draft was changed elsewhere. It now shows the latest version.'),
  products: {
    title: msg('products.title', 'Products'),
    add: msg('products.add', 'Add a product'),
    empty: msg('products.empty', 'No products yet.'),
    quantity: msg('products.quantity', 'Quantity of {name}'),
    remove: msg('products.remove', 'Remove'),
    refresh: msg('products.refresh', 'Refresh prices'),
  },
  customer: {
    title: msg('customer.title', 'Customer'),
    email: msg('customer.email', 'Email'),
    save: msg('customer.save', 'Save'),
  },
  address: {
    shipping: msg('address.shipping', 'Shipping address'),
    billing: msg('address.billing', 'Billing address'),
    none: msg('address.none', 'No address'),
    edit: msg('address.edit', 'Edit'),
    sameAsShipping: msg('address.same_as_shipping', 'Same as shipping'),
    save: msg('address.save', 'Save address'),
  },
  delivery: {
    title: msg('delivery.title', 'Delivery'),
    load: msg('delivery.load', 'Show delivery options'),
    none: msg('delivery.none', 'No delivery option fits this address and these products.'),
    unavailable: msg('delivery.unavailable', 'Not available'),
    free: msg('delivery.free', 'Free'),
  },
  discounts: {
    title: msg('discounts.title', 'Discounts'),
    code: msg('discounts.code', 'Voucher code'),
    apply: msg('discounts.apply', 'Apply'),
    remove: msg('discounts.remove', 'Remove {code}'),
    status: {
      applied: msg('discounts.status.applied', 'Applied'),
      inactive: msg('discounts.status.inactive', 'Not applied'),
      invalid: msg('discounts.status.invalid', 'Invalid'),
    },
  },
  summary: {
    title: msg('summary.title', 'Summary'),
    subtotal: msg('summary.subtotal', 'Subtotal'),
    discount: msg('summary.discount', 'Discounts'),
    shipping: msg('summary.shipping', 'Shipping'),
    tax: msg('summary.tax', 'Taxes'),
    total: msg('summary.total', 'Total'),
    taxError: msg('summary.tax_error', 'Tax calculation failed'),
  },
  missing: {
    title: msg('missing.title', 'Before completing, add:'),
    email: msg('missing.email', 'the customer’s email'),
    billing_address: msg('missing.billing_address', 'a billing address'),
    shipping_address: msg('missing.shipping_address', 'a shipping address'),
    delivery: msg('missing.delivery', 'a delivery option'),
    lines: msg('missing.lines', 'at least one product'),
    taxes: msg('missing.taxes', 'calculated taxes'),
  },
  warning: {
    VARIANT_NOT_AVAILABLE_IN_CHANNEL: msg(
      'warning.variant_not_available',
      'A product is no longer sold in this channel.',
    ),
    VARIANT_DELETED: msg('warning.variant_deleted', 'A product was deleted.'),
    DELIVERY_METHOD_INVALID: msg(
      'warning.delivery_invalid',
      'The chosen delivery no longer fits. Choose it again.',
    ),
    VOUCHER_NOT_APPLICABLE: msg(
      'warning.voucher_not_applicable',
      'A voucher no longer applies to this draft.',
    ),
  },
  complete: {
    action: msg('complete.action', 'Complete order'),
    title: msg('complete.title', 'Complete draft {number}?'),
    body: msg(
      'complete.body',
      'The draft becomes an order with a number. Stock is allocated and the discounts are used.',
    ),
    notify: msg('complete.notify', 'Send the order confirmation to the customer'),
    oversell: msg('complete.oversell', 'Create it even if stock is short (backorder)'),
  },
  delete: {
    action: msg('delete.action', 'Delete draft'),
    title: msg('delete.title', 'Delete draft {number}?'),
    body: msg('delete.body', 'The draft and its lines are deleted. This cannot be undone.'),
  },
};
