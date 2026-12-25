import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) =>
  defineMessage({ key: `discounts.promotions.${key}`, source });
const s = (key: string, source: string) =>
  defineMessage({ key: `discounts.settings.${key}`, source });

export const discountsMessages = {
  title: m('list.title', 'Promotions'),
  resource: m('list.resource', 'Promotions'),
  count: m('list.count', '{count} promotions'),
  create: m('list.create', 'Create promotion'),
  createTitle: m('create.title', 'New promotion'),
  emptyTitle: m('empty.title', 'No promotions yet'),
  emptyBody: m(
    'empty.body',
    'Promotions discount products, orders or shipping automatically, on a schedule you choose.',
  ),
  columns: {
    name: m('column.name', 'Name'),
    type: m('column.type', 'Type'),
    status: m('column.status', 'Status'),
    priority: m('column.priority', 'Priority'),
    startsAt: m('column.starts_at', 'Starts'),
    endsAt: m('column.ends_at', 'Ends'),
    redemptions: m('column.redemptions', 'Redemptions'),
  },
  filters: {
    name: m('filter.name', 'Name'),
    status: m('filter.status', 'Status'),
    type: m('filter.type', 'Type'),
  },
  statuses: {
    draft: m('status.draft', 'Draft'),
    scheduled: m('status.scheduled', 'Scheduled'),
    active: m('status.active', 'Active'),
    paused: m('status.paused', 'Paused'),
    ended: m('status.ended', 'Ended'),
    archived: m('status.archived', 'Archived'),
  },
  types: {
    catalogue: m('type.catalogue', 'Catalogue discount'),
    order: m('type.order', 'Order discount'),
    shipping: m('type.shipping', 'Free or discounted shipping'),
    tiered: m('type.tiered', 'Spend or quantity tiers'),
    buy_x_get_y: m('type.buy_x_get_y', 'Buy X get Y'),
    bundle: m('type.bundle', 'Bundle offer'),
  },
  bulk: {
    pause: m('bulk.pause', 'Pause'),
    end: m('bulk.end', 'End now'),
    archive: m('bulk.archive', 'Archive'),
    delete: m('bulk.delete', 'Delete'),
  },
  form: {
    name: m('form.name', 'Name'),
    nameRequired: m('form.name_required', 'Enter a name'),
    type: m('form.type', 'Type'),
    priority: m('form.priority', 'Priority (higher runs first)'),
    startsAt: m('form.starts_at', 'Starts at (ISO date and time)'),
    endsAt: m('form.ends_at', 'Ends at (ISO date and time)'),
    externalReference: m('form.external_reference', 'External reference'),
    storefrontLabel: m('form.storefront_label', 'Storefront label'),
    showOnStorefront: m('form.show_on_storefront', 'Show on the storefront'),
    save: m('form.save', 'Save'),
    saving: m('form.saving', 'Saving…'),
    failed: m('form.failed', 'The promotion could not be saved.'),
  },
  detail: {
    since: m('detail.since', 'Created {date}'),
    managedByLoyalty: m(
      'detail.managed_by_loyalty',
      'Managed by Loyalty: the free shipping benefit of a loyalty tier. Change it on the tier.',
    ),
    activate: m('detail.activate', 'Activate'),
    unschedule: m('detail.unschedule', 'Back to draft'),
    pause: m('detail.pause', 'Pause'),
    resume: m('detail.resume', 'Resume'),
    end: m('detail.end', 'End now'),
    archive: m('detail.archive', 'Archive'),
    unarchive: m('detail.unarchive', 'Restore'),
    duplicate: m('detail.duplicate', 'Duplicate'),
    delete: m('detail.delete', 'Delete'),
    deleteTitle: m('detail.delete_title', 'Delete this promotion?'),
    deleteBody: m('detail.delete_body', 'A promotion without redemptions is removed for good.'),
    confirmDelete: m('detail.confirm_delete', 'Delete promotion'),
    endTitle: m('detail.end_title', 'End this promotion now?'),
    endBody: m('detail.end_body', 'Shoppers stop receiving the discount immediately.'),
    confirmEnd: m('detail.confirm_end', 'End promotion'),
    actionFailed: m('detail.action_failed', 'The action could not be completed.'),
    issues: m('detail.issues', 'Fix these before activating:'),
    issue: m('detail.issue', '{field}: {reason}'),
    redemptions: m('detail.redemptions', '{count} redemptions'),
  },
};

export const discountSettingsMessages = {
  title: s('page.title', 'Discounts'),
  sections: {
    codes: s('section.codes', 'Discount codes'),
    codesHelp: s('section.codes_help', 'How customers use discount codes at checkout.'),
    hints: s('section.hints', 'Hints in the cart'),
    hintsHelp: s(
      'section.hints_help',
      'Short messages such as “Add 12 € more to get free delivery”, shown when a customer is close to a discount.',
    ),
    prices: s('section.prices', 'Prices and gift cards'),
    pricesHelp: s('section.prices_help', 'What promotions apply to and how sale prices are shown.'),
  },
  maxCodes: s('field.max_codes', 'Codes per checkout'),
  maxCodesHelp: s('field.max_codes_help', 'How many codes one order can combine.'),
  reservationTtl: s('field.reservation_ttl', 'Hold a code during payment'),
  reservationTtlHelp: s(
    'field.reservation_ttl_help',
    'A code with limited uses stays reserved for a customer who is paying.',
  ),
  releaseOnCancel: s('field.release_on_cancel', 'Give the use back when an order is cancelled'),
  releaseOnCancelHelp: s(
    'field.release_on_cancel_help',
    'The code can then be used again by the same or another customer.',
  ),
  keepInactive: s('field.keep_inactive', 'Keep a code in the cart when it does not apply yet'),
  keepInactiveHelp: s(
    'field.keep_inactive_help',
    'It starts working as soon as the cart meets its conditions. Off removes the code.',
  ),
  nearMissGap: s('field.near_miss_gap', 'Show a hint when this close'),
  nearMissGapHelp: s(
    'field.near_miss_gap_help',
    'The missing part of the needed amount. With 20 %, a 100 € offer is hinted from 80 €.',
  ),
  nearMissHints: s('field.near_miss_hints', 'Most hints at once'),
  nearMissHintsHelp: s('field.near_miss_hints_help', '0 turns the hints off.'),
  priceCache: s('field.price_cache', 'Prepare sale prices for product lists'),
  priceCacheHelp: s(
    'field.price_cache_help',
    'Lists and search show discounted prices faster. New promotions can take a moment to appear.',
  ),
  giftCardsDiscountable: s('field.gift_cards_discountable', 'Allow discounts on gift cards'),
  giftCardsDiscountableHelp: s(
    'field.gift_cards_discountable_help',
    'Off means promotions and codes never lower the price of a gift card.',
  ),
  saved: s('action.saved', 'Settings saved.'),
  failed: s('action.failed', 'The settings could not be saved.'),
};
