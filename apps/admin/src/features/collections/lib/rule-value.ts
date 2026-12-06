import type { CollectionRuleField, CollectionRuleOperator } from '@commerce/contracts';

type Value = Record<string, unknown> | null;

const ID_FIELDS: readonly CollectionRuleField[] = [
  'product_type',
  'category',
  'primary_category',
  'brand',
  'tag',
  'collection',
];
const NUMBER_FIELDS: readonly CollectionRuleField[] = [
  'rating',
  'review_count',
  'variant_count',
  'discount_percent',
];
const NO_VALUE: readonly CollectionRuleOperator[] = ['is_set', 'is_not_set'];
const DAY_OPERATORS: readonly CollectionRuleOperator[] = [
  'within_last_days',
  'within_next_days',
  'older_than_days',
];

const list = (text: string): string[] =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

const range = (text: string): [string, string] => {
  const [from = '', to = ''] = text.split('..').map((part) => part.trim());
  return [from, to];
};

/** Turns what the merchant typed into the `value` object the operation expects (F08 §6). */
export function encodeRuleValue(
  field: CollectionRuleField,
  operator: CollectionRuleOperator,
  text: string,
): Value {
  const input = text.trim();
  if (NO_VALUE.includes(operator)) return null;
  if (ID_FIELDS.includes(field)) return { ids: list(input) };
  if (field === 'product_kind') return { values: list(input) };
  if (field === 'name' || field === 'sku') return { text: input };
  if (field === 'on_sale' || field === 'published_in_channel') return { bool: input !== 'false' };
  if (field === 'metadata') {
    const [key = '', ...rest] = input.split('=');
    return rest.length === 0
      ? { key: key.trim() }
      : { key: key.trim(), value: rest.join('=').trim() };
  }
  if (field === 'created_at') {
    if (DAY_OPERATORS.includes(operator)) return { days: Number(input) };
    if (operator === 'between') {
      const [from, to] = range(input);
      return { from, to };
    }
    return { date: input };
  }
  if (field === 'price') {
    const [amountPart = '', currency = ''] = input.split(/\s+/);
    if (operator === 'between') {
      const [from, to] = range(amountPart);
      return { from, to, currency };
    }
    return { amount: amountPart, currency };
  }
  if (NUMBER_FIELDS.includes(field)) {
    if (operator === 'between') {
      const [from, to] = range(input);
      return { from: Number(from), to: Number(to) };
    }
    return { number: Number(input) };
  }
  return { text: input };
}

/** The inverse of `encodeRuleValue`, for showing a stored rule in its field. */
export function decodeRuleValue(
  field: CollectionRuleField,
  operator: CollectionRuleOperator,
  value: Value | undefined,
): string {
  if (value === null || value === undefined) return '';
  const at = (key: string): string => {
    const found = value[key];
    return typeof found === 'string' || typeof found === 'number' ? String(found) : '';
  };
  if (Array.isArray(value.ids)) return value.ids.map(String).join(', ');
  if (Array.isArray(value.values)) return value.values.map(String).join(', ');
  if (field === 'on_sale' || field === 'published_in_channel')
    return value.bool === false ? 'false' : 'true';
  if (field === 'metadata')
    return value.value === undefined ? at('key') : `${at('key')}=${at('value')}`;
  if (field === 'price') {
    const amount = operator === 'between' ? `${at('from')}..${at('to')}` : at('amount');
    return `${amount} ${at('currency')}`.trim();
  }
  if (value.days !== undefined) return at('days');
  if (value.date !== undefined) return at('date');
  if (value.from !== undefined) return `${at('from')}..${at('to')}`;
  if (value.number !== undefined) return at('number');
  return at('text');
}
