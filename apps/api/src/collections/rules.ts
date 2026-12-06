import {
  categoryError,
  decodePublicId,
  type CollectionRuleField,
  type CollectionRuleInput,
  type CollectionRuleOperator,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { invalid, notFound } from '../attributes/support.js';
import { resolveChannel } from '../products/list-sql.js';

// F08 §8.7 the rule language: validation of the API input and the normalized form that is stored
// (`collection_rule`) and compiled (`rule-sql.ts`). Ids inside `value` are raw uuids; the presenter
// puts the prefixes back.

export type NormalizedRule = {
  field: CollectionRuleField;
  operator: CollectionRuleOperator;
  attribute_id: string | null;
  channel_id: string | null;
  value: Record<string, unknown> | null;
  is_negated: boolean;
};

type Kind =
  | 'ids'
  | 'values'
  | 'category'
  | 'text'
  | 'date'
  | 'number'
  | 'int'
  | 'bool'
  | 'money'
  | 'metadata'
  | 'none';

type FieldSpec = {
  channelDependent: boolean;
  operators: readonly CollectionRuleOperator[];
  kind: Kind;
  /** `ids` fields: the entity the ids point at. */
  entity?: 'product_type' | 'brand' | 'tag' | 'collection' | 'category';
  /** Not evaluable yet (the module it needs is not built). */
  unavailable?: string;
};

export const RULE_FIELD_SPECS: Record<CollectionRuleField, FieldSpec> = {
  product_type: {
    channelDependent: false,
    operators: ['in', 'not_in'],
    kind: 'ids',
    entity: 'product_type',
  },
  product_kind: { channelDependent: false, operators: ['in', 'not_in'], kind: 'values' },
  category: {
    channelDependent: false,
    operators: ['in', 'not_in'],
    kind: 'category',
    entity: 'category',
  },
  primary_category: {
    channelDependent: false,
    operators: ['in', 'not_in'],
    kind: 'category',
    entity: 'category',
  },
  brand: {
    channelDependent: false,
    operators: ['in', 'not_in', 'is_set', 'is_not_set'],
    kind: 'ids',
    entity: 'brand',
  },
  tag: {
    channelDependent: false,
    operators: ['in', 'all_of', 'not_in'],
    kind: 'ids',
    entity: 'tag',
  },
  collection: {
    channelDependent: false,
    operators: ['in', 'not_in'],
    kind: 'ids',
    entity: 'collection',
  },
  // F06.6 (the assignment of attribute values to products) is not built yet.
  attribute: {
    channelDependent: false,
    operators: [],
    kind: 'none',
    unavailable: 'attribute_rules_unavailable',
  },
  name: { channelDependent: false, operators: ['contains', 'starts_with', 'eq'], kind: 'text' },
  sku: { channelDependent: false, operators: ['starts_with', 'eq', 'contains'], kind: 'text' },
  created_at: {
    channelDependent: false,
    operators: ['gte', 'lte', 'between', 'within_last_days', 'older_than_days'],
    kind: 'date',
  },
  rating: { channelDependent: false, operators: ['gte', 'lte', 'between'], kind: 'number' },
  review_count: { channelDependent: false, operators: ['gte'], kind: 'int' },
  metadata: {
    channelDependent: false,
    operators: ['eq', 'is_set', 'is_not_set'],
    kind: 'metadata',
  },
  variant_count: { channelDependent: false, operators: ['gte', 'lte'], kind: 'int' },
  price: { channelDependent: true, operators: ['gte', 'lte', 'between'], kind: 'money' },
  on_sale: { channelDependent: true, operators: ['eq'], kind: 'bool' },
  discount_percent: { channelDependent: true, operators: ['gte'], kind: 'number' },
  // F10 (availability) is not built yet.
  in_stock: {
    channelDependent: true,
    operators: [],
    kind: 'none',
    unavailable: 'in_stock_unavailable',
  },
  published_in_channel: { channelDependent: true, operators: ['eq'], kind: 'bool' },
};

export const ID_PREFIX: Record<NonNullable<FieldSpec['entity']>, string> = {
  product_type: 'pty',
  brand: 'brd',
  tag: 'tag',
  collection: 'col',
  category: 'cat',
};
const TABLE: Record<NonNullable<FieldSpec['entity']>, string> = {
  product_type: 'product_type',
  brand: 'brand',
  tag: 'tag',
  collection: 'collection',
  category: 'category',
};
const PRODUCT_KINDS = ['standard', 'gift_card', 'bundle', 'digital', 'service'];
export const MAX_RULE_IDS = 500;
/** Operators whose result changes with time without any product change (§8.7.4). */
const TIME_OPERATORS = new Set<CollectionRuleOperator>([
  'within_last_days',
  'within_next_days',
  'older_than_days',
]);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

const bad = (index: number, reason: string, field = 'value') =>
  categoryError('INVALID_RULE', `rules[${String(index)}].${field}`, { rule_index: index, reason });

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** A decimal string or number as a finite number in `[min, max]`. */
function numberOf(
  value: unknown,
  index: number,
  field: string,
  min: number,
  max: number,
  integer = false,
): string {
  const text =
    typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw bad(index, 'invalid_number', field);
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(index, 'out_of_range', field);
  if (integer && !Number.isInteger(n)) throw bad(index, 'not_an_integer', field);
  return text;
}

/** `value.ids` of an entity: every id must exist in the environment (NOT_FOUND `rules[i].value.ids[j]`). */
async function resolveIds(
  environmentId: string,
  entity: NonNullable<FieldSpec['entity']>,
  refs: unknown,
  index: number,
): Promise<string[]> {
  if (!Array.isArray(refs) || refs.length === 0) throw bad(index, 'ids_required', 'value.ids');
  if (refs.length > MAX_RULE_IDS) throw bad(index, 'too_many_ids', 'value.ids');
  const out: string[] = [];
  const table = sql.raw(TABLE[entity]);
  for (const [position, ref] of refs.entries()) {
    const field = `rules[${String(index)}].value.ids[${String(position)}]`;
    if (typeof ref !== 'string') throw invalid(field, 'invalid_reference');
    let rows;
    if (ref.startsWith('slug:')) {
      rows = await db.execute<{ id: string }>(
        sql`select id from ${table} where environment_id = ${environmentId} and slug = ${ref.slice(5)} limit 1`,
      );
    } else {
      const raw = decodePublicId(ID_PREFIX[entity], ref);
      if (raw === undefined) throw notFound(field);
      rows = await db.execute<{ id: string }>(
        sql`select id from ${table} where environment_id = ${environmentId} and id = ${raw} limit 1`,
      );
    }
    const id = rows.rows[0]?.id;
    if (id === undefined) throw notFound(field);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export type RuleContext = {
  environmentId: string;
  scope: 'global' | 'per_channel';
  /** The collection being edited, so a rule cannot name itself. */
  collectionId?: string | undefined;
};

/** Validates one rule of the API input and returns the stored form. */
export async function normalizeRule(
  input: CollectionRuleInput,
  index: number,
  context: RuleContext,
): Promise<NormalizedRule> {
  const spec = RULE_FIELD_SPECS[input.field];
  if (spec.unavailable !== undefined) throw bad(index, spec.unavailable, 'field');
  if (!spec.operators.includes(input.operator))
    throw bad(index, 'operator_not_allowed', 'operator');
  if (input.attribute !== undefined) throw bad(index, 'attribute_not_allowed', 'attribute');

  // BR-F08-32: channel-dependent fields name a channel in a global collection and none in a per_channel one.
  let channelId: string | null = null;
  let channelCurrency: string | null = null;
  if (spec.channelDependent) {
    if (context.scope === 'global') {
      if (input.channel === undefined) {
        throw invalid(`rules[${String(index)}].channel`, 'channel_required');
      }
      const resolved = await resolveChannel(
        context.environmentId,
        input.channel,
        `rules[${String(index)}].channel`,
      );
      channelId = resolved.id;
      channelCurrency = resolved.currency;
    } else if (input.channel !== undefined) {
      throw invalid(`rules[${String(index)}].channel`, 'channel_not_allowed');
    }
  } else if (input.channel !== undefined) {
    throw invalid(`rules[${String(index)}].channel`, 'channel_not_allowed');
  }

  const raw = asRecord(input.value);
  let value: Record<string, unknown> | null = null;
  const isSetOperator = input.operator === 'is_set' || input.operator === 'is_not_set';
  switch (spec.kind) {
    case 'ids': {
      if (isSetOperator) {
        value = null;
        break;
      }
      const entity = spec.entity as NonNullable<FieldSpec['entity']>;
      const ids = await resolveIds(context.environmentId, entity, raw?.['ids'], index);
      if (entity === 'collection') {
        if (context.collectionId !== undefined && ids.includes(context.collectionId)) {
          throw invalid(`rules[${String(index)}].value.ids`, 'collection_references_itself');
        }
        const kinds = await db.execute<{ id: string; kind: string }>(sql`
          select id, kind from collection where environment_id = ${context.environmentId}
            and id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`);
        if (kinds.rows.some((row) => row.kind !== 'manual')) {
          throw invalid(`rules[${String(index)}].value.ids`, 'only_manual_collections');
        }
      }
      value = { ids };
      break;
    }
    case 'category': {
      const ids = await resolveIds(context.environmentId, 'category', raw?.['ids'], index);
      value = {
        ids,
        include_descendants: raw?.['include_descendants'] === false ? false : true,
      };
      break;
    }
    case 'values': {
      const values = raw?.['values'];
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.some((v) => typeof v !== 'string' || !PRODUCT_KINDS.includes(v))
      ) {
        throw bad(index, 'invalid_values', 'value.values');
      }
      value = { values: [...new Set(values as string[])] };
      break;
    }
    case 'text': {
      const text = raw?.['text'];
      if (typeof text !== 'string' || text.trim() === '' || text.length > 250)
        throw bad(index, 'text_required', 'value.text');
      value = { text: text.trim() };
      break;
    }
    case 'date': {
      if (input.operator === 'within_last_days' || input.operator === 'older_than_days') {
        value = { days: Number(numberOf(raw?.['days'], index, 'value.days', 1, 3650, true)) };
      } else if (input.operator === 'between') {
        const from = textOf(raw?.['from']);
        const to = textOf(raw?.['to']);
        if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)))
          throw bad(index, 'invalid_date');
        if (Date.parse(from) > Date.parse(to)) throw bad(index, 'from_after_to');
        value = { from, to };
      } else {
        const date = textOf(raw?.['date']);
        if (Number.isNaN(Date.parse(date))) throw bad(index, 'invalid_date', 'value.date');
        value = { date };
      }
      break;
    }
    case 'number':
    case 'int': {
      const integer = spec.kind === 'int';
      const max =
        input.field === 'rating' ? 5 : input.field === 'discount_percent' ? 100 : 1_000_000;
      if (input.operator === 'between') {
        const from = numberOf(raw?.['from'], index, 'value.from', 0, max, integer);
        const to = numberOf(raw?.['to'], index, 'value.to', 0, max, integer);
        if (Number(from) > Number(to)) throw bad(index, 'from_after_to');
        value = { from, to };
      } else {
        value = { number: numberOf(raw?.['number'], index, 'value.number', 0, max, integer) };
      }
      break;
    }
    case 'bool': {
      if (typeof raw?.['bool'] !== 'boolean') throw bad(index, 'bool_required', 'value.bool');
      value = { bool: raw['bool'] };
      break;
    }
    case 'money': {
      const currency = raw?.['currency'];
      if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))
        throw bad(index, 'currency_required', 'value.currency');
      if (channelCurrency !== null && channelCurrency !== currency) {
        throw invalid(`rules[${String(index)}].value.currency`, 'currency_mismatch');
      }
      if (input.operator === 'between') {
        const from = numberOf(raw?.['from'], index, 'value.from', 0, 1e12);
        const to = numberOf(raw?.['to'], index, 'value.to', 0, 1e12);
        if (Number(from) > Number(to)) throw bad(index, 'from_after_to');
        value = { from, to, currency };
      } else {
        value = { amount: numberOf(raw?.['amount'], index, 'value.amount', 0, 1e12), currency };
      }
      break;
    }
    case 'metadata': {
      const key = raw?.['key'];
      if (typeof key !== 'string' || key === '' || key.length > 100)
        throw bad(index, 'key_required', 'value.key');
      if (input.operator === 'eq') {
        if (typeof raw?.['value'] !== 'string') throw bad(index, 'value_required', 'value.value');
        value = { key, value: raw['value'] };
      } else value = { key };
      break;
    }
    case 'none':
      value = null;
  }
  return {
    field: input.field,
    operator: input.operator,
    attribute_id: null,
    channel_id: channelId,
    value,
    is_negated: input.is_negated ?? false,
  };
}

export async function normalizeRules(
  inputs: readonly CollectionRuleInput[],
  context: RuleContext,
): Promise<NormalizedRule[]> {
  const out: NormalizedRule[] = [];
  for (const [index, input] of inputs.entries())
    out.push(await normalizeRule(input, index, context));
  return out;
}

/** The distinct rule fields: the dependency index of incremental materialization (§5.5). */
export const ruleFieldsOf = (rules: readonly { field: string }[]): string[] =>
  [...new Set(rules.map((rule) => rule.field))].sort();

/** Time-dependent collections are re-run every night, and hourly for short windows (§8.7.4). */
export function timeDependence(
  rules: readonly { operator: string; value: Record<string, unknown> | null }[],
): { timeDependent: boolean; shortWindow: boolean } {
  let timeDependent = false;
  let shortWindow = false;
  for (const rule of rules) {
    if (!TIME_OPERATORS.has(rule.operator as CollectionRuleOperator)) continue;
    timeDependent = true;
    const days = Number(rule.value?.['days'] ?? 0);
    if (days > 0 && days <= 7) shortWindow = true;
  }
  return { timeDependent, shortWindow };
}

/** The ids a rule value names, per entity (for reference lookups and rewrites). */
export function entityOfField(field: string): NonNullable<FieldSpec['entity']> | undefined {
  return (RULE_FIELD_SPECS as Partial<Record<string, FieldSpec>>)[field]?.entity;
}
