import { defineMessage } from '../../../shared/i18n';

const msg = (key: string, source: string) => defineMessage({ key: `orders.edit.${key}`, source });

/** F18 §12.7 the edit order mode (slice F18.10, dashboard part). */
export const editMessages = {
  action: msg('action', 'Edit order'),
  heading: msg('heading', 'Edit order #{number}'),
  banner: msg('banner', 'Editing the order. Nothing changes until you commit.'),
  closed: msg('closed', 'This edit is closed. Open the order to start a new one.'),
  backToOrder: msg('back_to_order', 'Back to the order'),
  discard: msg('discard', 'Discard'),
  review: msg('review', 'Review changes'),
  failed: msg('failed', 'The edit could not be saved. Try again.'),
  items: msg('items', 'Items'),
  add: msg('add', 'Add a product'),
  quantity: msg('quantity', 'Quantity of {name}'),
  locked: msg('locked', '{count} fulfilled'),
  remove: msg('remove', 'Remove'),
  restore: msg('restore', 'Restore'),
  change: {
    added: msg('change.added', 'Added'),
    removed: msg('change.removed', 'Removed'),
    changed: msg('change.changed', 'Changed'),
    unchanged: msg('change.unchanged', 'Unchanged'),
  },
  reevaluate: msg('reevaluate', 'Re-evaluate discounts'),
  reevaluateHint: msg(
    'reevaluate_hint',
    'Apply current promotions and check the voucher conditions again.',
  ),
  recompute: msg('recompute', 'Recalculate shipping'),
  totals: {
    title: msg('totals.title', 'Totals'),
    before: msg('totals.before', 'Before'),
    after: msg('totals.after', 'After'),
    subtotal: msg('totals.subtotal', 'Subtotal'),
    discount: msg('totals.discount', 'Discounts'),
    shipping: msg('totals.shipping', 'Shipping'),
    tax: msg('totals.tax', 'Taxes'),
    total: msg('totals.total', 'Total'),
  },
  balance: {
    owes: msg('balance.owes', 'The customer owes {amount}'),
    refund: msg('balance.refund', 'Refund {amount} to the customer'),
    none: msg('balance.none', 'The total does not change what was paid.'),
  },
  mode: {
    payment_link: msg('mode.payment_link', 'Send a payment link'),
    charge_stored_method: msg('mode.charge_stored_method', 'Charge the saved card'),
    increase_authorization: msg('mode.increase_authorization', 'Increase the authorization'),
    manual: msg('mode.manual', 'Collect manually'),
    auto_refund: msg('mode.auto_refund', 'Refund now to the original payment'),
    grant_only: msg('mode.grant_only', 'Create a refund for review'),
  },
  stock: msg('stock', '{name}: {required} needed, {available} available'),
  commit: {
    action: msg('commit.action', 'Commit changes'),
    title: msg('commit.title', 'Commit the changes to #{number}?'),
    settle: msg('commit.settle', 'Settle the difference'),
    notify: msg('commit.notify', 'Notify the customer'),
    oversell: msg('commit.oversell', 'Commit even if stock is short'),
  },
};
