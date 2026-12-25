import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) =>
  defineMessage({ key: `merch.bundle_offer.${key}`, source });

/** F11 §12.5 "Create bundle offer from relations" wizard (F11.15). */
export const bundleOfferMessages = {
  open: m('open', 'Create bundle offer'),
  title: m('title', 'Create bundle offer from relations'),
  stepOf: m('step_of', 'Step {step} of {count}: {name}'),
  step: {
    anchor: m('step.anchor', 'Anchor'),
    partners: m('step.partners', 'Partners'),
    reward: m('step.reward', 'Reward'),
    storefront: m('step.storefront', 'Storefront'),
    review: m('step.review', 'Review'),
  },
  back: m('back', 'Back'),
  next: m('next', 'Next'),
  anchorProduct: m('anchor.product', 'This product ({name})'),
  anchorCategory: m('anchor.category', 'Every product in its category'),
  anchorAny: {
    product: m('anchor.any_product', 'One product'),
    category: m('anchor.any_category', 'Every product in a category'),
    collection: m('anchor.any_collection', 'Every product in a collection'),
  },
  anchorPick: {
    product: m('anchor.pick_product', 'Product'),
    category: m('anchor.pick_category', 'Category'),
    collection: m('anchor.pick_collection', 'Collection'),
  },
  anchorNoCategory: m('anchor.no_category', 'The product has no primary category.'),
  anchorLabel: m('anchor.label', 'Name of the anchor group'),
  matchCount: m(
    'anchor.match_count',
    '{count, plural, one {# product matches} other {# products match}}',
  ),
  partnersLoading: m('partners.loading', 'Loading related products…'),
  partnersEmpty: m(
    'partners.empty',
    'No complementary, accessory or frequently bought together relations yet. Add some first.',
  ),
  partnersHint: m(
    'partners.hint',
    'Choose up to {max} partner groups. Each group is one item of the bundle.',
  ),
  group: m('partners.group', 'Group {index}'),
  useGroup: m(
    'partners.use_group',
    'Use {group} · {count, plural, one {# relation} other {# relations}}',
  ),
  wholeCategory: m('partners.whole_category', 'Use the whole category'),
  onlyProducts: m('partners.only_products', 'Only these products'),
  groupLabel: m('partners.group_label', 'Group name'),
  evidence: m('partners.evidence', 'Attach rate {rate} · lift {lift} · {orders} orders'),
  tooManyGroups: m('partners.too_many', 'A bundle offer has at most {max} partner groups.'),
  needsLabel: m('partners.needs_label', 'Name every group that uses a whole category.'),
  rewardKind: {
    percent_all: m('reward.percent_all', 'Percent off all items'),
    percent_partner: m('reward.percent_partner', 'Percent off the partner items'),
    fixed_price: m('reward.fixed_price', 'Fixed bundle price'),
  },
  percent: m('reward.percent', 'Percent'),
  price: m('reward.price', 'Bundle price'),
  channel: m('reward.channel', 'Channel'),
  preview: m('reward.preview', 'Preview'),
  previewEmpty: m('reward.preview_empty', 'No combination has a price in this channel.'),
  columns: {
    items: m('reward.columns.items', 'Items'),
    itemsTotal: m('reward.columns.items_total', 'Items total'),
    discount: m('reward.columns.discount', 'Discount'),
    total: m('reward.columns.total', 'Total'),
  },
  warning: {
    no_price: m('reward.warning.no_price', 'No price in the channel'),
    no_discount: m('reward.warning.no_discount', 'No discount'),
  },
  storefrontLabel: m('storefront.label', 'Storefront label'),
  storefrontLabelHint: m('storefront.label_hint', 'For example "Buy together and save 5 %".'),
  placements: m('storefront.placements', 'Show on'),
  placement: {
    pdp_bundle_offer: m('storefront.placement.pdp_bundle_offer', 'Product page bundle offer'),
    pdp_fbt: m('storefront.placement.pdp_fbt', 'Frequently bought together'),
    cart_fbt: m('storefront.placement.cart_fbt', 'Cart: frequently bought together'),
  },
  channels: m('storefront.channels', 'Channels'),
  channelsHint: m('storefront.channels_hint', 'None checked: every channel.'),
  combines: m('storefront.combines', 'Also on items already on sale'),
  name: m('review.name', 'Promotion name'),
  summary: m(
    'review.summary',
    '{anchor} with {groups, plural, one {# partner group} other {# partner groups}}',
  ),
  starts: m('review.starts', 'Starts'),
  ends: m('review.ends', 'Ends'),
  perOrder: m('review.per_order', 'Most times in one order'),
  budget: m('review.budget', 'Budget for {channel} ({currency})'),
  limitsHint: m(
    'review.limits_hint',
    'Leave empty what you do not need: starts on activation, no end, no limit. The offer stops when its budget is spent.',
  ),
  datesWrong: m('review.dates_wrong', 'The end must be after the start.'),
  limitsWrong: m(
    'review.limits_wrong',
    'Use a whole number for the times in one order and an amount above zero for the budget.',
  ),
  saveDraft: m('review.save_draft', 'Save as draft'),
  activate: m('review.activate', 'Activate'),
  needsDiscounts: m(
    'review.needs_discounts',
    'Creating the promotion needs the discounts:write permission.',
  ),
  created: m('review.created', 'Bundle offer {name} created'),
  failed: m('failed', 'The bundle offer could not be created.'),
} as const;
