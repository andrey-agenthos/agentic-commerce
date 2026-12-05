import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type attributeGroupCreate,
  type attributeGroupDelete,
  type attributeGroupList,
  type attributeGroupReorder,
  type attributeGroupTranslate,
  type attributeGroupUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { AttributeDependencies } from './ports.js';
import {
  groupSourceHash,
  loadGroupTranslations,
  presentGroup,
  presentGroupTranslation,
} from './present.js';
import { familiesOutside, freeSlug, MAX_SLUG_LENGTH, slugBase, SLUG_FORMAT } from './rules.js';
import { predicateToSql, type FilterColumns } from './sql-filter.js';
import { diffFields, emit, environmentOf, invalid, notFound, omit, writeAudit } from './support.js';

// F06 §5.5, §9.3 attribute groups (slice F06.4): dashboard sections and storefront specification
// groups. A group is only a label and an order; an attribute (or, from F06.5, a type assignment)
// points at it, and deleting it leaves them without a group.

type GroupRow = schema.AttributeGroupRow;
type CreateInput = Parameters<OperationHandler<typeof attributeGroupCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof attributeGroupUpdate>>[0];

/** Fields of a group row whose change is reported in `attribute_group.updated`. */
const CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'sort_order',
  'is_collapsed_by_default',
  'visible_in_storefront',
  'applies_to',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    applies_to: ['eq', 'neq', 'in', 'nin'],
    visible_in_storefront: ['eq'],
  },
  sortable: ['sort_order', 'name', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'sort_order' }, { field: 'name' }],
};

const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort_order: sql`sort_order`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'atg' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  slug: { expr: sql`slug`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  applies_to: { expr: sql`applies_to`, type: 'text' },
  visible_in_storefront: { expr: sql`visible_in_storefront`, type: 'boolean' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export function groupHandlers(deps: AttributeDependencies) {
  // -------------------------------------------------------------------------------------------
  // helpers

  /** `atg_…` or `slug:<slug>`. */
  async function findGroup(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<GroupRow> {
    const where = ref.startsWith('slug:')
      ? sql`${schema.attributeGroup.slug} = ${ref.slice('slug:'.length)}`
      : (() => {
          const id = decodePublicId('atg', ref);
          return id ? sql`${schema.attributeGroup.id} = ${id}` : undefined;
        })();
    if (!where) throw notFound(options.field);
    const query = db
      .select()
      .from(schema.attributeGroup)
      .where(and(eq(schema.attributeGroup.environment_id, environmentId), where))
      .limit(1);
    const row = (await (options.lock ? query.for('update') : query))[0];
    if (!row) throw notFound(options.field);
    return row;
  }

  async function attributeCounts(ids: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    const rows = await db
      .select({
        id: schema.attribute.attribute_group_id,
        n: sql<string>`count(*)::text`,
      })
      .from(schema.attribute)
      .where(inArray(schema.attribute.attribute_group_id, [...ids]))
      .groupBy(schema.attribute.attribute_group_id);
    for (const row of rows) if (row.id) counts.set(row.id, Number(row.n));
    return counts;
  }

  async function presentMany(rows: readonly GroupRow[]) {
    const ids = rows.map((row) => row.id);
    const [translations, counts] = await Promise.all([
      loadGroupTranslations(ids),
      attributeCounts(ids),
    ]);
    return rows.map((row) =>
      presentGroup(row, translations.get(row.id) ?? [], counts.get(row.id) ?? 0),
    );
  }

  async function presentOne(row: GroupRow) {
    return (await presentMany([row]))[0] as ReturnType<typeof presentGroup>;
  }

  /** The event snapshot: the admin output without `private_metadata`. */
  async function snapshotOf(row: GroupRow) {
    return omit(await presentOne(row), 'private_metadata');
  }

  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from attribute_group
      where environment_id = ${environmentId} and slug = ${slug}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  function checkSlugFormat(slug: string) {
    if (!SLUG_FORMAT.test(slug) || slug.length > MAX_SLUG_LENGTH) {
      throw invalid('slug', 'invalid_slug');
    }
  }

  const normalizeText = (name: string) => name.normalize('NFC').trim().replaceAll(/\s+/g, ' ');

  function checkName(name: string): string {
    const clean = normalizeText(name);
    if (clean.length < 1 || clean.length > 100) throw invalid('name', 'invalid_length');
    return clean;
  }

  function checkDescription(description: string | null | undefined): string | null | undefined {
    if (description === undefined || description === null) return description;
    const clean = description.normalize('NFC').trim();
    return clean === '' ? null : clean;
  }

  const actorColumns = (context: OperationContext) => ({
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  });

  // -------------------------------------------------------------------------------------------
  // create / update

  async function createOne(input: CreateInput, context: OperationContext): Promise<GroupRow> {
    const environment = environmentOf(context);
    const name = checkName(input.name);
    let slug: string;
    if (input.slug !== undefined) {
      checkSlugFormat(input.slug);
      if (await slugTaken(environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'group'), (candidate) =>
        slugTaken(environment.id, candidate),
      );
    }
    const [row] = await db
      .insert(schema.attributeGroup)
      .values({
        environment_id: environment.id,
        name,
        slug,
        description: checkDescription(input.description) ?? null,
        ...(input.sort_order === undefined ? {} : { sort_order: input.sort_order }),
        ...(input.is_collapsed_by_default === undefined
          ? {}
          : { is_collapsed_by_default: input.is_collapsed_by_default }),
        ...(input.visible_in_storefront === undefined
          ? {}
          : { visible_in_storefront: input.visible_in_storefront }),
        ...(input.applies_to === undefined ? {} : { applies_to: input.applies_to }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        ...(input.private_metadata === undefined
          ? {}
          : { private_metadata: input.private_metadata }),
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: 'attribute_group.create',
      action: 'create',
      resource: { type: 'attribute_group', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'attribute_group.created', row.id, await snapshotOf(row));
    return row;
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<GroupRow> {
    const environment = environmentOf(context);
    const current = await findGroup(environment.id, input.id, { lock: true });
    assertExpectedVersion(current.version, input.expected_version);
    const changes: Partial<typeof schema.attributeGroup.$inferInsert> = {};
    if (input.name !== undefined) changes.name = checkName(input.name);
    if (input.slug !== undefined && input.slug !== current.slug) {
      checkSlugFormat(input.slug);
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
    }
    if (input.description !== undefined) changes.description = checkDescription(input.description);
    if (input.sort_order !== undefined) changes.sort_order = input.sort_order;
    if (input.is_collapsed_by_default !== undefined) {
      changes.is_collapsed_by_default = input.is_collapsed_by_default;
    }
    if (input.visible_in_storefront !== undefined) {
      changes.visible_in_storefront = input.visible_in_storefront;
    }
    if (input.applies_to !== undefined && input.applies_to !== current.applies_to) {
      // A family the group stops accepting must not still hold attributes of it.
      const outside = familiesOutside(input.applies_to);
      if (outside.length > 0) {
        const held = await db.execute<{ attribute_type: string }>(
          sql`select distinct attribute_type from attribute
            where attribute_group_id = ${current.id}
              and attribute_type in (${sql.join(
                outside.map((family) => sql`${family}`),
                sql`, `,
              )})`,
        );
        if (held.rows.length > 0) {
          throw invalid('applies_to', 'in_use_by_attributes', {
            attribute_types: held.rows.map((row) => row.attribute_type),
          });
        }
      }
      changes.applies_to = input.applies_to;
    }
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;

    const [updated] = await db
      .update(schema.attributeGroup)
      .set({
        ...changes,
        version: sql`${schema.attributeGroup.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.attributeGroup.id, current.id))
      .returning();
    if (!updated) throw notFound();
    await writeAudit(deps.audit, context, {
      operation: 'attribute_group.update',
      action: 'update',
      resource: { type: 'attribute_group', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    await emit(
      context,
      'attribute_group.updated',
      updated.id,
      await snapshotOf(updated),
      diffFields(current, updated, CHANGE_FIELDS),
    );
    return updated;
  }

  // -------------------------------------------------------------------------------------------
  // handlers

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'attribute_group.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<GroupRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from attribute_group
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      // The cursor of a `name` sort carries the lower-cased name the SQL sorted by.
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
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from attribute_group
            where environment_id = ${environment.id}
              and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentMany(page.items),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof attributeGroupList>,

    create: (async (input, context) =>
      presentOne(await createOne(input, context))) satisfies OperationHandler<
      typeof attributeGroupCreate
    >,

    update: (async (input, context) =>
      presentOne(await updateOne(input, context))) satisfies OperationHandler<
      typeof attributeGroupUpdate
    >,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      // Lock every group so two reorders do not interleave.
      const all = await db
        .select()
        .from(schema.attributeGroup)
        .where(eq(schema.attributeGroup.environment_id, environment.id))
        .orderBy(
          schema.attributeGroup.sort_order,
          sql`lower(${schema.attributeGroup.name})`,
          schema.attributeGroup.id,
        )
        .for('update');
      const byId = new Map(all.map((row) => [row.id, row]));
      const first: string[] = [];
      for (const [index, ref] of input.ordered_ids.entries()) {
        const field = `ordered_ids[${String(index)}]`;
        const group = await findGroup(environment.id, ref, { field });
        if (!byId.has(group.id)) throw notFound(field);
        if (first.includes(group.id)) throw invalid(field, 'duplicate');
        first.push(group.id);
      }
      const order = [...first, ...all.map((row) => row.id).filter((id) => !first.includes(id))];
      const changed: GroupRow[] = [];
      for (const [position, id] of order.entries()) {
        const before = byId.get(id) as GroupRow;
        if (before.sort_order === position) continue;
        const [updated] = await db
          .update(schema.attributeGroup)
          .set({
            sort_order: position,
            version: sql`${schema.attributeGroup.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.attributeGroup.id, id))
          .returning();
        if (!updated) throw notFound();
        changed.push(updated);
        await emit(
          context,
          'attribute_group.updated',
          updated.id,
          await snapshotOf(updated),
          diffFields(before, updated, ['sort_order']),
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'attribute_group.reorder',
        action: 'update',
        resource: { type: 'attribute_group', id: order[0] ?? environment.id },
        context: { items_count: order.length, changed_count: changed.length },
      });
      const changedById = new Map(changed.map((row) => [row.id, row]));
      return {
        items: await presentMany(
          order.map((id) => changedById.get(id) ?? (byId.get(id) as GroupRow)),
        ),
      };
    }) satisfies OperationHandler<typeof attributeGroupReorder>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const group = await findGroup(environment.id, input.id, { lock: true });
      // The foreign key would null the column anyway; doing it here keeps `version` honest.
      const released = await db.execute(
        sql`update attribute set attribute_group_id = null, version = version + 1,
              updated_at = now(), updated_by_type = ${context.principal.actor.type},
              updated_by_id = ${context.principal.actor.id}
            where environment_id = ${environment.id} and attribute_group_id = ${group.id}`,
      );
      const affected = released.rowCount ?? 0;
      await db.delete(schema.attributeGroup).where(eq(schema.attributeGroup.id, group.id));
      await writeAudit(deps.audit, context, {
        operation: 'attribute_group.delete',
        action: 'delete',
        resource: { type: 'attribute_group', id: group.id, display: group.name },
        before: group,
        context: { affected_attributes: affected },
      });
      await emit(context, 'attribute_group.deleted', group.id, {
        id: encodePublicId('atg', group.id),
        slug: group.slug,
        name: group.name,
        affected_attributes: affected,
      });
      return { deleted: true, affected_attributes: affected };
    }) satisfies OperationHandler<typeof attributeGroupDelete>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const group = await findGroup(environment.id, input.id, { field: 'id' });
      if (!(await deps.locales.isEnabled(input.locale))) {
        throw invalid('locale', 'locale_not_enabled');
      }
      const fields = ['name', 'description'] as const;
      const given = fields.filter((field) => input[field] !== undefined);
      if (given.length === 0) throw invalid('name', 'nothing_to_translate');
      const values = Object.fromEntries(given.map((field) => [field, input[field] ?? null]));
      const written = {
        ...values,
        status: input.status ?? 'published',
        translated_by: input.translated_by ?? 'human',
        source_hash: groupSourceHash(group),
        updated_at: new Date(),
      };
      const [saved] = await db
        .insert(schema.attributeGroupTranslation)
        .values({
          environment_id: environment.id,
          attribute_group_id: group.id,
          locale: input.locale,
          ...written,
        })
        .onConflictDoUpdate({
          target: [
            schema.attributeGroupTranslation.attribute_group_id,
            schema.attributeGroupTranslation.locale,
          ],
          set: written,
        })
        .returning();
      if (!saved) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'attribute_group.translate',
        action: 'update',
        resource: { type: 'attribute_group', id: group.id, display: group.name },
        after: { locale: input.locale, ...values },
      });
      await emit(context, 'attribute_group.updated', group.id, await snapshotOf(group), {
        translations: [null, input.locale],
      });
      return presentGroupTranslation(saved, groupSourceHash(group));
    }) satisfies OperationHandler<typeof attributeGroupTranslate>,
  };
}
