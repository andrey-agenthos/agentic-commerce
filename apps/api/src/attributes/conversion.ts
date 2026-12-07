import { ApiError, attributeError, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import type { OperationContext } from '../gateway/handlers.js';
import { uuidArray, refreshUsage } from './assignment-store.js';
import { applyUniqueness } from './owned.js';
import type { AttributeDependencies } from './ports.js';
import { valueSourceHash } from './present.js';
import {
  DEFAULT_SEARCH_WEIGHT,
  FACET_DISPLAYS,
  FACETABLE_TYPES,
  freeSlug,
  normalizeName,
  parseInputConfig,
  slugBase,
  UNIQUE_ALLOWED_TYPES,
} from './rules.js';
import {
  canonical,
  decimal,
  parseDecimal,
  round,
  scaleOf,
  toFixed,
  wholeDigits,
} from './validation/decimal.js';

// F06 §8.10: input type conversion. `planConversion` is read-only and answers the preview (the
// matrix, what would be lost, warnings); `applyConversion` transforms the held values in place
// and returns the columns of the attribute row that change. The handlers (conversion.handlers.ts)
// wrap both in the §7.2 schema-change flow.

type AttributeRow = schema.AttributeRow;
type InputType = schema.InputType;

export type Issue = { code: string; details?: Record<string, unknown> };

/** The §8.10 matrix: `from>to` → needs `confirm_lossy`. Everything else is `INPUT_TYPE_CONVERSION_NOT_ALLOWED`. */
const MATRIX: Readonly<Record<string, { lossy: boolean }>> = {
  'dropdown>multiselect': { lossy: false },
  'multiselect>dropdown': { lossy: false },
  'dropdown>swatch': { lossy: false },
  'swatch>dropdown': { lossy: false },
  'plain_text>rich_text': { lossy: false },
  'rich_text>plain_text': { lossy: true },
  'plain_text>dropdown': { lossy: false },
  'plain_text>multiselect': { lossy: false },
  'dropdown>plain_text': { lossy: false },
  'numeric>plain_text': { lossy: false },
  'plain_text>numeric': { lossy: false },
  'reference>multi_reference': { lossy: false },
  'multi_reference>reference': { lossy: false },
  'url>plain_text': { lossy: false },
  'email>plain_text': { lossy: false },
  'date>date_time': { lossy: false },
  'date_time>date': { lossy: true },
};

export const conversionAllowed = (from: InputType, to: InputType): boolean =>
  `${from}>${to}` in MATRIX;

/** §8.10 "any value type an owner can hold": choices live in shared rows, the rest in owned rows. */
const CHOICE: readonly InputType[] = ['dropdown', 'multiselect', 'swatch'];
const MAX_VALUES_PER_ATTRIBUTE = 10_000;
const OWNER_PREFIX = { product: 'prd', variant: 'var' } as const;
const CHUNK = 2000;
const MAX_NUMERIC_WHOLE_DIGITS = 14;
const PLACEHOLDER_SWATCH = '#CCCCCC';

export type ConversionOptions = {
  to: InputType;
  confirmLossy: boolean;
  /** The configuration of the new type, as the caller sent it. */
  inputConfig?: Record<string, unknown> | undefined;
};

export type ConversionPlan = {
  blocking: Issue[];
  warnings: Issue[];
  /** Assignments (product and variant rows) the conversion touches. */
  assignments: number;
  products: number;
  variants: number;
  published: number;
  /** The new `input_config`, when the plan is not blocked by it. */
  config: Record<string, unknown>;
  /** Owned value rows that go (owned → choice) or are created (choice → owned). */
  ownedRows: number;
  /** Per-type facts the apply step needs. */
  facts: { maxScale?: number };
};

// ---------------------------------------------------------------------------------------------
// config

/** The defaults of `to`, with the keys of `old` that `to` also accepts (and the caller's own on top). */
export function convertedConfig(
  to: InputType,
  old: Record<string, unknown>,
  given: Record<string, unknown> | undefined,
): { config: Record<string, unknown> } | { issues: { field: string; reason: string }[] } {
  if (given !== undefined) return parseInputConfig(to, given);
  const compatible: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(old)) {
    const trial = parseInputConfig(to, { [key]: value });
    if ('config' in trial) compatible[key] = value;
  }
  const merged = parseInputConfig(to, compatible);
  return 'config' in merged ? merged : parseInputConfig(to, {});
}

// ---------------------------------------------------------------------------------------------
// queries

const ownerPublic = (kind: 'product' | 'variant', id: string) => ({
  type: kind,
  id: encodePublicId(OWNER_PREFIX[kind], id),
});

async function usageOf(attributeId: string) {
  const used = await db.execute<{
    products: number;
    variants: number;
    rows: number;
    published: number;
  }>(
    sql`select
      (select count(distinct product_id) from product_attribute_value where attribute_id = ${attributeId}::uuid)::int as products,
      (select count(distinct variant_id) from variant_attribute_value where attribute_id = ${attributeId}::uuid)::int as variants,
      ((select count(*) from product_attribute_value where attribute_id = ${attributeId}::uuid)
        + (select count(*) from variant_attribute_value where attribute_id = ${attributeId}::uuid))::int as rows,
      (select count(*) from product p where p.status = 'active' and p.id in (
          select product_id from product_attribute_value where attribute_id = ${attributeId}::uuid
          union select product_id from variant_attribute_value where attribute_id = ${attributeId}::uuid))::int as published`,
  );
  return used.rows[0] ?? { products: 0, variants: 0, rows: 0, published: 0 };
}

async function selectionTypes(attributeId: string): Promise<string[]> {
  const rows = await db.execute<{ product_type_id: string }>(
    sql`select product_type_id from product_type_variant_attribute
      where attribute_id = ${attributeId}::uuid and is_variant_selection`,
  );
  return rows.rows.map((row) => encodePublicId('pty', row.product_type_id));
}

/** Owners that hold more than `limit` rows of the attribute, with how many. */
async function ownersHoldingMoreThan(attributeId: string, limit: number) {
  const rows = await db.execute<{ kind: 'product' | 'variant'; id: string; n: number }>(
    sql`select 'product' as kind, product_id as id, count(*)::int as n from product_attribute_value
        where attribute_id = ${attributeId}::uuid group by product_id having count(*) > ${limit}
      union all
      select 'variant', variant_id, count(*)::int from variant_attribute_value
        where attribute_id = ${attributeId}::uuid group by variant_id having count(*) > ${limit}`,
  );
  return rows.rows;
}

type OwnedRow = {
  id: string;
  plain_text: string | null;
  name: string;
  owner_product_id: string | null;
  owner_variant_id: string | null;
};

async function ownedRows(attributeId: string, kind: InputType): Promise<OwnedRow[]> {
  const rows = await db.execute<OwnedRow>(
    sql`select id, plain_text, name, owner_product_id, owner_variant_id from attribute_value
      where attribute_id = ${attributeId}::uuid and value_kind = ${kind}
        and (owner_product_id is not null or owner_variant_id is not null)
      order by created_at, id`,
  );
  return rows.rows;
}

/** The distinct texts, keyed like the choice name rule (BR-F06-12), in first-seen order. */
function distinctTexts(
  rows: readonly OwnedRow[],
): Map<string, { name: string; owners: OwnedRow[] }> {
  const groups = new Map<string, { name: string; owners: OwnedRow[] }>();
  for (const row of rows) {
    const text = (row.plain_text ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
    if (text === '') continue;
    const key = normalizeName(text);
    const group = groups.get(key);
    if (group) group.owners.push(row);
    else groups.set(key, { name: text.slice(0, 255), owners: [row] });
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// plan

export async function planConversion(
  row: AttributeRow,
  options: ConversionOptions,
  deps: AttributeDependencies,
): Promise<ConversionPlan> {
  const from = row.input_type;
  const { to } = options;
  const usage = await usageOf(row.id);
  const plan: ConversionPlan = {
    blocking: [],
    warnings: [],
    assignments: usage.rows,
    products: usage.products,
    variants: usage.variants,
    published: usage.published,
    config: {},
    ownedRows: 0,
    facts: {},
  };
  const entry = MATRIX[`${from}>${to}`];
  if (!entry) {
    plan.blocking.push({
      code: 'INPUT_TYPE_CONVERSION_NOT_ALLOWED',
      details: { from, to },
    });
    return plan;
  }
  const config = convertedConfig(to, row.input_config, options.inputConfig);
  if ('issues' in config) {
    plan.blocking.push({
      code: 'INVALID',
      details: { reason: 'input_config', issues: config.issues },
    });
    return plan;
  }
  plan.config = config.config;

  // The attribute no longer tells variants apart once it leaves dropdown, swatch, boolean, numeric.
  const axes = await selectionTypes(row.id);
  const stillAxis = to === 'dropdown' || to === 'swatch' || to === 'boolean' || to === 'numeric';
  if (axes.length > 0 && !stillAxis) {
    plan.blocking.push({ code: 'ATTRIBUTE_IN_USE_AS_SELECTION', details: { product_types: axes } });
  }
  if (entry.lossy && !options.confirmLossy) {
    plan.blocking.push({
      code: 'CONVERSION_DATA_LOSS',
      details: { reason: 'lossy', requires: 'confirm_lossy', from, to },
    });
  }

  switch (`${from}>${to}`) {
    case 'multiselect>dropdown': {
      const many = await ownersHoldingMoreThan(row.id, 1);
      if (many.length > 0) {
        plan.blocking.push({
          code: 'CONVERSION_DATA_LOSS',
          details: {
            reason: 'multiple_values',
            count: many.length,
            owners: many.slice(0, 100).map((owner) => ({
              ...ownerPublic(owner.kind, owner.id),
              values: owner.n,
            })),
          },
        });
      }
      break;
    }
    case 'multi_reference>reference': {
      const many = await ownersHoldingMoreThan(row.id, 1);
      if (many.length > 0) {
        plan.blocking.push({
          code: 'CONVERSION_DATA_LOSS',
          details: {
            reason: 'multiple_values',
            count: many.length,
            owners: many.slice(0, 100).map((owner) => ownerPublic(owner.kind, owner.id)),
          },
        });
      }
      break;
    }
    case 'dropdown>swatch': {
      const bare = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from attribute_value
          where attribute_id = ${row.id}::uuid and swatch_hex is null and swatch_asset_id is null`,
      );
      const count = bare.rows[0]?.n ?? 0;
      if (count > 0) {
        plan.warnings.push({
          code: 'SWATCH_PLACEHOLDER_COLOR',
          details: { values: count, swatch_hex: PLACEHOLDER_SWATCH },
        });
      }
      break;
    }
    case 'rich_text>plain_text': {
      const max = Number(plan.config['max_length'] ?? 255);
      const cut = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from attribute_value
          where attribute_id = ${row.id}::uuid and char_length(coalesce(rich_text_plaintext, '')) > ${max}`,
      );
      plan.warnings.push({ code: 'FORMATTING_LOST', details: { values: plan.assignments } });
      if ((cut.rows[0]?.n ?? 0) > 0) {
        plan.warnings.push({
          code: 'VALUES_TRUNCATED',
          details: { values: cut.rows[0]?.n ?? 0, max_length: max },
        });
      }
      break;
    }
    case 'date_time>date':
      plan.warnings.push({
        code: 'TIME_OF_DAY_LOST',
        details: { timezone: await deps.store.timezone() },
      });
      break;
    case 'plain_text>dropdown':
    case 'plain_text>multiselect': {
      const rows = await ownedRows(row.id, 'plain_text');
      const groups = distinctTexts(rows);
      plan.ownedRows = rows.length;
      if (groups.size > MAX_VALUES_PER_ATTRIBUTE) {
        plan.blocking.push({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { distinct_values: groups.size, max: MAX_VALUES_PER_ATTRIBUTE },
        });
      } else if (groups.size > 0) {
        plan.warnings.push({ code: 'VALUES_CREATED', details: { values: groups.size } });
      }
      break;
    }
    case 'dropdown>plain_text':
      plan.ownedRows = plan.assignments;
      break;
    case 'plain_text>numeric': {
      const rows = await ownedRows(row.id, 'plain_text');
      const failures: { owner: { type: string; id: string }; value: string; reason: string }[] = [];
      let maxScale = 0;
      let failed = 0;
      for (const owned of rows) {
        const text = (owned.plain_text ?? '').trim();
        const parsed = parseDecimal(text);
        let reason: string | undefined;
        if (!parsed) reason = 'not_a_number';
        else if (scaleOf(parsed) > 6) reason = 'too_precise';
        else if (wholeDigits(parsed) > MAX_NUMERIC_WHOLE_DIGITS) reason = 'number_too_large';
        if (reason || !parsed) {
          failed += 1;
          if (failures.length < 100) {
            const kind = owned.owner_product_id ? 'product' : 'variant';
            failures.push({
              owner: ownerPublic(
                kind,
                (owned.owner_product_id ?? owned.owner_variant_id) as string,
              ),
              value: text.slice(0, 100),
              reason: reason ?? 'not_a_number',
            });
          }
        } else {
          maxScale = Math.max(maxScale, scaleOf(parsed));
        }
      }
      if (failed > 0) {
        plan.blocking.push({
          code: 'CONVERSION_DATA_LOSS',
          details: { reason: 'not_numeric', count: failed, failures },
        });
      }
      plan.facts.maxScale = maxScale;
      if (options.inputConfig === undefined) {
        plan.config = { ...plan.config, decimal_places: Math.min(6, Math.max(maxScale, 2)) };
      } else if (Number(plan.config['decimal_places']) < maxScale) {
        plan.blocking.push({
          code: 'CONVERSION_DATA_LOSS',
          details: { reason: 'too_precise', required_decimal_places: maxScale },
        });
      }
      break;
    }
    default:
      break;
  }

  // Flags the new type cannot carry are turned off, not refused (§8.10 last paragraph).
  if (row.filterable_in_storefront && !FACETABLE_TYPES.includes(to)) {
    plan.warnings.push({ code: 'FILTERABLE_TURNED_OFF' });
  }
  if (row.is_unique && !UNIQUE_ALLOWED_TYPES.includes(to)) {
    plan.warnings.push({ code: 'UNIQUE_TURNED_OFF' });
  }
  if (row.default_value !== null && !defaultCarries(from, to)) {
    plan.warnings.push({ code: 'DEFAULT_VALUE_CLEARED' });
  }
  return plan;
}

/** Defaults between the choice types keep their meaning; every other default is cleared. */
const defaultCarries = (from: InputType, to: InputType): boolean =>
  CHOICE.includes(from) && CHOICE.includes(to);

function carriedDefault(
  from: InputType,
  to: InputType,
  value: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (value === null || !defaultCarries(from, to)) return null;
  const body = value[from] as { value?: string; values?: string[] } | undefined;
  const ids = body?.values ?? (body?.value === undefined ? [] : [body.value]);
  if (to === 'multiselect') return { multiselect: { values: ids } };
  const first = ids[0];
  if (first === undefined) return null;
  return { [to]: { value: first } };
}

// ---------------------------------------------------------------------------------------------
// apply

export type AppliedConversion = {
  /** Columns of the attribute row to write. */
  attribute: Partial<typeof schema.attribute.$inferInsert>;
  /** Value-level facts for the audit entry. */
  summary: Record<string, unknown>;
};

export async function applyConversion(
  row: AttributeRow,
  options: ConversionOptions,
  config: Record<string, unknown>,
  context: OperationContext,
  deps: AttributeDependencies,
): Promise<AppliedConversion> {
  const from = row.input_type;
  const { to } = options;
  const id = row.id;
  const summary: Record<string, unknown> = {};
  let unit: Partial<typeof schema.attribute.$inferInsert> = {};

  switch (`${from}>${to}`) {
    case 'dropdown>multiselect':
    case 'multiselect>dropdown':
    case 'reference>multi_reference':
    case 'multi_reference>reference':
      await db.execute(
        sql`update attribute_value set value_kind = ${to} where attribute_id = ${id}::uuid`,
      );
      break;
    case 'dropdown>swatch':
      await db.execute(
        sql`update attribute_value set value_kind = 'swatch',
            swatch_hex = case when swatch_hex is null and swatch_asset_id is null then ${PLACEHOLDER_SWATCH} else swatch_hex end
          where attribute_id = ${id}::uuid`,
      );
      break;
    case 'swatch>dropdown': {
      const assets = await db.execute<{ id: string }>(
        sql`select id from attribute_value where attribute_id = ${id}::uuid and swatch_asset_id is not null`,
      );
      await db.execute(
        sql`update attribute_value set value_kind = 'dropdown', swatch_hex = null, swatch_asset_id = null
          where attribute_id = ${id}::uuid`,
      );
      for (const asset of assets.rows) await deps.assets.recordUsage(asset.id, null);
      await db.execute(
        sql`update product_type_variant_attribute set selection_display = 'auto'
          where attribute_id = ${id}::uuid and selection_display = 'swatch'`,
      );
      break;
    }
    case 'plain_text>rich_text':
      await db.execute(
        sql`update attribute_value set value_kind = 'rich_text',
            rich_text_plaintext = plain_text,
            rich_text = jsonb_build_object('blocks', coalesce((
              select jsonb_agg(jsonb_build_object('type', 'paragraph', 'data', jsonb_build_object('text',
                replace(replace(replace(p.t, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'))) order by p.ord)
              from unnest(regexp_split_to_array(plain_text, E'\\n\\n')) with ordinality as p(t, ord)
              where btrim(p.t) <> ''), '[]'::jsonb)),
            name = left(plain_text, 255), plain_text = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    case 'rich_text>plain_text': {
      const max = Number(config['max_length'] ?? 255);
      await db.execute(
        sql`update attribute_value set value_kind = 'plain_text',
            plain_text = coalesce(nullif(left(coalesce(rich_text_plaintext, ''), ${max}), ''), '…'),
            name = coalesce(nullif(left(coalesce(rich_text_plaintext, ''), 255), ''), '…'),
            rich_text = null, rich_text_plaintext = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    }
    case 'plain_text>dropdown':
    case 'plain_text>multiselect':
      Object.assign(summary, await textToChoices(row, to, context));
      break;
    case 'dropdown>plain_text':
      Object.assign(summary, await choicesToText(row, context));
      break;
    case 'numeric>plain_text':
      await db.execute(
        sql`update attribute_value set value_kind = 'plain_text', plain_text = name,
            numeric_value = null, numeric_value_base = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      unit = { unit_system: 'none', unit: null, unit_label: null };
      break;
    case 'plain_text>numeric': {
      const places = Number(config['decimal_places'] ?? 2);
      const rows = await ownedRows(id, 'plain_text');
      const updates = rows.map((owned) => {
        const parsed = round(decimal((owned.plain_text ?? '').trim()), places);
        const text = canonical(parsed);
        return { id: owned.id, value: text, name: toFixed(parsed, places) };
      });
      for (let start = 0; start < updates.length; start += CHUNK) {
        await db.execute(
          sql`update attribute_value v set value_kind = 'numeric', plain_text = null,
              numeric_value = r.value::numeric, numeric_value_base = r.value::numeric,
              name = r.name, unique_key = null
            from jsonb_to_recordset(${JSON.stringify(updates.slice(start, start + CHUNK))}::jsonb)
              as r(id uuid, value text, name text)
            where v.id = r.id`,
        );
      }
      unit = { unit_system: 'none', unit: null, unit_label: null };
      break;
    }
    case 'url>plain_text':
      await db.execute(
        sql`update attribute_value set value_kind = 'plain_text', plain_text = url_value,
            name = left(url_value, 255), url_value = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    case 'email>plain_text':
      await db.execute(
        sql`update attribute_value set value_kind = 'plain_text', plain_text = email_value::text,
            name = left(email_value::text, 255), email_value = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    case 'date>date_time': {
      const zone = await deps.store.timezone();
      await db.execute(
        sql`update attribute_value set value_kind = 'date_time',
            date_time_value = (date_value::timestamp at time zone ${zone}),
            name = to_char((date_value::timestamp at time zone ${zone}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            date_value = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    }
    case 'date_time>date': {
      const zone = await deps.store.timezone();
      await db.execute(
        sql`update attribute_value set value_kind = 'date',
            date_value = (date_time_value at time zone ${zone})::date,
            name = ((date_time_value at time zone ${zone})::date)::text,
            date_time_value = null, unique_key = null
          where attribute_id = ${id}::uuid`,
      );
      break;
    }
    default:
      throw attributeError('INPUT_TYPE_CONVERSION_NOT_ALLOWED', undefined, { from, to });
  }

  const predefined = CHOICE.includes(to);
  const counts = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from attribute_value
      where attribute_id = ${id}::uuid and owner_product_id is null and owner_variant_id is null
        and owner_page_id is null`,
  );
  const unique = row.is_unique && UNIQUE_ALLOWED_TYPES.includes(to);
  const facet = FACET_DISPLAYS[to].includes(row.facet_display) ? row.facet_display : 'auto';
  const attribute: Partial<typeof schema.attribute.$inferInsert> = {
    input_type: to,
    input_config: config,
    default_value: carriedDefault(from, to, row.default_value),
    value_count: predefined ? (counts.rows[0]?.n ?? 0) : 0,
    filterable_in_storefront: row.filterable_in_storefront && FACETABLE_TYPES.includes(to),
    facet_display: facet,
    storefront_search_weight:
      row.storefront_search_weight === DEFAULT_SEARCH_WEIGHT[from]
        ? DEFAULT_SEARCH_WEIGHT[to]
        : row.storefront_search_weight,
    range_buckets: to === 'numeric' ? row.range_buckets : null,
    is_unique: unique,
    ...unit,
  };
  if (!unique) {
    await db.execute(
      sql`update attribute_value set unique_key = null where attribute_id = ${id}::uuid`,
    );
  }
  return { attribute, summary };
}

/** Re-derives `unique_key` of the converted rows (the keys of the old type are not those of the new). */
export async function refreshUniqueKeys(
  context: OperationContext,
  attributeId: string,
  type: InputType,
): Promise<void> {
  await db.execute(
    sql`update attribute_value set unique_key = null where attribute_id = ${attributeId}::uuid`,
  );
  await applyUniqueness(context, { id: attributeId, input_type: type }, true);
}

// ---------------------------------------------------------------------------------------------
// plain_text <-> choices

async function textToChoices(row: AttributeRow, to: InputType, context: OperationContext) {
  const id = row.id;
  const rows = await ownedRows(id, 'plain_text');
  const groups = distinctTexts(rows);
  const taken = new Set<string>();
  const created: Record<string, unknown>[] = [];
  const mapping: { old: string; value: string }[] = [];
  let order = 0;
  for (const group of groups.values()) {
    const slug = await freeSlug(slugBase(group.name, 'value'), (candidate) => taken.has(candidate));
    taken.add(slug);
    const valueId = randomUUID();
    created.push({ id: valueId, name: group.name, slug, sort_order: order });
    order += 1;
    for (const owned of group.owners) mapping.push({ old: owned.id, value: valueId });
  }
  const actor = context.principal.actor;
  for (let start = 0; start < created.length; start += CHUNK) {
    await db.execute(
      sql`insert into attribute_value (id, attribute_id, value_kind, name, slug, sort_order,
          created_by_type, created_by_id, updated_by_type, updated_by_id)
        select r.id, ${id}::uuid, ${to}, r.name, r.slug, r.sort_order,
          ${actor.type}, ${actor.id}::uuid, ${actor.type}, ${actor.id}::uuid
        from jsonb_to_recordset(${JSON.stringify(created.slice(start, start + CHUNK))}::jsonb)
          as r(id uuid, name text, slug text, sort_order int)`,
    );
  }
  for (let start = 0; start < mapping.length; start += CHUNK) {
    const chunk = JSON.stringify(mapping.slice(start, start + CHUNK));
    for (const [table, owner] of [
      ['product_attribute_value', 'product_id'],
      ['variant_attribute_value', 'variant_id'],
    ] as const) {
      await db.execute(
        sql`update ${sql.raw(table)} a set attribute_value_id = r.value
          from jsonb_to_recordset(${chunk}::jsonb) as r(old uuid, value uuid),
            attribute_value o
          where a.attribute_id = ${id}::uuid and a.attribute_value_id = r.old and o.id = r.old
            and ${sql.raw(table === 'product_attribute_value' ? 'o.owner_product_id' : 'o.owner_variant_id')} = a.${sql.raw(owner)}`,
      );
    }
  }
  const old = rows.map((owned) => owned.id);
  for (let start = 0; start < old.length; start += CHUNK) {
    await db.execute(
      sql`delete from attribute_value where id = any(${uuidArray(old.slice(start, start + CHUNK))})`,
    );
  }
  await refreshUsage(created.map((entry) => entry['id'] as string));
  return { values_created: created.length, owned_rows_removed: old.length };
}

async function choicesToText(row: AttributeRow, context: OperationContext) {
  const id = row.id;
  const actor = context.principal.actor;
  let created = 0;
  for (const [table, owner, ownerColumn] of [
    ['product_attribute_value', 'product_id', 'owner_product_id'],
    ['variant_attribute_value', 'variant_id', 'owner_variant_id'],
  ] as const) {
    const held = await db.execute<{ owner: string; value: string; name: string }>(
      sql`select a.${sql.raw(owner)} as owner, a.attribute_value_id as value, v.name
        from ${sql.raw(table)} a join attribute_value v on v.id = a.attribute_value_id
        where a.attribute_id = ${id}::uuid`,
    );
    const rows = held.rows.map((entry) => ({ ...entry, id: randomUUID() }));
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      const payload = JSON.stringify(chunk);
      await db.execute(
        sql`insert into attribute_value (id, attribute_id, value_kind, name, plain_text, ${sql.raw(ownerColumn)},
            created_by_type, created_by_id, updated_by_type, updated_by_id)
          select r.id, ${id}::uuid, 'plain_text', left(r.name, 255), r.name, r.owner,
            ${actor.type}, ${actor.id}::uuid, ${actor.type}, ${actor.id}::uuid
          from jsonb_to_recordset(${payload}::jsonb) as r(id uuid, owner uuid, value uuid, name text)`,
      );
      await db.execute(
        sql`update ${sql.raw(table)} a set attribute_value_id = r.id
          from jsonb_to_recordset(${payload}::jsonb) as r(id uuid, owner uuid, value uuid, name text)
          where a.attribute_id = ${id}::uuid and a.${sql.raw(owner)} = r.owner and a.attribute_value_id = r.value`,
      );
      // The value translations become translations of the owner's own row.
      const translations = await db.execute<{
        owned: string;
        locale: string;
        name: string | null;
        status: 'draft' | 'published';
        translated_by: 'human' | 'machine';
      }>(
        sql`select r.id as owned, t.locale, t.name, t.status, t.translated_by
          from jsonb_to_recordset(${payload}::jsonb) as r(id uuid, owner uuid, value uuid, name text)
            join attribute_value_translation t on t.attribute_value_id = r.value and t.name is not null`,
      );
      for (const translation of translations.rows) {
        const text = translation.name ?? '';
        await db.insert(schema.attributeValueTranslation).values({
          attribute_value_id: translation.owned,
          locale: translation.locale,
          name: text.slice(0, 255),
          plain_text: text,
          status: translation.status,
          translated_by: translation.translated_by,
          source_hash: valueSourceHash({
            name: text.slice(0, 255),
            plain_text: text,
            rich_text: null,
          }),
        });
      }
      created += chunk.length;
    }
  }
  const removed = await db.execute<{ id: string }>(
    sql`delete from attribute_value where attribute_id = ${id}::uuid and owner_product_id is null
      and owner_variant_id is null and owner_page_id is null returning id`,
  );
  return { owned_rows_created: created, values_removed: removed.rows.length };
}

// ---------------------------------------------------------------------------------------------
// the shared error for a blocked plan

/** Throws the first blocking reason of a plan as the API error it stands for. */
export function throwBlocked(blocking: readonly Issue[]): never {
  const first = blocking[0];
  if (!first) throw new ApiError({ code: 'INTERNAL' });
  if (first.code === 'INVALID') {
    throw new ApiError({
      code: 'INVALID',
      field: 'input_config',
      ...(first.details ? { details: first.details } : {}),
    });
  }
  if (first.code === 'PLAN_LIMIT_EXCEEDED') {
    throw new ApiError({
      code: 'PLAN_LIMIT_EXCEEDED',
      ...(first.details ? { details: first.details } : {}),
    });
  }
  throw attributeError(
    first.code as Parameters<typeof attributeError>[0],
    undefined,
    first.details,
  );
}
