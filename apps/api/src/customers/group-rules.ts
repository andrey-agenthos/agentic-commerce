import {
  GROUP_RULE_FIELDS,
  MAX_GROUP_RULE_CONDITIONS,
  categoryError,
  decodePublicId,
  type GroupRules,
} from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';

// F14 §8.5 customer group rules (slice F14.7). Rules are validated once and compiled to one SQL
// predicate over `customer c`; the same predicate serves the preview, the full recompute and the
// incremental evaluation of one customer, so all three agree (BR-F14-36: deterministic, F14 data
// and cached stats only). `loyalty_tier` (F20) and `email_marketing_consent` (F19) are refused
// until those modules exist.

type Condition = { field: string; op: string; value?: unknown };
type Entry = Condition | { group: { match: 'all' | 'any'; conditions: Condition[] } };

const RFM_SEGMENTS = [
  'champions',
  'loyal',
  'potential_loyalist',
  'new',
  'promising',
  'need_attention',
  'about_to_sleep',
  'at_risk',
  'cannot_lose',
  'hibernating',
  'lost',
] as const;
const VAT_ID_STATUSES = ['unvalidated', 'valid', 'invalid', 'unavailable'] as const;
const UNAVAILABLE = new Set(['loyalty_tier', 'email_marketing_consent']);
const KNOWN = new Set<string>(GROUP_RULE_FIELDS);

const NUMERIC_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'];
const AMOUNT_OPS = ['gt', 'gte', 'lt', 'lte', 'between'];
const DATE_OPS = [
  'within_last_days',
  'not_within_last_days',
  'before',
  'after',
  'is_null',
  'is_not_null',
];
const LIST_OPS = ['in', 'not_in'];
const PLACE_OPS = ['in', 'not_in', 'starts_with'];

const COUNT_COLUMNS: Record<string, SQL> = {
  orders_count: sql`c.orders_count`,
  returns_count: sql`c.returns_count`,
};
const AMOUNT_COLUMNS: Record<string, SQL> = {
  ltv: sql`c.ltv_amount`,
  aov: sql`c.aov_amount`,
};
const DATE_COLUMNS: Record<string, SQL> = {
  first_order_at: sql`c.first_order_at`,
  last_order_at: sql`c.last_order_at`,
  created_at: sql`c.created_at`,
};
/** The default shipping address, else the default billing address (§8.5.1 `country`). */
const ADDRESS = (column: string) =>
  sql`(select a.${sql.raw(column)} from customer_address a
        where a.id = coalesce(c.default_shipping_address_id, c.default_billing_address_id))`;
const BOOLEAN_COLUMNS: Record<string, SQL> = {
  has_vat_id: sql`(coalesce(c.vat_id, '') <> '')`,
  is_email_confirmed: sql`c.is_email_confirmed`,
  is_guest_profile: sql`c.is_guest_profile`,
};

const DECIMAL = /^-?\d{1,15}(\.\d{1,4})?$/;

/** Rules that passed `compileRules`: the predicate and the static groups they read. */
export type CompiledRules = { predicate: SQL; groupIds: string[] };

type Path = string;
const fail = (path: Path, reason: string, details: Record<string, unknown> = {}) =>
  categoryError('INVALID_RULE', path, { reason, ...details });

function list(value: unknown, path: Path, max = 500): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw fail(`${path}.value`, 'expected_list');
  }
  return value;
}
function strings(value: unknown, path: Path, check?: (item: string) => boolean): string[] {
  const items = list(value, path);
  for (const item of items) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 200) {
      throw fail(`${path}.value`, 'expected_strings');
    }
    if (check && !check(item)) throw fail(`${path}.value`, 'invalid_value', { value: item });
  }
  return items as string[];
}
const texts = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
const uuids = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::uuid[]`;

function inList(expr: SQL, op: string, values: SQL): SQL {
  return op === 'in'
    ? sql`(${expr} = any(${values}))`
    : sql`(${expr} is null or not (${expr} = any(${values})))`;
}

function integerValue(value: unknown, path: Path): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1e9) {
    throw fail(`${path}.value`, 'expected_integer');
  }
  return value;
}
function decimalValue(value: unknown, path: Path): string {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !DECIMAL.test(text)) {
    throw fail(`${path}.value`, 'expected_decimal');
  }
  return text;
}

function compare(expr: SQL, op: string, value: unknown, path: Path, parse: typeof decimalValue) {
  if (op === 'between') {
    const range = list(value, path, 2);
    if (range.length !== 2) throw fail(`${path}.value`, 'expected_range');
    const low = parse(range[0], path);
    const high = parse(range[1], path);
    return sql`(${expr} between ${low}::numeric and ${high}::numeric)`;
  }
  const bound = parse(value, path);
  const operator = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[op];
  if (operator === undefined) throw fail(`${path}.op`, 'invalid_op');
  return sql`(${expr} ${sql.raw(operator)} ${bound}::numeric)`;
}

function dateCondition(expr: SQL, op: string, value: unknown, path: Path, now: Date): SQL {
  switch (op) {
    case 'is_null':
      return sql`(${expr} is null)`;
    case 'is_not_null':
      return sql`(${expr} is not null)`;
    case 'within_last_days':
    case 'not_within_last_days': {
      const days = integerValue(value, path);
      const since = new Date(now.getTime() - days * 86_400_000);
      return op === 'within_last_days'
        ? sql`(${expr} >= ${since})`
        : sql`(${expr} is null or ${expr} < ${since})`;
    }
    default: {
      const at = typeof value === 'string' ? new Date(value) : null;
      if (at === null || Number.isNaN(at.getTime())) {
        throw fail(`${path}.value`, 'expected_datetime');
      }
      return op === 'before' ? sql`(${expr} < ${at})` : sql`(${expr} > ${at})`;
    }
  }
}

function allowedOps(field: string): readonly string[] {
  if (field in COUNT_COLUMNS) return NUMERIC_OPS;
  if (field in AMOUNT_COLUMNS || field === 'spent') return AMOUNT_OPS;
  if (field in DATE_COLUMNS) return DATE_OPS;
  if (field in BOOLEAN_COLUMNS) return ['eq'];
  switch (field) {
    case 'country':
    case 'email_domain':
    case 'locale':
    case 'signup_channel':
    case 'rfm_segment':
    case 'member_of_group':
      return LIST_OPS;
    case 'country_area':
    case 'city':
    case 'postal_code_prefix':
      return PLACE_OPS;
    case 'tags':
      return ['contains_any', 'contains_all', 'contains_none'];
    case 'vat_id_status':
      return ['in'];
    case 'company_name':
      return ['is_null', 'is_not_null', 'contains'];
    default:
      return ['eq', 'neq', 'in', 'exists', 'not_exists'];
  }
}

type Compiler = { now: Date; groupIds: Set<string> };

function condition(entry: Condition, path: Path, compiler: Compiler): SQL {
  const { field, op, value } = entry;
  const isMetadata = /^metadata\.[A-Za-z0-9_-]{1,100}$/.test(field);
  if (!KNOWN.has(field) && !isMetadata) throw fail(`${path}.field`, 'unknown_field');
  if (UNAVAILABLE.has(field)) throw fail(`${path}.field`, 'not_available');
  if (!allowedOps(field).includes(op)) throw fail(`${path}.op`, 'invalid_op', { field });

  const count = COUNT_COLUMNS[field];
  if (count) return compare(count, op, value, path, (v, p) => String(integerValue(v, p)));
  const amount = AMOUNT_COLUMNS[field];
  if (amount) return compare(amount, op, value, path, decimalValue);
  const date = DATE_COLUMNS[field];
  if (date) return dateCondition(date, op, value, path, compiler.now);
  const flag = BOOLEAN_COLUMNS[field];
  if (flag) {
    if (typeof value !== 'boolean') throw fail(`${path}.value`, 'expected_boolean');
    return value ? sql`${flag}` : sql`(not ${flag})`;
  }
  if (isMetadata) {
    const key = field.slice('metadata.'.length);
    const json = sql`(c.metadata -> ${key})`;
    if (op === 'exists') return sql`(c.metadata ? ${key})`;
    if (op === 'not_exists') return sql`(not (c.metadata ? ${key}))`;
    const scalar = (item: unknown) => {
      if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) {
        return sql`${JSON.stringify(item)}::jsonb`;
      }
      throw fail(`${path}.value`, 'expected_scalar');
    };
    if (op === 'in') {
      return sql`(${json} in (${sql.join(list(value, path).map(scalar), sql`, `)}))`;
    }
    return op === 'eq'
      ? sql`(${json} = ${scalar(value)})`
      : sql`(${json} is null or ${json} <> ${scalar(value)})`;
  }

  switch (field) {
    case 'spent': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw fail(`${path}.value`, 'expected_money');
      }
      const money = value as { amount?: unknown; currency?: unknown };
      if (typeof money.currency !== 'string' || !/^[A-Z]{3}$/.test(money.currency)) {
        throw fail(`${path}.value.currency`, 'required');
      }
      const expr = sql`coalesce((c.spend_stats -> ${money.currency} ->> 'net_spent')::numeric, 0)`;
      return compare(expr, op, money.amount, path, decimalValue);
    }
    case 'country':
      return inList(
        ADDRESS('country'),
        op,
        texts(strings(value, path, (code) => /^[A-Z]{2}$/.test(code))),
      );
    case 'country_area':
    case 'city':
    case 'postal_code_prefix': {
      const column = field === 'postal_code_prefix' ? 'postal_code' : field;
      const expr = sql`lower(${ADDRESS(column)})`;
      if (op === 'starts_with' || field === 'postal_code_prefix') {
        const prefixes =
          op === 'starts_with' && typeof value === 'string' ? [value] : strings(value, path);
        const patterns = prefixes.map(
          (prefix) => `${prefix.toLowerCase().replace(/[%_\\]/g, '')}%`,
        );
        const matches = sql`(${expr} like any(${texts(patterns)}))`;
        return op === 'not_in' ? sql`(${expr} is null or not ${matches})` : matches;
      }
      return inList(expr, op, texts(strings(value, path).map((item) => item.toLowerCase())));
    }
    case 'email_domain':
      return inList(
        sql`lower(split_part(c.email::text, '@', 2))`,
        op,
        texts(strings(value, path).map((item) => item.toLowerCase().replace(/^@/, ''))),
      );
    case 'locale':
      return inList(sql`c.locale`, op, texts(strings(value, path)));
    case 'rfm_segment':
      return inList(
        sql`c.rfm_segment`,
        op,
        texts(strings(value, path, (item) => (RFM_SEGMENTS as readonly string[]).includes(item))),
      );
    case 'vat_id_status':
      return inList(
        sql`c.vat_id_status`,
        op,
        texts(
          strings(value, path, (item) => (VAT_ID_STATUSES as readonly string[]).includes(item)),
        ),
      );
    case 'signup_channel': {
      const ids = strings(value, path).map((ref) => {
        const id = decodePublicId('chn', ref);
        if (id === undefined) throw fail(`${path}.value`, 'invalid_id', { value: ref });
        return id;
      });
      return inList(sql`c.signup_channel_id`, op, uuids(ids));
    }
    case 'tags': {
      const tags = texts(strings(value, path).map((tag) => tag.toLowerCase()));
      if (op === 'contains_all') return sql`(c.tags @> ${tags})`;
      return op === 'contains_any' ? sql`(c.tags && ${tags})` : sql`(not (c.tags && ${tags}))`;
    }
    case 'company_name':
      if (op === 'is_null') return sql`(coalesce(c.company_name, '') = '')`;
      if (op === 'is_not_null') return sql`(coalesce(c.company_name, '') <> '')`;
      if (typeof value !== 'string' || value.length === 0) {
        throw fail(`${path}.value`, 'expected_string');
      }
      return sql`(c.company_name ilike ${`%${value.replace(/[%_\\]/g, '')}%`})`;
    case 'member_of_group': {
      const ids = strings(value, path).map((ref) => {
        const id = decodePublicId('cgr', ref);
        if (id === undefined) throw fail(`${path}.value`, 'invalid_id', { value: ref });
        compiler.groupIds.add(id);
        return id;
      });
      const member = sql`exists (select 1 from customer_group_member m
        where m.customer_id = c.id and m.customer_group_id = any(${uuids(ids)})
          and (m.valid_until is null or m.valid_until > ${compiler.now}))`;
      return op === 'in' ? member : sql`(not ${member})`;
    }
    default:
      throw fail(`${path}.field`, 'unknown_field');
  }
}

function combine(match: 'all' | 'any', parts: SQL[]): SQL {
  return sql`(${sql.join(parts, match === 'all' ? sql` and ` : sql` or `)})`;
}

/**
 * Validates `rules` (§8.5.1: at most 30 conditions, groups one level deep, `member_of_group` only
 * static groups of this environment) and compiles them. Throws `INVALID_RULE` with the path of the
 * first bad part, e.g. `rules.conditions[3].op`.
 */
export async function compileRules(
  rules: GroupRules,
  now: Date,
  /** `member_of_group` over any group: only for reads that build no group (03 C-28). */
  options: { anyGroupKind?: boolean } = {},
): Promise<CompiledRules> {
  const entries = rules.conditions as Entry[];
  const total = entries.reduce(
    (sum, entry) => sum + ('group' in entry ? entry.group.conditions.length : 1),
    0,
  );
  if (total > MAX_GROUP_RULE_CONDITIONS) {
    throw fail('rules.conditions', 'too_many_conditions', { max: MAX_GROUP_RULE_CONDITIONS });
  }
  const compiler: Compiler = { now, groupIds: new Set() };
  const parts = entries.map((entry, index) => {
    const path = `rules.conditions[${String(index)}]`;
    if ('group' in entry) {
      return combine(
        entry.group.match,
        entry.group.conditions.map((inner, j) =>
          condition(inner, `${path}.group.conditions[${String(j)}]`, compiler),
        ),
      );
    }
    return condition(entry, path, compiler);
  });
  const groupIds = [...compiler.groupIds];
  if (groupIds.length > 0 && !options.anyGroupKind) {
    const found = await db.execute<{ id: string }>(sql`
      select id from customer_group where kind = 'static' and id = any(${uuids(groupIds)})`);
    const known = new Set(found.rows.map((row) => row.id));
    const missing = groupIds.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw fail('rules.conditions', 'member_of_group_not_static', { count: missing.length });
    }
  }
  return { predicate: combine(rules.match, parts), groupIds };
}

/** Customers rules may admit: live profiles only (§8.5.2). */
export const CANDIDATES = sql`c.status in ('active','disabled')`;
