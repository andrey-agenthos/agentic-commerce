import { defineMessage } from '@commerce/messages';

// F13 §8.13 near-miss hint texts (F26 messages in the `storefront` namespace). A promotion's own
// `near_miss_template` (translated) replaces the default of its kind. Placeholders: `missing_amount`
// and `missing_quantity` (formatted), `reward` (the reward text below or the storefront label),
// `missing_groups` (`bundle_incomplete`: the labels of the groups the offer still needs).

export const DISCOUNT_HINT_MESSAGES = {
  subtotal_threshold: defineMessage({
    key: 'storefront.discount_hint.subtotal_threshold',
    source: 'Add {missing_amount} more to get {reward}.',
    description:
      'Near-miss hint in the cart (F13 §8.13): the shopper is close to a spend threshold. {missing_amount} is the money still missing, {reward} the reward, e.g. "20 zł off".',
    ui_element: 'message',
    placeholders: [
      { name: 'missing_amount', type: 'string', example: '30,00 zł' },
      { name: 'reward', type: 'string', example: '20,00 zł off' },
    ],
  }),
  quantity_threshold: defineMessage({
    key: 'storefront.discount_hint.quantity_threshold',
    source: 'Add {missing_quantity} more item(s) to get {reward}.',
    description:
      'Near-miss hint in the cart (F13 §8.13): the shopper is close to a quantity threshold. {missing_quantity} is the number of items still missing, {reward} the reward.',
    ui_element: 'message',
    placeholders: [
      { name: 'missing_quantity', type: 'string', example: '2' },
      { name: 'reward', type: 'string', example: '10 % off' },
    ],
  }),
  bundle_incomplete: defineMessage({
    key: 'storefront.discount_hint.bundle_incomplete',
    source: 'Add {missing_quantity} more item(s) to complete the offer and get {reward}.',
    description:
      'Near-miss hint in the cart (F13 §8.13): a bundle or buy-x-get-y offer needs more items for its next application. {missing_quantity} is the number of items still missing, {reward} the reward. A promotion template may also use {missing_groups}, the labels of the groups still missing.',
    ui_element: 'message',
    placeholders: [
      { name: 'missing_quantity', type: 'string', example: '1' },
      { name: 'reward', type: 'string', example: '5 % off' },
    ],
  }),
  reward_fixed: defineMessage({
    key: 'storefront.discount_hint.reward_fixed',
    source: '{amount} off',
    description:
      'The reward of a near-miss hint (F13 §8.13) when it is a fixed amount; {amount} is the formatted amount. Fills {reward} of the hint.',
    ui_element: 'label',
    max_length: 40,
    placeholders: [{ name: 'amount', type: 'string', example: '20,00 zł' }],
  }),
  reward_percentage: defineMessage({
    key: 'storefront.discount_hint.reward_percentage',
    source: '{percent} off',
    description:
      'The reward of a near-miss hint (F13 §8.13) when it is a percentage; {percent} is the formatted percentage. Fills {reward} of the hint.',
    ui_element: 'label',
    max_length: 40,
    placeholders: [{ name: 'percent', type: 'string', example: '10 %' }],
  }),
  reward_generic: defineMessage({
    key: 'storefront.discount_hint.reward_generic',
    source: 'the offer',
    description:
      'The reward of a near-miss hint (F13 §8.13) when it has no amount to show (a gift or a fixed price). Fills {reward} of the hint.',
    ui_element: 'label',
    max_length: 40,
  }),
} as const;

/** Fills `{name}` and the template's `{{name}}` placeholders. */
export function fillHint(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{?\s*([a-z_]+)\s*\}?\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? (params[name] as string) : whole,
  );
}

/** `discount.explain_checkout` sentences (F13.11), API messages read by support and agents. */
export const DISCOUNT_EXPLAIN_MESSAGES = {
  applied: defineMessage({
    key: 'errors.discount_explain.applied',
    source: '{name} applied: {amount} off.',
    description:
      'Support explanation of a checkout (discount_explain_checkout): a promotion or code that applied. {name} is its name, {amount} the formatted discount.',
    ui_element: 'message',
    placeholders: [
      { name: 'name', type: 'string', example: 'Winter sale' },
      { name: 'amount', type: 'string', example: '20,00 KM' },
    ],
  }),
  not_applied: defineMessage({
    key: 'errors.discount_explain.not_applied',
    source: '{name} did not apply ({reasons}).',
    description:
      'Support explanation of a checkout (discount_explain_checkout): a promotion or code that did not apply. {name} is its name, {reasons} the engine reason codes, e.g. "PREDICATE_FALSE, CHANNEL_MISMATCH".',
    ui_element: 'message',
    placeholders: [
      { name: 'name', type: 'string', example: 'Winter sale' },
      { name: 'reasons', type: 'string', example: 'PREDICATE_FALSE' },
    ],
  }),
  code: defineMessage({
    key: 'errors.discount_explain.code',
    source: 'Code {code}: {message}',
    description:
      'Support explanation of a checkout (discount_explain_checkout): an attached code that is not applied, with the shopper-facing reason. {code} is the code, {message} the reason sentence.',
    ui_element: 'message',
    placeholders: [
      { name: 'code', type: 'string', example: 'WINTER20' },
      { name: 'message', type: 'string', example: 'Spend 30,00 KM more to use this code.' },
    ],
  }),
} as const;
