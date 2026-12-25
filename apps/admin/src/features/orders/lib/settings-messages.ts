import { defineMessage } from '../../../shared/i18n';

const msg = (key: string, source: string) =>
  defineMessage({ key: `orders.settings.${key}`, source });

/** F18 §12.9 channel order settings (slice F18.18). */
export const settingsMessages = {
  tab: msg('tab', 'Orders'),
  readOnly: msg(
    'read_only',
    'You can view these settings. Changing them needs the order settings permission.',
  ),
  save: msg('save', 'Save'),
  saved: msg('saved', 'Order settings saved.'),
  failed: msg('failed', 'The settings could not be saved. Try again.'),
  conflict: msg('conflict', 'These settings were changed elsewhere. Reload to see the latest.'),
  reload: msg('reload', 'Reload'),
  never: msg('never', 'Never'),
  disabled: msg('disabled', 'Disabled'),
  untilFulfilled: msg('until_fulfilled', 'Until fulfilled'),
  minutes: msg('minutes', 'minutes'),
  hours: msg('hours', 'hours'),
  days: msg('days', 'days'),
  reminderInvalid: msg('reminder_invalid', 'Reminders must be earlier than the expiry time.'),
  sections: {
    confirmation: msg('section.confirmation', 'Order confirmation'),
    fulfillment: msg('section.fulfillment', 'Fulfillment'),
    payments: msg('section.payments', 'Payments & unpaid orders'),
    drafts: msg('section.drafts', 'Draft orders'),
    editing: msg('section.editing', 'Order editing'),
    selfService: msg('section.self_service', 'Customer self-service'),
    returns: msg('section.returns', 'Returns'),
    invoices: msg('section.invoices', 'Invoices'),
  },
  fields: {
    auto_confirm_orders: msg('field.auto_confirm_orders', 'Auto-confirm orders'),
    auto_confirm_requires_payment: msg(
      'field.auto_confirm_requires_payment',
      'Only when paid or authorized',
    ),
    hold_risk_level: msg('field.hold_risk_level', 'Hold orders at risk level'),
    fulfillment_requires_approval: msg('field.fulfillment_requires_approval', 'Require approval'),
    use_pending_fulfillment_step: msg(
      'field.use_pending_fulfillment_step',
      'Use "pending" packing step',
    ),
    use_pending_fulfillment_step_help: msg(
      'field.use_pending_fulfillment_step.help',
      'For WMS integrations',
    ),
    allow_unpaid_fulfillment: msg(
      'field.allow_unpaid_fulfillment',
      'Allow fulfilling unpaid orders',
    ),
    capture_on_fulfillment: msg('field.capture_on_fulfillment', 'Capture payment on fulfillment'),
    mark_shipped_on_label_purchase: msg(
      'field.mark_shipped_on_label_purchase',
      'Mark as shipped when a label is bought',
    ),
    auto_fulfill_digital: msg('field.auto_fulfill_digital', 'Auto-fulfill digital products'),
    auto_fulfill_gift_cards: msg('field.auto_fulfill_gift_cards', 'Auto-fulfill gift cards'),
    auto_fulfill_services: msg('field.auto_fulfill_services', 'Auto-fulfill services'),
    allow_mark_as_paid: msg('field.allow_mark_as_paid', 'Allow "Mark as paid"'),
    allow_unpaid_orders: msg('field.allow_unpaid_orders', 'Allow unpaid orders'),
    unpaid_order_expiry_minutes: msg(
      'field.unpaid_order_expiry_minutes',
      'Expire unpaid orders after (minutes)',
    ),
    unpaid_reminder_offsets_minutes: msg(
      'field.unpaid_reminder_offsets_minutes',
      'Reminders before expiry (minutes, comma-separated)',
    ),
    delete_expired_orders_after_days: msg(
      'field.delete_expired_orders_after_days',
      'Delete expired orders after (days)',
    ),
    draft_order_expiry_days: msg('field.draft_order_expiry_days', 'Expire drafts after (days)'),
    draft_line_price_freeze_hours: msg(
      'field.draft_line_price_freeze_hours',
      'Price freeze (hours)',
    ),
    include_draft_order_in_voucher_usage: msg(
      'field.include_draft_order_in_voucher_usage',
      'Count draft orders in voucher usage',
    ),
    edit_window_minutes: msg('field.edit_window_minutes', 'Edit window (minutes)'),
    allow_edit_after_payment: msg('field.allow_edit_after_payment', 'Allow edits after payment'),
    edit_additional_payment_mode: msg(
      'field.edit_additional_payment_mode',
      'Collect additional payment via',
    ),
    edit_refund_mode: msg('field.edit_refund_mode', 'Refund decreases'),
    customer_cancel_window_minutes: msg(
      'field.customer_cancel_window_minutes',
      'Customer can cancel within (minutes)',
    ),
    allow_customer_returns: msg('field.allow_customer_returns', 'Allow customer returns'),
    return_window_days: msg('field.return_window_days', 'Return window (days)'),
    return_window_anchor: msg('field.return_window_anchor', 'Counted from'),
    return_requires_approval: msg('field.return_requires_approval', 'Require approval'),
    require_refund_reason: msg('field.require_refund_reason', 'Require a refund reason'),
    allowed_return_resolutions: msg('field.allowed_return_resolutions', 'Allowed resolutions'),
    return_shipping_paid_by: msg('field.return_shipping_paid_by', 'Return shipping paid by'),
    return_shipping_fee_amount: msg('field.return_shipping_fee_amount', 'Return shipping fee'),
    restocking_fee_percent: msg('field.restocking_fee_percent', 'Restocking fee (%)'),
    return_ship_by_days: msg('field.return_ship_by_days', 'Ship-back deadline (days)'),
    store_credit_bonus_percent: msg('field.store_credit_bonus_percent', 'Store credit bonus (%)'),
    invoice_provider: msg('field.invoice_provider', 'Provider'),
    auto_issue_invoice_on: msg('field.auto_issue_invoice_on', 'Issue automatically'),
    auto_send_invoice: msg('field.auto_send_invoice', 'Email invoice automatically'),
    credit_note_on_refund: msg('field.credit_note_on_refund', 'Credit notes on refund'),
    proforma_for_unpaid: msg('field.proforma_for_unpaid', 'Proforma for unpaid bank transfers'),
  },
  options: {
    none: msg('option.none', 'Never'),
    medium: msg('option.medium', 'Medium and above'),
    high: msg('option.high', 'High'),
    payment_link: msg('option.payment_link', 'Payment link'),
    charge_stored_method: msg('option.charge_stored_method', 'Charge the stored method'),
    increase_authorization: msg('option.increase_authorization', 'Increase the authorization'),
    manual: msg('option.manual', 'Manually'),
    auto_refund: msg('option.auto_refund', 'Refund automatically'),
    grant_only: msg('option.grant_only', 'Create a refund for review'),
    delivered: msg('option.delivered', 'Delivery'),
    fulfilled: msg('option.fulfilled', 'Fulfillment'),
    placed: msg('option.placed', 'Order date'),
    refund: msg('option.refund', 'Refund'),
    store_credit: msg('option.store_credit', 'Store credit'),
    exchange: msg('option.exchange', 'Exchange'),
    customer: msg('option.customer', 'Customer'),
    merchant: msg('option.merchant', 'Merchant'),
    by_reason: msg('option.by_reason', 'Depends on reason'),
    invoice_none: msg('option.invoice_none', 'None'),
    internal: msg('option.internal', 'Built-in'),
    app: msg('option.app', 'App'),
    integration: msg('option.integration', 'Integration'),
    never: msg('option.never', 'Never'),
    order_placed: msg('option.order_placed', 'When placed'),
    order_paid: msg('option.order_paid', 'When paid'),
    order_fulfilled: msg('option.order_fulfilled', 'When fulfilled'),
    auto: msg('option.auto', 'Automatic'),
    credit_manual: msg('option.credit_manual', 'Manual'),
  },
};

/** F18 §12.10 return & refund reasons (slice F18.18). */
export const reasonMessages = {
  title: msg('reasons.title', 'Return & refund reasons'),
  card: msg('reasons.card', '{returns} return reasons · {refunds} refund reasons'),
  help: msg(
    'reasons.help',
    'The list your team and customers choose from when they return or refund something.',
  ),
  open: msg('reasons.open', 'Manage reasons'),
  add: msg('reasons.add', 'Add reason'),
  edit: msg('reasons.edit', 'Edit reason'),
  failed: msg('reasons.failed', 'The reason could not be saved. Try again.'),
  inUse: msg(
    'reasons.in_use',
    'This reason is used by returns or refunds and cannot be deleted. Deactivate it instead.',
  ),
  deactivate: msg('reasons.deactivate', 'Deactivate'),
  delete: msg('reasons.delete', 'Delete'),
  deleteTitle: msg('reasons.delete.title', 'Delete this reason?'),
  deleteBody: msg(
    'reasons.delete.body',
    'Staff and customers will no longer be able to choose it.',
  ),
  save: msg('reasons.save', 'Save'),
  cancel: msg('reasons.cancel', 'Cancel'),
  tabs: {
    return: msg('reasons.tab.return', 'Return reasons'),
    refund: msg('reasons.tab.refund', 'Refund reasons'),
    all: msg('reasons.tab.all', 'All'),
  },
  columns: {
    name: msg('reasons.column.name', 'Name'),
    code: msg('reasons.column.code', 'Code'),
    fault: msg('reasons.column.fault', 'Fault'),
    comment: msg('reasons.column.comment', 'Requires comment'),
    photo: msg('reasons.column.photo', 'Requires photo'),
    restock: msg('reasons.column.restock', 'Default restock'),
    selectable: msg('reasons.column.selectable', 'Customer-selectable'),
    active: msg('reasons.column.active', 'Active'),
    sort: msg('reasons.column.sort', 'Sort'),
  },
  fields: {
    description: msg('reasons.field.description', 'Description'),
    appliesTo: msg('reasons.field.applies_to', 'Used for'),
    translations: msg('reasons.field.translations', 'Translations'),
    noTranslations: msg(
      'reasons.field.no_translations',
      'No translations. Customers see the name in the default language.',
    ),
  },
  yes: msg('reasons.yes', 'Yes'),
  appliesTo: {
    return: msg('reasons.applies_to.return', 'Returns'),
    refund: msg('reasons.applies_to.refund', 'Refunds'),
    both: msg('reasons.applies_to.both', 'Returns and refunds'),
  },
  fault: {
    customer: msg('reasons.fault.customer', 'Customer'),
    merchant: msg('reasons.fault.merchant', 'Merchant'),
    carrier: msg('reasons.fault.carrier', 'Carrier'),
    neutral: msg('reasons.fault.neutral', 'Neutral'),
  },
  restock: {
    restock: msg('reasons.restock.restock', 'Restock'),
    do_not_restock: msg('reasons.restock.do_not_restock', "Don't restock"),
  },
};

/** F18 §12.9a orders & fulfillment overview (slice F18.18). */
export const overviewMessages = {
  title: msg('overview.title', 'Orders & fulfillment'),
  groups: {
    confirmation: msg('overview.group.confirmation', 'New orders'),
    confirmationHelp: msg(
      'overview.group.confirmation_help',
      'What happens right after a customer places an order.',
    ),
    fulfillment: msg('overview.group.fulfillment', 'Fulfillment'),
    fulfillmentHelp: msg(
      'overview.group.fulfillment_help',
      'What your team may ship, and when the customer is charged.',
    ),
    returns: msg('overview.group.returns', 'Returns'),
    returnsHelp: msg(
      'overview.group.returns_help',
      'How long customers can send products back, and the reasons they choose from.',
    ),
  },
  help: {
    auto_confirm_orders: msg(
      'overview.help.auto_confirm_orders',
      'Off means a person confirms each order first.',
    ),
    allow_unpaid_orders: msg(
      'overview.help.allow_unpaid_orders',
      'Customers can order now and pay later, for example by bank transfer.',
    ),
    delete_expired_orders_after_days: msg(
      'overview.help.delete_expired_orders_after_days',
      'Unpaid orders that expired are removed after this long. Empty keeps them.',
    ),
    fulfillment_requires_approval: msg(
      'overview.help.fulfillment_requires_approval',
      'Someone approves each shipment before it goes out.',
    ),
    allow_unpaid_fulfillment: msg(
      'overview.help.allow_unpaid_fulfillment',
      'Ship before the money arrives, for example with cash on delivery.',
    ),
    capture_on_fulfillment: msg(
      'overview.help.capture_on_fulfillment',
      'Cards are only authorized at checkout and charged when you ship.',
    ),
    auto_fulfill_gift_cards: msg(
      'overview.help.auto_fulfill_gift_cards',
      'Gift cards are sent as soon as the order is paid.',
    ),
    return_window_days: msg(
      'overview.help.return_window_days',
      'How long after delivery a customer can ask for a return.',
    ),
  },
  setting: msg('overview.setting', 'Setting'),
  channel: msg('overview.channel', 'Channel'),
  openChannel: msg('overview.open_channel', 'Open channel'),
  applyAll: msg('overview.apply_all', 'Use {channel} for all'),
  saved: msg('overview.saved', 'Order settings saved.'),
  failed: msg('overview.failed', '{channel}: {message}'),
  invalidDays: msg('overview.invalid_days', 'Enter a whole number of days.'),
  noChannels: msg('overview.no_channels', 'No channels yet'),
  noChannelsHelp: msg(
    'overview.no_channels_help',
    'These settings are kept per channel. Create your first channel to set them.',
  ),
  createChannel: msg('overview.create_channel', 'Create a channel'),
};
