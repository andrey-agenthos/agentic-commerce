import {
  attributeError,
  encodePublicId,
  type attributeValueFindDuplicates,
  type attributeValueMerge,
  type ImpactReport,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { assignmentTable, refreshUsage, uuidArray } from './assignment-store.js';
import { typeSignatures } from './owners.js';
import type { AttributeDependencies } from './ports.js';
import { valueSourceHash } from './present.js';
import { isPredefined } from './rules.js';
import {
  assertFamilyPermission,
  emit,
  environmentOf,
  findAttribute,
  findValue,
  invalid,
  writeAudit,
} from './support.js';
import { renumberValues } from './values.js';

// F06 §8.7 (merge, duplicate finder) and the value half of BR-F06-16 (delete with replacement,
// selection values). `value.handlers.ts` calls `deleteGuards` and `mergeInto` from `delete`.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type Counts = { products: number; variants: number; pages: number };
export type Collision = { product: string; variants: string[] };
type Flags = { dry_run?: boolean | undefined; confirm?: boolean | undefined };

export type MergeResult = {
  merged: boolean;
  target: string;
  merged_count: number;
  affected: Counts;
  impact: ImpactReport;
};

const attributeRef = (attribute: Pick<AttributeRow, 'id' | 'slug'>) => ({
  id: encodePublicId('atr', attribute.id),
  slug: attribute.slug,
});
const valueRef = (value: Pick<ValueRow, 'id' | 'slug' | 'name'>) => ({
  id: encodePublicId('atv', value.id),
  slug: value.slug,
  name: value.name,
});

export function valueMerge(deps: AttributeDependencies) {
  const engine = deps.schemaChange;

  // -------------------------------------------------------------------------------------------
  // what values are used by

  /** Owners holding any of the values, at both levels. */
  async function usageOf(valueIds: readonly string[]) {
    const ids = uuidArray(valueIds);
    const found = await db.execute<{
      products: number;
      variants: number;
      rows: number;
      published: number;
    }>(
      sql`select
        (select count(distinct product_id) from product_attribute_value where attribute_value_id = any(${ids}))::int as products,
        (select count(distinct variant_id) from variant_attribute_value where attribute_value_id = any(${ids}))::int as variants,
        ((select count(*) from product_attribute_value where attribute_value_id = any(${ids}))
          + (select count(*) from variant_attribute_value where attribute_value_id = any(${ids})))::int as rows,
        (select count(*) from product p where p.status = 'active' and p.id in (
            select product_id from product_attribute_value where attribute_value_id = any(${ids})
            union select product_id from variant_attribute_value where attribute_value_id = any(${ids})))::int as published`,
    );
    const row = found.rows[0];
    return {
      products: row?.products ?? 0,
      variants: row?.variants ?? 0,
      rows: row?.rows ?? 0,
      published: row?.published ?? 0,
    };
  }

  /** The types that use the attribute as a selection attribute. */
  async function selectionTypes(attributeId: string): Promise<string[]> {
    const rows = await db.execute<{ product_type_id: string }>(
      sql`select product_type_id from product_type_variant_attribute
        where attribute_id = ${attributeId}::uuid and is_variant_selection`,
    );
    return rows.rows.map((row) => row.product_type_id);
  }

  /** Variants that hold the value as a selection value, per BR-F06-16. */
  async function selectionUsage(attributeId: string, valueId: string) {
    const found = await db.execute<{ id: string; product_id: string }>(
      sql`select a.variant_id as id, a.product_id from variant_attribute_value a
        join product p on p.id = a.product_id
        join product_type_variant_attribute t on t.product_type_id = p.product_type_id
          and t.attribute_id = a.attribute_id and t.is_variant_selection
        where a.attribute_id = ${attributeId}::uuid and a.attribute_value_id = ${valueId}::uuid`,
    );
    return found.rows;
  }

  /** BR-F06-17: products whose variants would share a signature once sources count as the target. */
  async function collisionsOf(
    attributeId: string,
    remap: ReadonlyMap<string, string>,
  ): Promise<Collision[]> {
    const out: Collision[] = [];
    for (const typeId of await selectionTypes(attributeId)) {
      const signatures = await typeSignatures(typeId, { remap });
      const groups = new Map<string, { productId: string; variants: string[] }>();
      for (const [variantId, { productId, signature }] of signatures) {
        if (signature === null) continue;
        const key = `${productId}|${signature}`;
        const group = groups.get(key) ?? { productId, variants: [] };
        group.variants.push(variantId);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if (group.variants.length > 1) {
          out.push({
            product: encodePublicId('prd', group.productId),
            variants: group.variants.map((id) => encodePublicId('var', id)),
          });
        }
      }
    }
    return out;
  }

  async function reportOf(
    operation: string,
    attribute: AttributeRow,
    valueIds: readonly string[],
    usage: Awaited<ReturnType<typeof usageOf>>,
    extra: {
      blocking?: { code: string; details?: Record<string, unknown> }[];
      execution?: 'sync' | 'async';
      bulkOperationId?: string;
    } = {},
  ): Promise<ImpactReport> {
    const blocking = extra.blocking ?? [];
    return {
      operation,
      blocked: blocking.length > 0,
      blocking_reasons: blocking,
      affected: {
        product_types: (await selectionTypes(attribute.id)).length,
        products: usage.products,
        variants: usage.variants,
        pages: 0,
        assignments: usage.rows,
        owned_values_deleted: 0,
        published_products: usage.published,
      },
      references: await engine.references(attribute.environment_id, [attribute.id], valueIds),
      execution: extra.execution ?? 'sync',
      ...(extra.bulkOperationId ? { bulk_operation_id: extra.bulkOperationId } : {}),
      warnings: [],
    };
  }

  // -------------------------------------------------------------------------------------------
  // merge

  /**
   * Merges `sources` into `target` (§8.7). `operation` names what the caller reports: the merge
   * itself or a delete with a replacement. Without `confirm` nothing is written.
   */
  async function mergeInto(
    context: OperationContext,
    attribute: AttributeRow,
    target: ValueRow,
    sources: readonly ValueRow[],
    flags: Flags,
    operation = 'attribute_value.merge',
    input: Record<string, unknown> = {},
  ): Promise<MergeResult> {
    if (!isPredefined(attribute.input_type)) {
      throw invalid('attribute', 'merge_needs_predefined_values');
    }
    const sourceIds = sources.map((source) => source.id);
    if (sourceIds.includes(target.id)) throw invalid('sources', 'target_in_sources');
    if (new Set(sourceIds).size !== sourceIds.length) throw invalid('sources', 'duplicate');
    await engine.assertUnlocked(context, [{ kind: 'attribute', id: attribute.id }]);

    const usage = await usageOf(sourceIds);
    const affected: Counts = { products: usage.products, variants: usage.variants, pages: 0 };
    const remap = new Map(sourceIds.map((id) => [id, target.id] as const));
    const collisions = await collisionsOf(attribute.id, remap);
    const blocking =
      collisions.length > 0
        ? [
            {
              code: 'MERGE_WOULD_DUPLICATE_VARIANTS',
              details: { collisions: collisions.slice(0, 100) },
            },
          ]
        : [];
    const dry = flags.dry_run === true;
    if (!dry && collisions.length > 0) {
      throw attributeError('MERGE_WOULD_DUPLICATE_VARIANTS', 'sources', {
        collisions: collisions.slice(0, 100),
      });
    }
    const preview = async (extra: Parameters<typeof reportOf>[4] = {}) =>
      reportOf(operation, attribute, [...sourceIds, target.id], usage, { blocking, ...extra });
    const result = (merged: boolean, impact: ImpactReport): MergeResult => ({
      merged,
      target: encodePublicId('atv', target.id),
      merged_count: merged ? sources.length : 0,
      affected,
      impact,
    });
    if (dry || flags.confirm !== true) return result(false, await preview());

    if (engine.isAsync(context, usage.rows)) {
      const id = await engine.queueChange(context, {
        operation,
        input,
        scopes: [{ kind: 'attribute', id: attribute.id }],
        affected: usage.rows,
      });
      return result(false, await preview({ execution: 'async', bulkOperationId: id }));
    }

    await rewriteAssignments(attribute, target, sourceIds);
    await foldMetadata(target, sources);
    for (const source of sources) {
      if (source.swatch_asset_id) await deps.assets.recordUsage(source.id, null);
    }
    await db.execute(
      sql`update attribute set value_count = value_count - ${sources.length} where id = ${attribute.id}::uuid`,
    );
    await renumberValues(attribute.id);
    await replaceInDefault(attribute, sources, target);
    await refreshUsage([target.id]);
    // Cannot collide: checked above.
    for (const typeId of await selectionTypes(attribute.id)) {
      await deps.owners.recomputeSignatures(typeId);
    }

    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'attribute', id: attribute.id, display: attribute.name },
      context: {
        target: target.id,
        sources: sourceIds,
        affected,
      },
    });
    await emit(context, 'attribute.values_merged', attribute.id, {
      attribute: attributeRef(attribute),
      target: valueRef(target),
      sources: sources.map(valueRef),
      affected,
    });
    return result(true, await preview());
  }

  /** §8.7: owners already holding the target drop the source row, the others are re-pointed. */
  async function rewriteAssignments(
    attribute: AttributeRow,
    target: ValueRow,
    sourceIds: readonly string[],
  ): Promise<void> {
    const sources = uuidArray(sourceIds);
    for (const kind of ['product', 'variant'] as const) {
      const table = assignmentTable(kind);
      const parent = kind === 'variant' ? sql`, product_id` : sql``;
      const moved = await db.execute<{ owner: string }>(
        sql`insert into ${table.name} (environment_id, ${table.owner}${parent}, attribute_id, attribute_value_id, sort_order)
          select environment_id, ${table.owner}${parent}, attribute_id, ${target.id}::uuid, min(sort_order)
          from ${table.name}
          where attribute_id = ${attribute.id}::uuid
            and attribute_value_id = any(${sources} || array[${target.id}::uuid])
          group by environment_id, ${table.owner}${parent}, attribute_id
          having bool_or(attribute_value_id = any(${sources}))
          on conflict (${table.owner}, attribute_id, attribute_value_id)
            do update set sort_order = least(${table.name}.sort_order, excluded.sort_order)
          returning ${table.owner} as owner`,
      );
      await db.execute(sql`delete from ${table.name} where attribute_value_id = any(${sources})`);
      if (attribute.input_type === 'multiselect' && moved.rows.length > 0) {
        await db.execute(
          sql`update ${table.name} t set sort_order = r.pos
            from (select ${table.owner} as owner, attribute_value_id,
                    row_number() over (partition by ${table.owner} order by sort_order, created_at, attribute_value_id) - 1 as pos
                  from ${table.name}
                  where attribute_id = ${attribute.id}::uuid
                    and ${table.owner} = any(${uuidArray(moved.rows.map((row) => row.owner))})) r
            where t.${table.owner} = r.owner and t.attribute_value_id = r.attribute_value_id
              and t.attribute_id = ${attribute.id}::uuid and t.sort_order <> r.pos`,
        );
      }
    }
  }

  /** Slugs, translations and the external reference of the sources pass to the target (§8.7). */
  async function foldMetadata(target: ValueRow, sources: readonly ValueRow[]): Promise<void> {
    const slugs = [
      ...target.previous_slugs,
      ...sources.flatMap((source) => [source.slug, ...source.previous_slugs]),
    ].filter((slug): slug is string => slug !== null && slug !== target.slug);
    const previous = [...new Set(slugs)].slice(-10);
    const ids = uuidArray(sources.map((source) => source.id));
    // A locale the target lacks takes the first source's text, as a draft to review.
    await db.execute(
      sql`insert into attribute_value_translation
          (environment_id, attribute_value_id, locale, name, plain_text, rich_text,
           rich_text_plaintext, translated_by, status, source_hash)
        select distinct on (t.locale) t.environment_id, ${target.id}::uuid, t.locale, t.name, t.plain_text,
          t.rich_text, t.rich_text_plaintext, t.translated_by, 'draft', ${valueSourceHash(target)}
        from attribute_value_translation t
        where t.attribute_value_id = any(${ids})
          and not exists (select 1 from attribute_value_translation x
            where x.attribute_value_id = ${target.id}::uuid and x.locale = t.locale)
        order by t.locale, t.updated_at`,
    );
    const external =
      target.external_reference === null
        ? (sources.find((source) => source.external_reference !== null)?.external_reference ?? null)
        : null;
    // The sources go first, so their external reference does not clash with the target's.
    await db.delete(schema.attributeValue).where(sql`${schema.attributeValue.id} = any(${ids})`);
    await db
      .update(schema.attributeValue)
      .set({
        previous_slugs: previous,
        ...(external === null ? {} : { external_reference: external }),
        version: sql`${schema.attributeValue.version} + 1`,
      })
      .where(sql`${schema.attributeValue.id} = ${target.id}`);
  }

  /** A default that names a merged value names the target. */
  async function replaceInDefault(
    attribute: AttributeRow,
    sources: readonly ValueRow[],
    target: ValueRow,
  ): Promise<void> {
    if (!attribute.default_value) return;
    let text = JSON.stringify(attribute.default_value);
    for (const source of sources) {
      text = text.replaceAll(encodePublicId('atv', source.id), encodePublicId('atv', target.id));
    }
    if (text === JSON.stringify(attribute.default_value)) return;
    await db
      .update(schema.attribute)
      .set({ default_value: JSON.parse(text) as Record<string, unknown> })
      .where(sql`${schema.attribute.id} = ${attribute.id}`);
  }

  // -------------------------------------------------------------------------------------------
  // delete guards (BR-F06-16)

  /**
   * What deleting a value without replacement must respect: the value is not a selection value
   * of any variant, and the owners that hold it are named. Returns the usage for the report.
   */
  async function deleteGuards(attribute: AttributeRow, value: ValueRow) {
    const usage = await usageOf([value.id]);
    const selection = await selectionUsage(attribute.id, value.id);
    const blocking: { code: string; details?: Record<string, unknown> }[] = [];
    if (selection.length > 0) {
      blocking.push({
        code: 'VALUE_IN_USE_AS_SELECTION',
        details: {
          variants: selection.length,
          products: [
            ...new Set(selection.map((row) => encodePublicId('prd', row.product_id))),
          ].slice(0, 100),
        },
      });
    }
    return { usage, selection, blocking };
  }

  // -------------------------------------------------------------------------------------------
  // duplicate finder (§8.7)

  type Candidate = Pick<
    ValueRow,
    'id' | 'name' | 'slug' | 'swatch_hex' | 'usage_count' | 'sort_order'
  >;

  const normalizeForMatch = (name: string) =>
    name
      .normalize('NFKD')
      .replaceAll(/\p{M}/gu, '')
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();

  /** Levenshtein distance, giving up above `max`. */
  function within(a: string, b: string, max: number): boolean {
    if (Math.abs(a.length - b.length) > max) return false;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        const value = Math.min(
          (previous[j] ?? 0) + 1,
          (row[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + cost,
        );
        row.push(value);
        best = Math.min(best, value);
      }
      if (best > max) return false;
      previous = row;
    }
    return (previous[b.length] ?? max + 1) <= max;
  }

  /** Union-find groups of candidates linked by `linked`. */
  function groupBy(
    values: readonly Candidate[],
    linked: (a: Candidate, b: Candidate) => boolean,
    keyOf?: (value: Candidate) => string | null,
  ): Candidate[][] {
    const parent = values.map((_, index) => index);
    const find = (i: number): number => {
      let root = i;
      while ((parent[root] ?? root) !== root) root = parent[root] ?? root;
      return root;
    };
    if (keyOf) {
      const seen = new Map<string, number>();
      values.forEach((value, index) => {
        const key = keyOf(value);
        if (key === null) return;
        const first = seen.get(key);
        if (first === undefined) seen.set(key, index);
        else parent[find(index)] = find(first);
      });
    } else {
      for (let i = 0; i < values.length; i++) {
        for (let j = i + 1; j < values.length; j++) {
          const a = values[i];
          const b = values[j];
          if (a && b && linked(a, b)) parent[find(j)] = find(i);
        }
      }
    }
    const groups = new Map<number, Candidate[]>();
    values.forEach((value, index) => {
      const root = find(index);
      groups.set(root, [...(groups.get(root) ?? []), value]);
    });
    return [...groups.values()].filter((group) => group.length > 1);
  }

  const findDuplicates = (async (input, context) => {
    const environment = environmentOf(context);
    const attribute = await findAttribute(environment.id, input.attribute, {
      field: 'attribute',
    });
    assertFamilyPermission(context, attribute.attribute_type);
    if (!isPredefined(attribute.input_type)) {
      throw invalid('attribute', 'merge_needs_predefined_values');
    }
    const strategies = input.strategy ?? ['normalized_name', 'fuzzy', 'swatch_hex'];
    const values: Candidate[] = await db
      .select({
        id: schema.attributeValue.id,
        name: schema.attributeValue.name,
        slug: schema.attributeValue.slug,
        swatch_hex: schema.attributeValue.swatch_hex,
        usage_count: schema.attributeValue.usage_count,
        sort_order: schema.attributeValue.sort_order,
      })
      .from(schema.attributeValue)
      .where(sql`${schema.attributeValue.attribute_id} = ${attribute.id}`)
      .orderBy(schema.attributeValue.sort_order);
    const norm = new Map(values.map((value) => [value.id, normalizeForMatch(value.name)] as const));
    const groups: { reason: (typeof strategies)[number]; values: Candidate[] }[] = [];
    if (strategies.includes('normalized_name')) {
      for (const group of groupBy(
        values,
        () => false,
        (value) => norm.get(value.id) ?? null,
      )) {
        groups.push({ reason: 'normalized_name', values: group });
      }
    }
    if (strategies.includes('fuzzy')) {
      const long = values.filter((value) => (norm.get(value.id) ?? '').length >= 5);
      const exact = new Set(groups.flatMap((group) => group.values.map((value) => value.id)));
      for (const group of groupBy(long, (a, b) =>
        within(norm.get(a.id) ?? '', norm.get(b.id) ?? '', 2),
      )) {
        // Names that already match exactly are reported once, as `normalized_name`.
        if (group.every((value) => exact.has(value.id)) && groups.length > 0) {
          const names = new Set(group.map((value) => norm.get(value.id)));
          if (names.size === 1) continue;
        }
        groups.push({ reason: 'fuzzy', values: group });
      }
    }
    if (strategies.includes('swatch_hex') && attribute.input_type === 'swatch') {
      for (const group of groupBy(
        values,
        () => false,
        (value) => value.swatch_hex,
      )) {
        groups.push({ reason: 'swatch_hex', values: group });
      }
    }
    return {
      groups: groups.map((group) => {
        const ordered = [...group.values].sort(
          (a, b) => b.usage_count - a.usage_count || a.sort_order - b.sort_order,
        );
        return {
          reason: group.reason,
          suggested_target: encodePublicId('atv', ordered[0]?.id ?? ''),
          values: ordered.map((value) => ({
            id: encodePublicId('atv', value.id),
            name: value.name,
            slug: value.slug,
            swatch_hex: value.swatch_hex,
            usage_count: value.usage_count,
          })),
        };
      }),
    };
  }) satisfies OperationHandler<typeof attributeValueFindDuplicates>;

  // -------------------------------------------------------------------------------------------
  // the merge operation

  const merge = (async (input, context) => {
    const environment = environmentOf(context);
    const attribute = await findAttribute(environment.id, input.attribute, {
      lock: true,
      field: 'attribute',
    });
    assertFamilyPermission(context, attribute.attribute_type);
    if (attribute.input_type === 'boolean') throw attributeError('SYSTEM_VALUE');
    const target = await findValue(environment.id, attribute, input.target, {
      lock: true,
      field: 'target',
    });
    const sources: ValueRow[] = [];
    for (const [index, ref] of input.sources.entries()) {
      sources.push(
        await findValue(environment.id, attribute, ref, {
          lock: true,
          field: `sources[${String(index)}]`,
        }),
      );
    }
    if (target.is_archived && sources.some((source) => !source.is_archived)) {
      // Merging into an archived value would hide it from the pickers that hold it (BR-F06-15).
      throw attributeError('VALUE_ARCHIVED', 'target');
    }
    return mergeInto(context, attribute, target, sources, input, 'attribute_value.merge', {
      attribute: input.attribute,
      target: input.target,
      sources: input.sources,
    });
  }) satisfies OperationHandler<typeof attributeValueMerge>;

  // Jobs run the same handler again.
  engine.register('attribute_value.merge', (input, context) =>
    merge(input as Parameters<typeof merge>[0], context),
  );

  return { merge, findDuplicates, mergeInto, deleteGuards, reportOf, usageOf, selectionTypes };
}

export type ValueMerge = ReturnType<typeof valueMerge>;
