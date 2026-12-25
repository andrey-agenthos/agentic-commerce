import {
  ApiError,
  assertExpectedVersion,
  attributeError,
  encodePublicId,
  resolveList,
  type ImpactReport,
  type ListSpec,
  type attributeValueArchive,
  type attributeValueBulkCreate,
  type attributeValueBulkDelete,
  type attributeValueCreate,
  type attributeValueDelete,
  type attributeValueList,
  type attributeValueReorder,
  type attributeValueTranslate,
  type attributeValueUnarchive,
  type attributeValueUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { AttributeDependencies } from './ports.js';
import {
  loadAttributeTranslations,
  loadValueTranslations,
  presentAttribute,
  presentValue,
  valueSourceHash,
} from './present.js';
import {
  freeSlug,
  isPredefined,
  MAX_SLUG_LENGTH,
  normalizeName,
  slugBase,
  SLUG_FORMAT,
} from './rules.js';
import { predicateToSql, type FilterColumns } from './sql-filter.js';
import {
  assertFamilyPermission,
  diffFields,
  emit,
  environmentOf,
  findAttribute,
  findValue,
  findValueWithAttribute,
  invalid,
  notFound,
  omit,
  valueEventData,
  writeAudit,
} from './support.js';
import { valueMerge } from './value-merge.js';
import { insertChoiceValues, renumberValues, resolveSwatch } from './values.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

const LIST_SPEC: ListSpec = {
  filters: {
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    is_archived: ['eq'],
    usage_count: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
  },
  sortable: ['sort_order', 'name', 'usage_count', 'created_at'],
  defaultSort: [{ field: 'sort_order' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort_order: sql`sort_order`,
  name: sql`name_key`,
  usage_count: sql`usage_count`,
  created_at: sql`created_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'atv' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  slug: { expr: sql`slug`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  is_archived: { expr: sql`is_archived`, type: 'boolean' },
  usage_count: { expr: sql`usage_count`, type: 'number' },
};

const VALUE_CHANGE_FIELDS = [
  'name',
  'slug',
  'swatch_hex',
  'swatch_asset_id',
  'external_reference',
  'is_archived',
  'metadata',
] as const;

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export function valueHandlers(deps: AttributeDependencies) {
  const attributeRef = (attribute: AttributeRow) => ({
    id: encodePublicId('atr', attribute.id),
    slug: attribute.slug,
  });

  async function presentMany(rows: readonly ValueRow[]) {
    const translations = await loadValueTranslations(rows.map((r) => r.id));
    return rows.map((row) => presentValue(row, translations.get(row.id) ?? []));
  }

  function assertPredefined(attribute: AttributeRow, systemValueError: boolean) {
    if (attribute.input_type === 'boolean' && systemValueError)
      throw attributeError('SYSTEM_VALUE');
    if (!isPredefined(attribute.input_type) && attribute.input_type !== 'boolean') {
      throw invalid('attribute', 'values_are_not_predefined');
    }
  }

  async function emitCreated(
    context: OperationContext,
    attribute: AttributeRow,
    value: ValueRow,
    source: 'admin' | 'inline' | 'import' | 'reference' = 'admin',
  ) {
    await emit(context, 'attribute.value.created', value.id, {
      attribute: attributeRef(attribute),
      value: valueEventData(value),
      source,
    });
  }

  async function emitUpdated(
    context: OperationContext,
    attribute: AttributeRow,
    before: ValueRow,
    after: ValueRow,
  ) {
    await emit(
      context,
      'attribute.value.updated',
      after.id,
      { attribute: attributeRef(attribute), value: valueEventData(after) },
      diffFields(before, after, VALUE_CHANGE_FIELDS),
    );
  }

  async function bumpAttribute(attributeId: string, context: OperationContext) {
    await db.execute(sql`update attribute set version = version + 1, updated_at = now(),
      updated_by_type = ${context.principal.actor.type}, updated_by_id = ${context.principal.actor.id}
      where id = ${attributeId}`);
  }

  // -------------------------------------------------------------------------------------------
  // update / archive / delete bodies, shared with the bulk forms

  const merges = valueMerge(deps);

  async function deleteValue(
    environmentId: string,
    attribute: AttributeRow,
    value: ValueRow,
    flags: {
      dry_run?: boolean | undefined;
      confirm?: boolean | undefined;
      replacement_value_id?: string | undefined;
    },
    context: OperationContext,
  ): Promise<{
    deleted: boolean;
    usage_count: number;
    impact?: ImpactReport;
    replaced_by?: string;
  }> {
    if (attribute.input_type === 'boolean') throw attributeError('SYSTEM_VALUE');
    await deps.schemaChange.assertUnlocked(context, [{ kind: 'attribute', id: attribute.id }]);
    if (flags.replacement_value_id !== undefined) {
      // BR-F06-16: a delete with a replacement is a merge into it.
      const replacement = await findValue(environmentId, attribute, flags.replacement_value_id, {
        lock: true,
        field: 'replacement_value_id',
      });
      const merged = await merges.mergeInto(
        context,
        attribute,
        replacement,
        [value],
        flags,
        'attribute_value.delete',
        {
          id: encodePublicId('atv', value.id),
          attribute: encodePublicId('atr', attribute.id),
          replacement_value_id: flags.replacement_value_id,
        },
      );
      return {
        deleted: merged.merged,
        usage_count: value.usage_count,
        impact: merged.impact,
        replaced_by: merged.target,
      };
    }
    const guards = await merges.deleteGuards(attribute, value);
    const usage = value.usage_count;
    if (flags.dry_run === true) {
      return {
        deleted: false,
        usage_count: usage,
        impact: await merges.reportOf(
          'attribute_value.delete',
          attribute,
          [value.id],
          guards.usage,
          {
            blocking: guards.blocking,
          },
        ),
      };
    }
    if (guards.blocking.length > 0) {
      throw attributeError('VALUE_IN_USE_AS_SELECTION', 'id', guards.blocking[0]?.details);
    }
    if (usage > 0 && flags.confirm !== true) {
      throw new ApiError({
        code: 'DEPENDENCY',
        details: {
          usage_count: usage,
          products: guards.usage.products,
          variants: guards.usage.variants,
          pages: guards.usage.pages,
        },
      });
    }
    await db.delete(schema.attributeValue).where(eq(schema.attributeValue.id, value.id));
    await renumberValues(attribute.id);
    await db.execute(
      sql`update attribute set value_count = value_count - 1 where id = ${attribute.id}`,
    );
    // A default that points at the value goes with it.
    const publicId = encodePublicId('atv', value.id);
    if (attribute.default_value && JSON.stringify(attribute.default_value).includes(publicId)) {
      const remaining = remainingDefault(attribute, publicId);
      await db
        .update(schema.attribute)
        .set({ default_value: remaining })
        .where(eq(schema.attribute.id, attribute.id));
    }
    await writeAudit(deps.audit, context, {
      operation: 'attribute_value.delete',
      action: 'delete',
      resource: {
        type: 'attribute_value',
        id: value.id,
        display: value.name,
        parent: { type: 'attribute', id: attribute.id },
      },
      before: value,
      after: null,
      context: {
        affected: {
          products: guards.usage.products,
          variants: guards.usage.variants,
          pages: guards.usage.pages,
        },
      },
    });
    await emit(context, 'attribute.value.deleted', value.id, {
      attribute: attributeRef(attribute),
      value: { id: publicId, slug: value.slug, name: value.name },
      reason: 'admin',
      affected: {
        products: guards.usage.products,
        variants: guards.usage.variants,
        pages: guards.usage.pages,
      },
    });
    return { deleted: true, usage_count: usage };
  }

  function remainingDefault(
    attribute: AttributeRow,
    publicId: string,
  ): Record<string, unknown> | null {
    const current = attribute.default_value as Record<
      string,
      { value?: string; values?: string[] }
    > | null;
    const body = current?.[attribute.input_type];
    if (!body) return null;
    if (attribute.input_type === 'multiselect') {
      const values = (body.values ?? []).filter((id) => id !== publicId);
      return values.length > 0 ? { multiselect: { values } } : null;
    }
    return body.value === publicId ? null : attribute.default_value;
  }

  async function setArchived(
    context: OperationContext,
    attribute: AttributeRow,
    refs: readonly string[],
    archived: boolean,
  ): Promise<ValueRow[]> {
    const environment = environmentOf(context);
    if (attribute.input_type === 'boolean') throw attributeError('SYSTEM_VALUE', 'ids');
    assertPredefined(attribute, false);
    const out: ValueRow[] = [];
    for (const ref of refs) {
      const value = await findValue(environment.id, attribute, ref, { lock: true, field: 'ids' });
      if (value.is_archived === archived) {
        out.push(value);
        continue;
      }
      const [updated] = await db
        .update(schema.attributeValue)
        .set({
          is_archived: archived,
          version: sql`${schema.attributeValue.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.attributeValue.id, value.id))
        .returning();
      if (!updated) throw notFound('ids');
      await emitUpdated(context, attribute, value, updated);
      out.push(updated);
    }
    await writeAudit(deps.audit, context, {
      operation: archived ? 'attribute_value.archive' : 'attribute_value.unarchive',
      action: 'update',
      resource: { type: 'attribute', id: attribute.id, display: attribute.name },
      context: { values: out.map((v) => v.id), items_count: out.length },
    });
    return out;
  }

  async function translateValue(
    context: OperationContext,
    attribute: AttributeRow,
    value: ValueRow,
    input: {
      locale: string;
      name: string;
      status?: 'draft' | 'published' | undefined;
      translated_by?: 'human' | 'machine' | undefined;
    },
  ) {
    const environment = environmentOf(context);
    if (!(await deps.locales.isEnabled(input.locale)))
      throw invalid('locale', 'locale_not_enabled');
    const written = {
      name: input.name,
      status: input.status ?? 'published',
      translated_by: input.translated_by ?? 'human',
      source_hash: valueSourceHash(value),
      updated_at: new Date(),
    };
    const [saved] = await db
      .insert(schema.attributeValueTranslation)
      .values({
        environment_id: environment.id,
        attribute_value_id: value.id,
        locale: input.locale,
        ...written,
      })
      .onConflictDoUpdate({
        target: [
          schema.attributeValueTranslation.attribute_value_id,
          schema.attributeValueTranslation.locale,
        ],
        set: written,
      })
      .returning();
    if (!saved) throw notFound();
    await writeAudit(deps.audit, context, {
      operation: 'attribute_value.translate',
      action: 'update',
      resource: {
        type: 'attribute_value',
        id: value.id,
        display: value.name,
        parent: { type: 'attribute', id: attribute.id },
      },
      after: { locale: input.locale, name: input.name },
    });
    return {
      locale: saved.locale,
      name: saved.name,
      status: saved.status,
      translated_by: saved.translated_by,
      is_outdated: false,
    };
  }

  // -------------------------------------------------------------------------------------------

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        field: 'attribute',
      });
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'attribute_value.list',
        attribute: attribute.id,
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<ValueRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from attribute_value
        where environment_id = ${environment.id} and attribute_id = ${attribute.id}
          and slug is not null
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{
          n: string;
        }>(sql`select count(*)::text as n from attribute_value
          where environment_id = ${environment.id} and attribute_id = ${attribute.id} and slug is not null
            and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentMany(page.items),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof attributeValueList>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      assertPredefined(attribute, true);
      const { position } = input;
      const fields = omit(input, 'attribute', 'position');
      const result = await insertChoiceValues(context, attribute, [fields], deps.assets, {
        position,
        skipExisting: false,
        fieldPrefix: () => '',
        collectErrors: false,
      });
      const created = result.created[0];
      if (!created) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'attribute_value.create',
        action: 'create',
        resource: {
          type: 'attribute_value',
          id: created.id,
          display: created.name,
          parent: { type: 'attribute', id: attribute.id },
        },
        before: null,
        after: created,
      });
      await emitCreated(context, attribute, created);
      return (await presentMany([created]))[0] as ReturnType<typeof presentValue>;
    }) satisfies OperationHandler<typeof attributeValueCreate>,

    bulkCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      assertPredefined(attribute, true);
      const result = await insertChoiceValues(context, attribute, input.items, deps.assets, {
        skipExisting: input.skip_existing,
        fieldPrefix: (index) => `items[${String(index)}].`,
        collectErrors: true,
      });
      for (const created of result.created) await emitCreated(context, attribute, created);
      if (result.created.length > 0) {
        await writeAudit(deps.audit, context, {
          operation: 'attribute_value.bulk_create',
          action: 'create',
          resource: { type: 'attribute', id: attribute.id, display: attribute.name },
          context: {
            items_count: result.created.length,
            skipped_count: result.skipped.length,
            values: result.created.slice(0, 100).map((v) => v.id),
          },
        });
      }
      return {
        created: await presentMany(result.created),
        skipped: result.skipped.map((entry) => ({
          index: entry.index,
          name: entry.name,
          existing_id: encodePublicId('atv', entry.existing_id),
        })),
        errors: result.rejected,
      };
    }) satisfies OperationHandler<typeof attributeValueBulkCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const { attribute, value } = await findValueWithAttribute(
        environment.id,
        input.id,
        input.attribute,
        {
          lock: true,
        },
      );
      assertFamilyPermission(context, attribute.attribute_type);
      assertExpectedVersion(value.version, input.expected_version);
      const changes: Partial<typeof schema.attributeValue.$inferInsert> = {};

      if (input.name !== undefined) {
        const name = input.name.normalize('NFC').trim().replace(/\s+/g, ' ');
        if (name === '') throw invalid('name', 'blank');
        if (normalizeName(name) !== normalizeName(value.name)) {
          const dup = await db.execute(sql`select 1 from attribute_value
            where attribute_id = ${attribute.id} and id <> ${value.id}
              and value_kind in ('dropdown','multiselect','swatch','boolean') and lower(name) = ${name.toLowerCase()} limit 1`);
          if (dup.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        changes.name = name.slice(0, 255);
      }

      // BR-F06-11: a rename keeps the slug unless asked; the old slug stays resolvable.
      if (input.slug !== undefined && input.regenerate_slug === true) {
        throw invalid('slug', 'slug_and_regenerate_slug_conflict');
      }
      let newSlug: string | undefined;
      if (attribute.input_type === 'boolean') {
        if (input.slug !== undefined || input.regenerate_slug)
          throw attributeError('SYSTEM_VALUE', 'slug');
      } else if (input.slug !== undefined) {
        if (!SLUG_FORMAT.test(input.slug) || input.slug.length > MAX_SLUG_LENGTH) {
          throw invalid('slug', 'invalid_slug');
        }
        newSlug = input.slug;
      } else if (input.regenerate_slug === true) {
        const base = slugBase(changes.name ?? value.name, 'value');
        newSlug = await freeSlug(base, async (candidate) => {
          if (candidate === value.slug) return false;
          const taken = await db.execute(sql`select 1 from attribute_value
            where attribute_id = ${attribute.id} and id <> ${value.id} and slug = ${candidate} limit 1`);
          return taken.rows.length > 0;
        });
      }
      if (newSlug !== undefined && newSlug !== value.slug) {
        const clash = await db.execute(sql`select 1 from attribute_value
          where attribute_id = ${attribute.id} and id <> ${value.id} and slug = ${newSlug} limit 1`);
        if (clash.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        changes.slug = newSlug;
        changes.previous_slugs = [
          ...(value.slug ? [value.slug] : []),
          ...value.previous_slugs.filter((s) => s !== newSlug),
        ].slice(0, 10);
        // E26: a current slug beats the old slug of another value.
        await db.execute(sql`update attribute_value set previous_slugs = array_remove(previous_slugs, ${newSlug})
          where attribute_id = ${attribute.id} and id <> ${value.id} and ${newSlug} = any(previous_slugs)`);
      }

      if (input.swatch_hex !== undefined || input.swatch_asset !== undefined) {
        if (attribute.input_type !== 'swatch')
          throw invalid('swatch_hex', 'not_a_swatch_attribute');
        const resolved = await resolveSwatch(
          attribute,
          {
            hex: input.swatch_hex === undefined ? value.swatch_hex : input.swatch_hex,
            asset:
              input.swatch_asset === undefined
                ? value.swatch_asset_id
                  ? encodePublicId('ast', value.swatch_asset_id)
                  : null
                : input.swatch_asset,
          },
          deps.assets,
          '',
        );
        changes.swatch_hex = resolved.hex;
        changes.swatch_asset_id = resolved.assetId;
      }
      if (input.external_reference !== undefined) {
        if (input.external_reference !== null) {
          const clash = await db.execute(sql`select 1 from attribute_value
            where attribute_id = ${attribute.id} and id <> ${value.id}
              and external_reference = ${input.external_reference} limit 1`);
          if (clash.rows.length > 0)
            throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
        }
        changes.external_reference = input.external_reference;
      }
      if (input.metadata !== undefined) changes.metadata = input.metadata;
      if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;

      const merged = { ...value, ...changes } as ValueRow;
      if (Object.keys(diffFields(value, merged, VALUE_CHANGE_FIELDS)).length === 0) {
        return (await presentMany([value]))[0] as ReturnType<typeof presentValue>;
      }
      const [updated] = await db
        .update(schema.attributeValue)
        .set({
          ...changes,
          version: sql`${schema.attributeValue.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.attributeValue.id, value.id))
        .returning();
      if (!updated) throw notFound();
      if (changes.swatch_asset_id !== undefined) {
        await deps.assets.recordUsage(updated.id, updated.swatch_asset_id);
      }
      await writeAudit(deps.audit, context, {
        operation: 'attribute_value.update',
        action: 'update',
        resource: {
          type: 'attribute_value',
          id: updated.id,
          display: updated.name,
          parent: { type: 'attribute', id: attribute.id },
        },
        before: value,
        after: updated,
      });
      await emitUpdated(context, attribute, value, updated);
      return (await presentMany([updated]))[0] as ReturnType<typeof presentValue>;
    }) satisfies OperationHandler<typeof attributeValueUpdate>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      assertPredefined(attribute, true);
      if ((input.moves === undefined) === (input.ordered_ids === undefined)) {
        throw invalid('moves', 'exactly_one_of_moves_or_ordered_ids');
      }
      const rows = await db
        .select({ id: schema.attributeValue.id })
        .from(schema.attributeValue)
        .where(eq(schema.attributeValue.attribute_id, attribute.id))
        .orderBy(
          schema.attributeValue.sort_order,
          schema.attributeValue.created_at,
          schema.attributeValue.id,
        );
      let order = rows.map((r) => r.id);
      const known = new Set(order);
      const resolve = async (ref: string, field: string) => {
        const value = await findValue(environment.id, attribute, ref, { field });
        if (!known.has(value.id)) throw invalid(field, 'not_a_value_of_attribute');
        return value.id;
      };
      if (input.ordered_ids) {
        const first: string[] = [];
        for (const [index, ref] of input.ordered_ids.entries()) {
          const id = await resolve(ref, `ordered_ids[${String(index)}]`);
          if (first.includes(id)) throw invalid(`ordered_ids[${String(index)}]`, 'duplicate');
          first.push(id);
        }
        const rest = order.filter((id) => !first.includes(id));
        order = [...first, ...rest];
      } else if (input.moves) {
        for (const [index, move] of input.moves.entries()) {
          const id = await resolve(move.id, `moves[${String(index)}].id`);
          order = order.filter((existing) => existing !== id);
          order.splice(Math.min(move.position, order.length), 0, id);
        }
      }
      await db.execute(sql`update attribute_value v set sort_order = o.ord - 1
        from jsonb_array_elements_text(${JSON.stringify(order)}::jsonb) with ordinality as o(id, ord)
        where v.id = o.id::uuid and v.attribute_id = ${attribute.id} and v.sort_order <> o.ord - 1`);
      await bumpAttribute(attribute.id, context);
      const refreshed = await findAttribute(environment.id, encodePublicId('atr', attribute.id));
      await writeAudit(deps.audit, context, {
        operation: 'attribute_value.reorder',
        action: 'update',
        resource: { type: 'attribute', id: attribute.id, display: attribute.name },
        context: { items_count: order.length },
      });
      await emit(context, 'attribute.updated', attribute.id, await snapshotOf(refreshed), {
        value_order: [null, 'reordered'],
      });
      return { attribute_id: encodePublicId('atr', attribute.id), count: order.length };
    }) satisfies OperationHandler<typeof attributeValueReorder>,

    archive: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      return { items: await presentMany(await setArchived(context, attribute, input.ids, true)) };
    }) satisfies OperationHandler<typeof attributeValueArchive>,

    unarchive: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      return { items: await presentMany(await setArchived(context, attribute, input.ids, false)) };
    }) satisfies OperationHandler<typeof attributeValueUnarchive>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const { attribute, value } = await findValueWithAttribute(
        environment.id,
        input.id,
        input.attribute,
        {
          lock: true,
        },
      );
      assertFamilyPermission(context, attribute.attribute_type);
      return deleteValue(environment.id, attribute, value, input, context);
    }) satisfies OperationHandler<typeof attributeValueDelete>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      const attribute = await findAttribute(environment.id, input.attribute, {
        lock: true,
        field: 'attribute',
      });
      assertFamilyPermission(context, attribute.attribute_type);
      const deleted: string[] = [];
      const blocked: { id: string; code: string }[] = [];
      for (const ref of input.ids) {
        try {
          const value = await findValue(environment.id, attribute, ref, {
            lock: true,
            field: 'ids',
          });
          const fresh = await findAttribute(environment.id, encodePublicId('atr', attribute.id));
          const result = await db.transaction(() =>
            deleteValue(
              environment.id,
              fresh,
              value,
              { dry_run: !input.confirm, confirm: input.confirm },
              context,
            ),
          );
          if (result.deleted) deleted.push(encodePublicId('atv', value.id));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          blocked.push({ id: ref, code: error.items[0]?.code ?? 'INVALID' });
        }
      }
      return { deleted_ids: deleted, blocked };
    }) satisfies OperationHandler<typeof attributeValueBulkDelete>,

    merge: merges.merge,
    findDuplicates: merges.findDuplicates,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const { attribute, value } = await findValueWithAttribute(
        environment.id,
        input.id,
        input.attribute,
      );
      assertFamilyPermission(context, attribute.attribute_type);
      if (attribute.input_type === 'boolean' || isPredefined(attribute.input_type)) {
        return translateValue(context, attribute, value, input);
      }
      throw invalid('id', 'not_translatable');
    }) satisfies OperationHandler<typeof attributeValueTranslate>,
  };

  async function snapshotOf(row: AttributeRow) {
    const translations = await loadAttributeTranslations([row.id]);
    return omit(presentAttribute(row, translations.get(row.id) ?? []), 'private_metadata');
  }
}
