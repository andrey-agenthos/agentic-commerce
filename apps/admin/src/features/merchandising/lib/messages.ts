import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `merch.${key}`, source });

/** F11 §12.1 related products (F11.3), on its own page until the product page takes the card. */
export const merchandisingMessages = {
  relations: {
    title: m('relations.title', 'Related products'),
    product: m('relations.product', 'Product'),
    pickProduct: m(
      'relations.pick_product',
      'Choose a product to see and edit the products shown with it.',
    ),
    emptyTitle: m('relations.empty.title', 'No related products yet'),
    emptyBody: m(
      'relations.empty.body',
      'Complements are items customers buy together with this product, like a tie for a suit.',
    ),
    add: m('relations.add', 'Add'),
    addManually: m('relations.add_manually', 'Add manually'),
    addTitle: m('relations.add.title', 'Add related products'),
    targets: m('relations.add.targets', 'Products'),
    type: m('relations.add.type', 'Relation type'),
    reverse: m('relations.add.reverse', 'Create the reverse link too'),
    reverseDirectional: m(
      'relations.add.reverse_directional',
      'Only complementary and alternative products are linked both ways.',
    ),
    added: m(
      'relations.add.done',
      '{count, plural, one {# relation added} other {# relations added}}',
    ),
    itemFailed: m('relations.add.item_failed', '{name}: {message}'),
    self: m('relations.add.self', "A product can't be related to itself"),
    count: m('relations.count', '{count}'),
    suggested: m('relations.suggested', 'Suggested'),
    pinned: m('relations.pinned', 'Pinned'),
    pin: m('relations.pin', 'Pin {name}'),
    moveUp: m('relations.move_up', 'Move {name} up'),
    moveDown: m('relations.move_down', 'Move {name} down'),
    remove: m('relations.remove', 'Remove'),
    removeAutomated: m('relations.remove_automated', "Remove & don't suggest again"),
    removeTitle: m('relations.remove.title', 'Remove {name}?'),
    removeBody: m(
      'relations.remove.body',
      'It will no longer be shown with this product. A link created both ways is removed on both products.',
    ),
    approve: m('relations.approve', 'Approve'),
    approveAll: m('relations.approve_all', 'Approve all in section'),
    reject: m('relations.reject', 'Reject'),
    rejectTitle: m('relations.reject.title', 'Reject {name}?'),
    rejectReason: m('relations.reject.reason', 'Reason'),
    variant: m('relations.variant', 'Variant {id}'),
    failed: m('relations.failed', 'The change could not be saved.'),
    conflict: m(
      'relations.conflict',
      'This product is linked to {name} both as a complement and as an alternative.',
    ),
    typeLabel: {
      complementary: m('relations.type.complementary', 'Complementary'),
      frequently_bought_together: m(
        'relations.type.frequently_bought_together',
        'Frequently bought together',
      ),
      accessory: m('relations.type.accessory', 'Accessories'),
      add_on: m('relations.type.add_on', 'Add-ons'),
      spare_part: m('relations.type.spare_part', 'Spare parts'),
      upsell: m('relations.type.upsell', 'Upsell'),
      alternative: m('relations.type.alternative', 'Alternatives'),
      replacement: m('relations.type.replacement', 'Replacement'),
      cross_sell: m('relations.type.cross_sell', 'Cross-sell'),
    },
    originLabel: {
      manual: m('relations.origin.manual', 'Manual'),
      import: m('relations.origin.import', 'Import'),
      api: m('relations.origin.api', 'API'),
      rule: m('relations.origin.rule', 'Rule'),
      copurchase: m('relations.origin.copurchase', 'Co-purchase'),
      coview: m('relations.origin.coview', 'Co-view'),
      embedding_similarity: m('relations.origin.embedding_similarity', 'Similar products'),
      llm: m('relations.origin.llm', 'AI'),
      inverse: m('relations.origin.inverse', 'Inverse'),
    },
    rejectionLabel: {
      not_complementary: m('relations.rejection.not_complementary', 'Not a complement'),
      wrong_style: m('relations.rejection.wrong_style', 'Wrong style'),
      wrong_size_or_fit: m('relations.rejection.wrong_size_or_fit', 'Wrong size or fit'),
      out_of_range_price: m('relations.rejection.out_of_range_price', 'Price out of range'),
      substitute_not_complement: m(
        'relations.rejection.substitute_not_complement',
        'A substitute, not a complement',
      ),
      low_quality: m('relations.rejection.low_quality', 'Low quality'),
      other: m('relations.rejection.other', 'Other'),
    },
  },
} as const;
