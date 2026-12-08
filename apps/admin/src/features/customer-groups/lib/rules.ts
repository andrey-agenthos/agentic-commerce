import type { GroupRules } from '@commerce/contracts';

// The rules editor of F14 §12.4: one row per top-level condition (field · operator · value). The
// value is typed as text and parsed per field kind; condition groups are kept but not edited here.

export type RuleField =
  | 'orders_count'
  | 'spent'
  | 'ltv'
  | 'aov'
  | 'returns_count'
  | 'first_order_at'
  | 'last_order_at'
  | 'created_at'
  | 'country'
  | 'country_area'
  | 'city'
  | 'postal_code_prefix'
  | 'email_domain'
  | 'tags'
  | 'has_vat_id'
  | 'is_email_confirmed'
  | 'is_guest_profile'
  | 'vat_id_status'
  | 'company_name'
  | 'locale'
  | 'signup_channel'
  | 'rfm_segment'
  | 'member_of_group';

type Kind = 'count' | 'amount' | 'money' | 'date' | 'list' | 'place' | 'tags' | 'flag' | 'text';

const KIND: Record<RuleField, Kind> = {
  orders_count: 'count',
  returns_count: 'count',
  ltv: 'amount',
  aov: 'amount',
  spent: 'money',
  first_order_at: 'date',
  last_order_at: 'date',
  created_at: 'date',
  country: 'list',
  email_domain: 'list',
  locale: 'list',
  signup_channel: 'list',
  rfm_segment: 'list',
  member_of_group: 'list',
  vat_id_status: 'list',
  country_area: 'place',
  city: 'place',
  postal_code_prefix: 'place',
  tags: 'tags',
  has_vat_id: 'flag',
  is_email_confirmed: 'flag',
  is_guest_profile: 'flag',
  company_name: 'text',
};

export const RULE_FIELDS = Object.keys(KIND) as RuleField[];

const OPS: Record<Kind, readonly string[]> = {
  count: ['gte', 'gt', 'lte', 'lt', 'eq', 'neq', 'between'],
  amount: ['gte', 'gt', 'lte', 'lt', 'between'],
  money: ['gte', 'gt', 'lte', 'lt', 'between'],
  date: ['within_last_days', 'not_within_last_days', 'before', 'after', 'is_null', 'is_not_null'],
  list: ['in', 'not_in'],
  place: ['in', 'not_in', 'starts_with'],
  tags: ['contains_any', 'contains_all', 'contains_none'],
  flag: ['eq'],
  text: ['contains', 'is_null', 'is_not_null'],
};

export const opsOf = (field: RuleField): readonly string[] =>
  KIND[field] === 'list' && field === 'vat_id_status' ? ['in'] : OPS[KIND[field]];

export const isFlag = (field: RuleField) => KIND[field] === 'flag';
export const needsValue = (op: string) => op !== 'is_null' && op !== 'is_not_null';

export type RuleRow = { field: RuleField; op: string; value: string };

const items = (text: string) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

/** The API value of a row; the server validates it (INVALID_RULE names the row). */
export function valueOf(row: RuleRow): unknown {
  if (!needsValue(row.op)) return undefined;
  const kind = KIND[row.field];
  const number = (text: string) => (kind === 'count' ? Number(text) : text);
  switch (kind) {
    case 'count':
    case 'amount': {
      if (row.op === 'between') return items(row.value).map(number);
      return number(row.value.trim());
    }
    case 'money': {
      const [amount = '', currency = ''] = row.value.trim().split(/\s+/);
      const range = items(amount);
      return {
        amount: row.op === 'between' ? range : amount,
        currency: currency.toUpperCase(),
      };
    }
    case 'date':
      return row.op.endsWith('_days') ? Number(row.value.trim()) : row.value.trim();
    case 'flag':
      return row.value === 'true';
    case 'text':
      return row.value.trim();
    case 'place':
      return row.op === 'starts_with' ? row.value.trim() : items(row.value);
    case 'list':
      return items(row.value).map((item) => (row.field === 'country' ? item.toUpperCase() : item));
    case 'tags':
      return items(row.value);
  }
}

/** The text of a stored value, for editing. */
function textOf(field: RuleField, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (KIND[field] === 'money' && typeof value === 'object' && !Array.isArray(value)) {
    const money = value as { amount?: unknown; currency?: unknown };
    const scalar = (item: unknown) =>
      typeof item === 'string' || typeof item === 'number' ? String(item) : '';
    const amount = Array.isArray(money.amount)
      ? money.amount.map(scalar).join(', ')
      : scalar(money.amount);
    return `${amount} ${scalar(money.currency)}`.trim();
  }
  const scalar = (item: unknown) =>
    typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
      ? String(item)
      : '';
  if (Array.isArray(value)) return value.map(scalar).join(', ');
  return scalar(value);
}

export function rowsOf(rules: GroupRules | null): { rows: RuleRow[]; nested: boolean } {
  if (!rules) return { rows: [], nested: false };
  const rows: RuleRow[] = [];
  let nested = false;
  for (const entry of rules.conditions) {
    if ('group' in entry) {
      nested = true;
      continue;
    }
    if (!(entry.field in KIND)) {
      nested = true;
      continue;
    }
    const field = entry.field as RuleField;
    rows.push({ field, op: entry.op, value: textOf(field, entry.value) });
  }
  return { rows, nested };
}

export function rulesOf(match: 'all' | 'any', rows: readonly RuleRow[]): GroupRules {
  return {
    match,
    conditions: rows.map((row) => {
      const value = valueOf(row);
      return value === undefined
        ? { field: row.field, op: row.op }
        : { field: row.field, op: row.op, value };
    }),
  };
}
