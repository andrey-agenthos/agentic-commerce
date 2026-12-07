import {
  ApiError,
  attributeError,
  encodePublicId,
  type ImpactReport,
  type attributeChangeUnit,
  type attributeConvertInputType,
  type attributeValidateExisting,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  applyConversion,
  planConversion,
  refreshUniqueKeys,
  throwBlocked,
  type Issue,
} from './conversion.js';
import type { AttributeDependencies } from './ports.js';
import { loadAttributeTranslations, presentAttribute } from './present.js';
import { unitIssue, UNIQUE_ALLOWED_TYPES } from './rules.js';
import {
  assertFamilyPermission,
  diffFields,
  emit,
  environmentOf,
  findAttribute,
  invalid,
  omit,
  writeAudit,
} from './support.js';
import { canonical, cmp, decimal, parseDecimal, round } from './validation/decimal.js';
import { convert, formatWithUnit, isCatalogSystem, toBase } from './validation/units.js';
import { validateOwnedValue, OWNED_TYPES } from './validation/validate.js';

// F06 §8.10 conversion, §8.11 unit change and `attribute.validate_existing` (BR-F06-08), run
// through the §7.2 schema-change flow of F06.7 (preview, lock, sync or queued execution).

type AttributeRow = schema.AttributeRow;
type ConvertInput = Parameters<OperationHandler<typeof attributeConvertInputType>>[0];
type UnitInput = Parameters<OperationHandler<typeof attributeChangeUnit>>[0];

const CONVERT = 'attribute.convert_input_type';
const UNIT = 'attribute.change_unit';
const CHANGED_FIELDS = [
  'input_type',
  'input_config',
  'default_value',
  'unit_system',
  'unit',
  'unit_label',
  'filterable_in_storefront',
  'facet_display',
  'storefront_search_weight',
  'range_buckets',
  'is_unique',
] as const;
const CHUNK = 2000;

export function conversionHandlers(deps: AttributeDependencies) {
  async function present(row: AttributeRow) {
    const translations = await loadAttributeTranslations([row.id]);
    const groups = row.attribute_group_id
      ? await deps.groups.lookup([row.attribute_group_id])
      : new Map();
    return presentAttribute(row, translations.get(row.id) ?? [], groups);
  }

  async function report(
    operation: string,
    row: AttributeRow,
    plan: {
      blocking: readonly Issue[];
      warnings: readonly Issue[];
      assignments: number;
      products: number;
      variants: number;
      published: number;
      ownedRows?: number;
    },
    context: OperationContext,
  ): Promise<ImpactReport> {
    return {
      operation,
      blocked: plan.blocking.length > 0,
      blocking_reasons: plan.blocking.map((issue) => ({ ...issue })),
      affected: {
        product_types: row.assigned_type_count,
        products: plan.products,
        variants: plan.variants,
        pages: 0,
        assignments: plan.assignments,
        owned_values_deleted: plan.ownedRows ?? 0,
        published_products: plan.published,
      },
      references: await deps.schemaChange.references(environmentOf(context).id, [row.id]),
      execution: deps.schemaChange.isAsync(context, plan.assignments) ? 'async' : 'sync',
      warnings: plan.warnings.map((issue) => ({ ...issue })),
    };
  }

  /** Writes the attribute row, audit entry and `attribute.updated` event of a schema change. */
  async function finish(
    operation: string,
    before: AttributeRow,
    changes: Partial<typeof schema.attribute.$inferInsert>,
    context: OperationContext,
    extra: Record<string, unknown>,
  ): Promise<AttributeRow> {
    const [updated] = await db
      .update(schema.attribute)
      .set({
        ...changes,
        version: sql`${schema.attribute.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.attribute.id, before.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'attribute', id: updated.id, display: updated.name },
      before,
      after: updated,
      context: extra,
    });
    const snapshot = omit(await present(updated), 'private_metadata');
    await emit(
      context,
      'attribute.updated',
      updated.id,
      snapshot,
      diffFields(before, updated, CHANGED_FIELDS),
    );
    return updated;
  }

  // -------------------------------------------------------------------------------------------
  // attribute.convert_input_type

  async function convertInputType(input: ConvertInput, context: OperationContext) {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, input.id, { lock: true });
    assertFamilyPermission(context, row.attribute_type);
    await deps.schemaChange.assertUnlocked(context, [{ kind: 'attribute', id: row.id }]);
    const options = {
      to: input.to_input_type,
      confirmLossy: input.confirm_lossy === true,
      inputConfig: input.input_config,
    };
    const plan = await planConversion(row, options, deps);
    const impact = await report(CONVERT, row, plan, context);
    if (input.dry_run === true) {
      return { applied: false, attribute: await present(row), report: impact };
    }
    if (plan.blocking.length > 0) throwBlocked(plan.blocking);
    if (plan.assignments > 0 && input.confirm !== true) {
      throw new ApiError({
        code: 'DEPENDENCY',
        details: { confirm_required: true, report: impact },
      });
    }
    if (deps.schemaChange.isAsync(context, plan.assignments)) {
      const id = await deps.schemaChange.queueChange(context, {
        operation: CONVERT,
        input: {
          id: input.id,
          to_input_type: input.to_input_type,
          confirm_lossy: input.confirm_lossy,
          input_config: input.input_config,
        },
        scopes: [{ kind: 'attribute', id: row.id }],
        affected: plan.assignments,
      });
      return {
        applied: false,
        attribute: await present(row),
        report: { ...impact, bulk_operation_id: id },
      };
    }
    const applied = await applyConversion(row, options, plan.config, context, deps);
    const updated = await finish(CONVERT, row, applied.attribute, context, {
      from: row.input_type,
      to: options.to,
      affected: impact.affected,
      ...applied.summary,
    });
    if (updated.is_unique && UNIQUE_ALLOWED_TYPES.includes(updated.input_type)) {
      await refreshUniqueKeys(context, updated.id, updated.input_type);
    }
    return { applied: true, attribute: await present(updated), report: impact };
  }

  // -------------------------------------------------------------------------------------------
  // attribute.change_unit

  type UnitRow = { id: string; numeric_value: string; numeric_value_base: string };

  async function numericRows(attributeId: string): Promise<UnitRow[]> {
    const rows = await db.execute<UnitRow>(
      sql`select id, numeric_value::text as numeric_value, numeric_value_base::text as numeric_value_base
        from attribute_value where attribute_id = ${attributeId}::uuid and value_kind = 'numeric'
          and (owner_product_id is not null or owner_variant_id is not null or owner_page_id is not null)
        order by id`,
    );
    return rows.rows;
  }

  /** `min` and `max` of the config, converted with the values (§8.11). */
  function convertedBounds(
    config: Record<string, unknown>,
    system: Parameters<typeof convert>[1],
    from: string,
    to: string,
  ): Record<string, unknown> {
    const next = { ...config };
    for (const key of ['min', 'max'] as const) {
      const text = config[key];
      const parsed = typeof text === 'string' ? parseDecimal(text) : undefined;
      if (parsed) next[key] = canonical(convert(parsed, system, from, to, 6));
    }
    return next;
  }

  async function changeUnit(input: UnitInput, context: OperationContext) {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, input.id, { lock: true });
    assertFamilyPermission(context, row.attribute_type);
    await deps.schemaChange.assertUnlocked(context, [{ kind: 'attribute', id: row.id }]);
    if (row.input_type !== 'numeric') throw invalid('id', 'not_numeric');

    const rows = await numericRows(row.id);
    const held = rows.length;
    const system = input.unit_system ?? row.unit_system;
    const systemChanged = system !== row.unit_system;
    const target = {
      unit_system: system,
      unit: input.unit !== undefined ? input.unit : systemChanged ? null : row.unit,
      unit_label:
        input.unit_label !== undefined ? input.unit_label : systemChanged ? null : row.unit_label,
    };
    if (held > 0 && systemChanged) {
      throw attributeError('UNIT_INCOMPATIBLE', 'unit_system', {
        unit_system: row.unit_system,
        requested: system,
      });
    }
    const issue = unitIssue({ input_type: 'numeric', ...target, input_config: row.input_config });
    if (issue) {
      const unknown = issue.reason === 'unknown_unit' || issue.reason === 'unit_required';
      throw unknown
        ? attributeError('UNIT_INCOMPATIBLE', issue.field, {
            unit_system: target.unit_system,
            unit: target.unit,
          })
        : invalid(issue.field, issue.reason);
    }
    if (
      target.unit_system === row.unit_system &&
      target.unit === row.unit &&
      target.unit_label === row.unit_label
    ) {
      throw invalid('unit', 'unchanged');
    }
    const catalog =
      isCatalogSystem(target.unit_system) && target.unit !== null && row.unit !== null;
    if (input.mode === 'convert' && held > 0 && !catalog) {
      throw attributeError('UNIT_INCOMPATIBLE', 'mode', {
        reason: 'no_conversion_between_units',
        unit_system: target.unit_system,
      });
    }

    const places = Number(row.input_config['decimal_places'] ?? 2);
    const warnings: Issue[] = [];
    if (held > 0 && catalog) {
      if (input.mode === 'convert') {
        let rounded = 0;
        for (const entry of rows) {
          const value = decimal(entry.numeric_value);
          const exact = convert(
            value,
            target.unit_system as 'weight',
            row.unit ?? '',
            target.unit ?? '',
            12,
          );
          if (cmp(exact, round(exact, places)) !== 0) rounded += 1;
        }
        if (rounded > 0) {
          warnings.push({
            code: 'VALUES_ROUNDED',
            details: { values: rounded, decimal_places: places },
          });
        }
      } else {
        warnings.push({ code: 'BASE_VALUES_RECOMPUTED', details: { values: held } });
      }
    }
    const usage = await db.execute<{ products: number; variants: number; published: number }>(
      sql`select
        (select count(distinct product_id) from product_attribute_value where attribute_id = ${row.id}::uuid)::int as products,
        (select count(distinct variant_id) from variant_attribute_value where attribute_id = ${row.id}::uuid)::int as variants,
        (select count(*) from product p where p.status = 'active' and p.id in (
            select product_id from product_attribute_value where attribute_id = ${row.id}::uuid
            union select product_id from variant_attribute_value where attribute_id = ${row.id}::uuid))::int as published`,
    );
    const counts = usage.rows[0] ?? { products: 0, variants: 0, published: 0 };
    const plan = { blocking: [], warnings, assignments: held, ...counts };
    const impact = await report(UNIT, row, plan, context);
    if (input.dry_run === true) {
      return { applied: false, attribute: await present(row), report: impact };
    }
    if (held > 0 && input.confirm !== true) {
      throw new ApiError({
        code: 'DEPENDENCY',
        details: { confirm_required: true, report: impact },
      });
    }
    if (deps.schemaChange.isAsync(context, held)) {
      const id = await deps.schemaChange.queueChange(context, {
        operation: UNIT,
        input: {
          id: input.id,
          unit: input.unit,
          unit_system: input.unit_system,
          unit_label: input.unit_label,
          mode: input.mode,
        },
        scopes: [{ kind: 'attribute', id: row.id }],
        affected: held,
      });
      return {
        applied: false,
        attribute: await present(row),
        report: { ...impact, bulk_operation_id: id },
      };
    }

    let config = row.input_config;
    if (held > 0 && catalog) {
      const system = target.unit_system as Parameters<typeof toBase>[1];
      const from = row.unit ?? '';
      const to = target.unit ?? '';
      const updates = rows.map((entry) => {
        let value = decimal(entry.numeric_value);
        let base = decimal(entry.numeric_value_base);
        if (input.mode === 'convert') value = convert(value, system, from, to, places);
        else base = toBase(value, system, to);
        return {
          id: entry.id,
          value: canonical(value),
          base: canonical(base),
          name: formatWithUnit(value, places, system, to, null),
          key: row.is_unique ? canonical(base) : null,
        };
      });
      for (let start = 0; start < updates.length; start += CHUNK) {
        await db.execute(
          sql`update attribute_value v set numeric_value = r.value::numeric,
              numeric_value_base = r.base::numeric, name = r.name,
              unique_key = case when ${row.is_unique} then r.key else null end
            from jsonb_to_recordset(${JSON.stringify(updates.slice(start, start + CHUNK))}::jsonb)
              as r(id uuid, value text, base text, name text, key text)
            where v.id = r.id`,
        );
      }
      if (input.mode === 'convert') config = convertedBounds(config, system, from, to);
    } else if (held > 0) {
      // A custom label: only the generated labels change.
      const updates = rows.map((entry) => ({
        id: entry.id,
        name: formatWithUnit(
          decimal(entry.numeric_value),
          places,
          'custom',
          null,
          target.unit_label,
        ),
      }));
      for (let start = 0; start < updates.length; start += CHUNK) {
        await db.execute(
          sql`update attribute_value v set name = r.name
            from jsonb_to_recordset(${JSON.stringify(updates.slice(start, start + CHUNK))}::jsonb)
              as r(id uuid, name text) where v.id = r.id`,
        );
      }
    }
    const updated = await finish(UNIT, row, { ...target, input_config: config }, context, {
      mode: input.mode,
      values: held,
    });
    // Relabelled numbers have new base values, so numeric option axes get new signatures.
    if (input.mode === 'relabel' && held > 0) {
      const types = await db.execute<{ product_type_id: string }>(
        sql`select product_type_id from product_type_variant_attribute
          where attribute_id = ${row.id}::uuid and is_variant_selection`,
      );
      for (const type of types.rows) await deps.owners.recomputeSignatures(type.product_type_id);
    }
    return { applied: true, attribute: await present(updated), report: impact };
  }

  // -------------------------------------------------------------------------------------------
  // attribute.validate_existing

  type Held = {
    id: string;
    owner_product_id: string | null;
    owner_variant_id: string | null;
    plain_text: string | null;
    rich_text: Record<string, unknown> | null;
    numeric_value: string | null;
    date_value: string | null;
    date_time_value: string | null;
    file_asset_id: string | null;
    url_value: string | null;
    email_value: string | null;
  };

  function rawOf(row: AttributeRow, held: Held): unknown {
    switch (row.input_type) {
      case 'plain_text':
        return held.plain_text;
      case 'rich_text':
        return held.rich_text;
      case 'numeric':
        return held.numeric_value === null ? null : canonical(decimal(held.numeric_value));
      case 'date':
        return held.date_value;
      case 'date_time':
        return held.date_time_value === null
          ? null
          : new Date(held.date_time_value).toISOString().replace(/\.000Z$/, 'Z');
      case 'file':
        return held.file_asset_id === null ? null : encodePublicId('ast', held.file_asset_id);
      case 'url':
        return held.url_value;
      case 'email':
        return held.email_value;
      case 'dropdown':
      case 'multiselect':
      case 'swatch':
      case 'boolean':
      case 'reference':
      case 'multi_reference':
        return null;
    }
  }

  const reasonOf = (
    item: { code: string; details?: Record<string, unknown> | undefined } | undefined,
  ): string => {
    const reason = item?.details?.['reason'];
    return typeof reason === 'string' ? reason : (item?.code ?? 'INVALID');
  };

  const ownerOf = (held: { owner_product_id: string | null; owner_variant_id: string | null }) =>
    held.owner_product_id
      ? { type: 'product' as const, id: encodePublicId('prd', held.owner_product_id) }
      : { type: 'variant' as const, id: encodePublicId('var', held.owner_variant_id ?? '') };

  async function validateExisting(
    input: Parameters<OperationHandler<typeof attributeValidateExisting>>[0],
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    const row = await findAttribute(environment.id, input.id);
    const limit = input.first ?? 100;
    const items: {
      owner: { type: 'product' | 'variant'; id: string };
      value: unknown;
      reason: string;
      code: string;
    }[] = [];
    let invalidCount = 0;

    if (OWNED_TYPES.includes(row.input_type)) {
      let after = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        const batch = await db.execute<Held>(
          sql`select id, owner_product_id, owner_variant_id, plain_text, rich_text,
              numeric_value::text as numeric_value, date_value, date_time_value::text as date_time_value,
              file_asset_id, url_value, email_value::text as email_value
            from attribute_value
            where attribute_id = ${row.id}::uuid and id > ${after}::uuid
              and (owner_product_id is not null or owner_variant_id is not null)
            order by id limit 1000`,
        );
        if (batch.rows.length === 0) break;
        for (const held of batch.rows) {
          const raw = rawOf(row, held);
          try {
            await validateOwnedValue(
              { attribute: row, field: 'value', assets: deps.assets, store: deps.store },
              raw,
            );
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            invalidCount += 1;
            if (items.length < limit) {
              const first = error.items[0];
              items.push({
                owner: ownerOf(held),
                value: raw,
                reason: reasonOf(first),
                code: first?.code ?? 'INVALID',
              });
            }
          }
        }
        after = batch.rows[batch.rows.length - 1]?.id ?? after;
      }
    } else if (row.input_type === 'multiselect' || row.input_type === 'multi_reference') {
      const min = Number(row.input_config['min_values'] ?? 0);
      const max = Number(row.input_config['max_values'] ?? 100);
      const counted = await db.execute<{
        owner_product_id: string | null;
        owner_variant_id: string | null;
        n: number;
      }>(
        sql`select product_id as owner_product_id, null::uuid as owner_variant_id, count(*)::int as n
            from product_attribute_value where attribute_id = ${row.id}::uuid group by product_id
          union all
          select null::uuid, variant_id, count(*)::int
            from variant_attribute_value where attribute_id = ${row.id}::uuid group by variant_id`,
      );
      for (const entry of counted.rows) {
        const code = entry.n < min ? 'TOO_FEW_VALUES' : entry.n > max ? 'TOO_MANY_VALUES' : null;
        if (code === null) continue;
        invalidCount += 1;
        if (items.length < limit) {
          items.push({
            owner: ownerOf(entry),
            value: entry.n,
            reason: code === 'TOO_FEW_VALUES' ? 'below_min_values' : 'above_max_values',
            code,
          });
        }
      }
    }
    return { invalid_count: invalidCount, items };
  }

  return { convertInputType, changeUnit, validateExisting };
}
