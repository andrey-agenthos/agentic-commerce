// F19 §8.20 phrase catalog (03 R-31, slice F19.34). A phrase is one everyday sentence with a few
// slots; `compile` gives the strict rule that is stored and `match` finds the sentence again when
// the rule is read (BR-F19-158). A rule no phrase matches is a "custom rule": it is shown as such
// and kept unchanged (AC-F19-90).
//
// Every sentence takes its slots as `{<slot>}` placeholders, so each language puts them where its
// grammar needs them; `{<slot>_count}` only picks the plural form.
import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { z } from 'zod';
import {
  AudienceNodeSchema,
  type AudienceDefinition,
  type AudienceMoney,
  type AudienceNode,
} from './definition.js';

export type PhraseCategory = 'orders' | 'purchases' | 'customer' | 'email' | 'check';
/** `audience` sentences pick people; `check` sentences are also a "Check" step of an automation. */
export type PhraseUse = 'audience' | 'check';

export type PurchaseTarget = { kind: 'product' | 'variant' | 'category'; id: string };
export type Place = { field: 'city' | 'country'; value: string };

export type SlotDefinition =
  | { type: 'integer'; min: number; max: number; default: number }
  | { type: 'money' }
  | { type: 'purchase_target' }
  | { type: 'place' }
  | { type: 'language' }
  | { type: 'tag' }
  | { type: 'customer_group' };

export type SlotValue = number | string | AudienceMoney | PurchaseTarget | Place;
export type SlotValues = Readonly<Record<string, SlotValue>>;

const SLOT_SCHEMAS: Record<SlotDefinition['type'], (slot: SlotDefinition) => z.ZodType> = {
  integer: (slot) => {
    const { min, max } = slot as Extract<SlotDefinition, { type: 'integer' }>;
    return z.number().int().min(min).max(max);
  },
  money: () =>
    z.strictObject({
      amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
      currency: z.string().regex(/^[A-Z]{3}$/),
    }),
  purchase_target: () =>
    z.strictObject({
      kind: z.enum(['product', 'variant', 'category']),
      id: z.string().min(1).max(100),
    }),
  place: () =>
    z.strictObject({ field: z.enum(['city', 'country']), value: z.string().min(1).max(100) }),
  language: () => z.string().min(2).max(35),
  tag: () => z.string().min(1).max(64),
  customer_group: () => z.string().min(1).max(100),
};

export type Phrase = {
  readonly key: string;
  readonly category: PhraseCategory;
  readonly usable_in: readonly PhraseUse[];
  readonly message: MessageDescriptor;
  readonly slots: Readonly<Record<string, SlotDefinition>>;
  readonly compile: (values: SlotValues) => AudienceNode;
  /** The slot values of a rule this sentence writes, or null. */
  readonly match: (node: AudienceNode) => SlotValues | null;
};

type PhraseInput = Omit<Phrase, 'match' | 'compile'> & {
  readonly compile: (values: SlotValues) => AudienceNode;
  /** Reads candidate values from a rule of the right shape; `match` confirms them. */
  readonly read: (node: AudienceNode) => Record<string, unknown> | null;
};

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a).filter(([, value]) => value !== undefined);
  const right = Object.entries(b).filter(([, value]) => value !== undefined);
  return (
    left.length === right.length &&
    left.every(([key, value]) => same(value, (b as Record<string, unknown>)[key]))
  );
}

function definePhrase(input: PhraseInput): Phrase {
  const { read, ...phrase } = input;
  return {
    ...phrase,
    match(node) {
      const candidate = read(node);
      if (!candidate) return null;
      const values: Record<string, SlotValue> = {};
      for (const [name, slot] of Object.entries(phrase.slots)) {
        const parsed = SLOT_SCHEMAS[slot.type](slot).safeParse(candidate[name]);
        if (!parsed.success) return null;
        values[name] = parsed.data as SlotValue;
      }
      // A rule with anything more than the sentence says is not that sentence.
      return same(phrase.compile(values), node) ? values : null;
    },
  };
}

const days = (value: SlotValue | undefined) => ({ amount: value as number, unit: 'day' as const });
const DAYS_SLOT = { type: 'integer', min: 1, max: 730, default: 30 } as const;
const LONG_DAYS_SLOT = { type: 'integer', min: 1, max: 730, default: 90 } as const;

/** Reads `{amount, unit: 'day'}` out of a condition value. */
const dayCount = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? (value as { amount?: unknown }).amount : undefined;

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : undefined);

export const PHRASES: readonly Phrase[] = [
  definePhrase({
    key: 'orders.at_least',
    category: 'orders',
    usable_in: ['audience', 'check'],
    slots: { count: { type: 'integer', min: 1, max: 1000, default: 2 } },
    message: defineMessage({
      key: 'campaigns.phrase.orders_at_least',
      source: 'Has ordered at least {count} {count_count, plural, one {time} other {times}}',
      description:
        'Sentence that picks customers by how often they ordered. {count} is the number field, {count_count} only picks the plural form.',
      ui_element: 'message',
      placeholders: [
        { name: 'count', type: 'string', example: '2' },
        { name: 'count_count', type: 'plural', example: 2 },
      ],
    }),
    compile: ({ count }) => ({
      type: 'order_aggregate',
      metric: 'orders_count',
      operator: 'gte',
      value: count as number,
    }),
    read: (node) => (node.type === 'order_aggregate' ? { count: node.value } : null),
  }),
  definePhrase({
    key: 'orders.never',
    category: 'orders',
    usable_in: ['audience', 'check'],
    slots: {},
    message: defineMessage({
      key: 'campaigns.phrase.orders_never',
      source: 'Has never ordered',
      description: 'Sentence that picks customers without any order.',
      ui_element: 'message',
    }),
    compile: () => ({
      type: 'order_aggregate',
      metric: 'orders_count',
      operator: 'eq',
      value: 0,
    }),
    read: (node) => (node.type === 'order_aggregate' ? {} : null),
  }),
  definePhrase({
    key: 'orders.in_last',
    category: 'orders',
    usable_in: ['audience', 'check'],
    slots: { days: DAYS_SLOT },
    message: defineMessage({
      key: 'campaigns.phrase.orders_in_last',
      source: 'Ordered in the last {days} {days_count, plural, one {day} other {days}}',
      description:
        'Sentence that picks recent buyers. {days} is the number field, {days_count} only picks the plural form.',
      ui_element: 'message',
      placeholders: [
        { name: 'days', type: 'string', example: '30' },
        { name: 'days_count', type: 'plural', example: 30 },
      ],
    }),
    compile: ({ days: value }) => ({
      type: 'order_aggregate',
      metric: 'last_order_at',
      operator: 'within_last',
      value: days(value),
    }),
    read: (node) => (node.type === 'order_aggregate' ? { days: dayCount(node.value) } : null),
  }),
  definePhrase({
    key: 'orders.none_within',
    category: 'orders',
    usable_in: ['audience', 'check'],
    slots: { days: LONG_DAYS_SLOT },
    message: defineMessage({
      key: 'campaigns.phrase.orders_none_within',
      source:
        'Has ordered before, but not in the last {days} {days_count, plural, one {day} other {days}}',
      description:
        'Sentence that picks lapsed buyers: at least one order, none recently. {days} is the number field, {days_count} only picks the plural form.',
      ui_element: 'message',
      placeholders: [
        { name: 'days', type: 'string', example: '90' },
        { name: 'days_count', type: 'plural', example: 90 },
      ],
    }),
    compile: ({ days: value }) => ({
      type: 'group',
      op: 'and',
      conditions: [
        { type: 'order_aggregate', metric: 'orders_count', operator: 'gte', value: 1 },
        {
          type: 'order_aggregate',
          metric: 'days_since_last_order',
          operator: 'gte',
          value: value as number,
        },
      ],
    }),
    read: (node) => {
      if (node.type !== 'group') return null;
      const second = node.conditions[1];
      return second?.type === 'order_aggregate' ? { days: second.value } : null;
    },
  }),
  definePhrase({
    key: 'orders.spent_at_least',
    category: 'orders',
    usable_in: ['audience', 'check'],
    slots: { amount: { type: 'money' } },
    message: defineMessage({
      key: 'campaigns.phrase.orders_spent_at_least',
      source: 'Has spent at least {amount} in total',
      description:
        'Sentence that picks customers by total spend. {amount} is the amount field with its currency.',
      ui_element: 'message',
      placeholders: [{ name: 'amount', type: 'string', example: '500 KM' }],
    }),
    compile: ({ amount }) => ({
      type: 'order_aggregate',
      metric: 'total_spent',
      operator: 'gte',
      value: amount as AudienceMoney,
    }),
    read: (node) => (node.type === 'order_aggregate' ? { amount: node.value } : null),
  }),
  definePhrase({
    key: 'orders.first_order',
    category: 'check',
    usable_in: ['check'],
    slots: {},
    message: defineMessage({
      key: 'campaigns.phrase.orders_first_order',
      source: 'This is their first order',
      description: 'Sentence of a check step: the customer has exactly one order.',
      ui_element: 'message',
    }),
    compile: () => ({
      type: 'order_aggregate',
      metric: 'orders_count',
      operator: 'eq',
      value: 1,
    }),
    read: (node) => (node.type === 'order_aggregate' ? {} : null),
  }),
  definePhrase({
    key: 'purchases.bought',
    category: 'purchases',
    usable_in: ['audience', 'check'],
    slots: { target: { type: 'purchase_target' } },
    message: defineMessage({
      key: 'campaigns.phrase.purchases_bought',
      source: 'Has bought {target}',
      description:
        'Sentence that picks buyers of a product or category. {target} is the picker field.',
      ui_element: 'message',
      placeholders: [{ name: 'target', type: 'string', example: 'Running shoes' }],
    }),
    compile: ({ target }) => {
      const { kind, id } = target as PurchaseTarget;
      return {
        type: 'product_affinity',
        action: 'purchased',
        target: { kind, ids: [id], include_descendants: true },
      };
    },
    read: (node) =>
      node.type === 'product_affinity'
        ? { target: { kind: node.target.kind, id: first(node.target.ids) } }
        : null,
  }),
  definePhrase({
    key: 'purchases.never_bought',
    category: 'purchases',
    usable_in: ['audience', 'check'],
    slots: { target: { type: 'purchase_target' } },
    message: defineMessage({
      key: 'campaigns.phrase.purchases_never_bought',
      source: 'Has never bought {target}',
      description:
        'Sentence that picks customers who never bought a product or category. {target} is the picker field.',
      ui_element: 'message',
      placeholders: [{ name: 'target', type: 'string', example: 'Running shoes' }],
    }),
    compile: ({ target }) => {
      const { kind, id } = target as PurchaseTarget;
      return {
        type: 'product_affinity',
        action: 'purchased',
        target: { kind, ids: [id], include_descendants: true },
        count: { operator: 'eq', value: 0 },
      };
    },
    read: (node) =>
      node.type === 'product_affinity'
        ? { target: { kind: node.target.kind, id: first(node.target.ids) } }
        : null,
  }),
  definePhrase({
    key: 'customer.new_within',
    category: 'customer',
    usable_in: ['audience', 'check'],
    slots: { days: DAYS_SLOT },
    message: defineMessage({
      key: 'campaigns.phrase.customer_new_within',
      source: 'Became a customer in the last {days} {days_count, plural, one {day} other {days}}',
      description:
        'Sentence that picks new customers. {days} is the number field, {days_count} only picks the plural form.',
      ui_element: 'message',
      placeholders: [
        { name: 'days', type: 'string', example: '30' },
        { name: 'days_count', type: 'plural', example: 30 },
      ],
    }),
    compile: ({ days: value }) => ({
      type: 'attribute',
      attribute: 'customer.created_at',
      operator: 'within_last',
      value: days(value),
    }),
    read: (node) => (node.type === 'attribute' ? { days: dayCount(node.value) } : null),
  }),
  definePhrase({
    key: 'customer.lives_in',
    category: 'customer',
    usable_in: ['audience', 'check'],
    slots: { place: { type: 'place' } },
    message: defineMessage({
      key: 'campaigns.phrase.customer_lives_in',
      source: 'Lives in {place}',
      description: 'Sentence that picks customers by town or country. {place} is the place field.',
      ui_element: 'message',
      placeholders: [{ name: 'place', type: 'string', example: 'Banja Luka' }],
    }),
    compile: ({ place }) => {
      const { field, value } = place as Place;
      return {
        type: 'geography',
        source: 'default_shipping_address',
        field,
        operator: 'in',
        value: [value],
      };
    },
    read: (node) =>
      node.type === 'geography' ? { place: { field: node.field, value: first(node.value) } } : null,
  }),
  definePhrase({
    key: 'customer.language',
    category: 'customer',
    usable_in: ['audience', 'check'],
    slots: { language: { type: 'language' } },
    message: defineMessage({
      key: 'campaigns.phrase.customer_language',
      source: 'Uses the store in {language}',
      description:
        'Sentence that picks customers by the language they use. {language} is the language picker.',
      ui_element: 'message',
      placeholders: [{ name: 'language', type: 'string', example: 'Bosnian' }],
    }),
    compile: ({ language }) => ({
      type: 'attribute',
      attribute: 'customer.locale',
      operator: 'in',
      value: [language as string],
    }),
    read: (node) => (node.type === 'attribute' ? { language: first(node.value) } : null),
  }),
  definePhrase({
    key: 'customer.has_tag',
    category: 'customer',
    usable_in: ['audience', 'check'],
    slots: { tag: { type: 'tag' } },
    message: defineMessage({
      key: 'campaigns.phrase.customer_has_tag',
      source: 'Has the tag {tag}',
      description: 'Sentence that picks customers by a label staff gave them. {tag} is its field.',
      ui_element: 'message',
      placeholders: [{ name: 'tag', type: 'string', example: 'vip' }],
    }),
    compile: ({ tag }) => ({
      type: 'attribute',
      attribute: 'custom.tags',
      operator: 'contains_any',
      value: [tag as string],
    }),
    read: (node) => (node.type === 'attribute' ? { tag: first(node.value) } : null),
  }),
  definePhrase({
    key: 'customer.in_group',
    category: 'customer',
    usable_in: ['audience', 'check'],
    slots: { group: { type: 'customer_group' } },
    message: defineMessage({
      key: 'campaigns.phrase.customer_in_group',
      source: 'Is in the customer group {group}',
      description:
        'Sentence that picks the members of a customer group. {group} is the group picker.',
      ui_element: 'message',
      placeholders: [{ name: 'group', type: 'string', example: 'Wholesale' }],
    }),
    compile: ({ group }) => ({
      type: 'customer_group',
      operator: 'in',
      value: [group as string],
    }),
    read: (node) => (node.type === 'customer_group' ? { group: first(node.value) } : null),
  }),
  definePhrase({
    key: 'email.clicked',
    category: 'email',
    usable_in: ['audience', 'check'],
    slots: { days: LONG_DAYS_SLOT },
    message: defineMessage({
      key: 'campaigns.phrase.email_clicked',
      source: 'Clicked an email in the last {days} {days_count, plural, one {day} other {days}}',
      description:
        'Sentence that picks customers who clicked a link in an email. {days} is the number field, {days_count} only picks the plural form.',
      ui_element: 'message',
      placeholders: [
        { name: 'days', type: 'string', example: '90' },
        { name: 'days_count', type: 'plural', example: 90 },
      ],
    }),
    compile: ({ days: value }) => ({
      type: 'message_activity',
      action: 'clicked',
      performed: true,
      source: { channel: 'email' },
      window: { type: 'relative', last: days(value) },
    }),
    read: (node) =>
      node.type === 'message_activity' && node.window.type === 'relative'
        ? { days: node.window.last.amount }
        : null,
  }),
  definePhrase({
    key: 'check.cart_value',
    category: 'check',
    usable_in: ['check'],
    slots: { amount: { type: 'money' } },
    message: defineMessage({
      key: 'campaigns.phrase.check_cart_value',
      source: 'Cart is worth at least {amount}',
      description:
        'Sentence of a check step about the cart that started the automation. {amount} is the amount field.',
      ui_element: 'message',
      placeholders: [{ name: 'amount', type: 'string', example: '100 KM' }],
    }),
    // A cart in another currency is not compared: 100 EUR is not "at least 100 KM".
    compile: ({ amount }) => {
      const money = amount as AudienceMoney;
      return {
        type: 'group',
        op: 'and',
        conditions: [
          { type: 'context', path: 'checkout.currency', operator: 'eq', value: money.currency },
          { type: 'context', path: 'checkout.total', operator: 'gte', value: money.amount },
        ],
      };
    },
    read: (node) => {
      if (node.type !== 'group') return null;
      const [currency, total] = node.conditions;
      return currency?.type === 'context' && total?.type === 'context'
        ? { amount: { amount: total.value, currency: currency.value } }
        : null;
    },
  }),
];

export const phraseByKey = (key: string): Phrase | undefined =>
  PHRASES.find((phrase) => phrase.key === key);

export const phrasesFor = (use: PhraseUse): Phrase[] =>
  PHRASES.filter((phrase) => phrase.usable_in.includes(use));

/** The sentence and slot values of one stored rule; null for a custom rule (AC-F19-90). */
export function describeNode(
  node: AudienceNode,
  use: PhraseUse = 'audience',
): { phrase: Phrase; values: SlotValues } | null {
  for (const phrase of phrasesFor(use)) {
    const values = phrase.match(node);
    if (values) return { phrase, values };
  }
  return null;
}

/** One line of the audience builder: a sentence, or a rule made outside this screen. */
export type AudienceRow =
  { kind: 'phrase'; phrase: string; values: SlotValues } | { kind: 'custom'; node: AudienceNode };

export function readAudience(definition: AudienceDefinition): {
  match: 'all' | 'any';
  rows: AudienceRow[];
} {
  return {
    match: definition.root.op === 'and' ? 'all' : 'any',
    rows: definition.root.conditions.map((node) => {
      const found = describeNode(node);
      return found
        ? { kind: 'phrase', phrase: found.phrase.key, values: found.values }
        : { kind: 'custom', node };
    }),
  };
}

/** The definition of the builder's rows; custom rules are written back exactly as read. */
export function writeAudience(match: 'all' | 'any', rows: AudienceRow[]): AudienceDefinition {
  return {
    version: 1,
    root: {
      type: 'group',
      op: match === 'all' ? 'and' : 'or',
      conditions: rows.map((row) => {
        if (row.kind === 'custom') return row.node;
        const phrase = phraseByKey(row.phrase);
        if (!phrase) throw new Error(`Unknown phrase ${row.phrase}`);
        return AudienceNodeSchema.parse(phrase.compile(row.values));
      }),
    },
  };
}
