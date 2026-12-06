import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_TAGS_PER_ENVIRONMENT,
  MAX_TAGS_PER_PRODUCT,
  resolveList,
  categoryError,
  type ListSpec,
  type Tag,
  type tagBulkAssign,
  type tagBulkDelete,
  type tagBulkUnassign,
  type tagCreate,
  type tagDelete,
  type tagGet,
  type tagList,
  type tagMerge,
  type tagUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import { checkSlug, optionalText } from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { rewriteRuleValues } from '../collections/rule-rewrite.js';
import { uniqueViolation } from './brand.handlers.js';
import type { BrandDependencies } from './ports.js';

// F08 §5.12, §5.13, §9.4 tags (slice F08.7): CRUD, merge, bulk assignment to products.

type TagRow = schema.TagRow;

const tg = (id: string) => encodePublicId('tag', id);
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const LIST_SPEC: ListSpec = {
  filters: {
    is_public: ['eq'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    product_count: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  },
  sortable: ['name', 'created_at', 'updated_at', 'product_count'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  product_count: sql`product_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'tag' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_public: { expr: sql`is_public`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  product_count: { expr: sql`product_count`, type: 'number' },
};

export function presentTag(row: TagRow): Tag {
  return {
    id: tg(row.id),
    name: row.name,
    slug: row.slug,
    is_public: row.is_public,
    color: row.color,
    description: row.description,
    product_count: row.product_count,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export async function findTag(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<TagRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.tag.slug, ref.slice(5));
  else {
    const id = decodePublicId('tag', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.tag.id, id);
  }
  const query = db
    .select()
    .from(schema.tag)
    .where(and(eq(schema.tag.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

export async function recountTags(environmentId: string, tagIds: readonly string[]) {
  if (tagIds.length === 0) return;
  await db.execute(sql`
    update tag t set product_count = (
      select count(*) from product_tag pt join product p on p.id = pt.product_id
      where pt.environment_id = t.environment_id and pt.tag_id = t.id and p.deleted_at is null)
    where t.environment_id = ${environmentId} and t.id in (${sql.join(
      tagIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
}

/** The tags of a product in a stable order (raw uuids). */
export async function tagsOfProduct(environmentId: string, productId: string): Promise<string[]> {
  const rows = await db.execute<{ tag_id: string }>(sql`
    select tag_id from product_tag
    where environment_id = ${environmentId} and product_id = ${productId}
    order by created_at, tag_id`);
  return rows.rows.map((row) => row.tag_id);
}

export function tagHandlers(deps: BrandDependencies) {
  async function nameTaken(environmentId: string, name: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from tag
      where environment_id = ${environmentId} and lower(name) = lower(${name})
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }
  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from tag
      where environment_id = ${environmentId} and slug = ${slug}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }
  const checkTagName = (name: string, field = 'name') => {
    const clean = name.normalize('NFC').trim().replaceAll(/\s+/g, ' ');
    if (clean.length < 1 || clean.length > 100) throw invalid(field, 'invalid_length');
    return clean;
  };
  const checkColor = (color: string | null | undefined) => {
    if (color === undefined || color === null) return color;
    if (!COLOR.test(color)) throw invalid('color', 'invalid_color');
    return color;
  };

  async function createTag(
    environmentId: string,
    input: {
      name: string;
      slug?: string | undefined;
      is_public?: boolean | undefined;
      color?: string | null | undefined;
      description?: string | null | undefined;
    },
    context: OperationContext,
  ): Promise<TagRow> {
    const name = checkTagName(input.name);
    const total = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from tag where environment_id = ${environmentId}`,
    );
    if (Number(total.rows[0]?.n ?? 0) >= MAX_TAGS_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: MAX_TAGS_PER_ENVIRONMENT, reason: 'tags_per_environment' },
      });
    }
    if (await nameTaken(environmentId, name)) throw new ApiError({ code: 'UNIQUE', field: 'name' });
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (await slugTaken(environmentId, input.slug))
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'tag'), (candidate) =>
        slugTaken(environmentId, candidate),
      );
    }
    const [row] = await db
      .insert(schema.tag)
      .values({
        id: newId(),
        environment_id: environmentId,
        name,
        slug,
        is_public: input.is_public ?? false,
        color: checkColor(input.color) ?? null,
        description: optionalText(input.description) ?? null,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: 'tag.create',
      action: 'create',
      resource: { type: 'tag', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'tag.created', row.id, presentTag(row));
    return row;
  }

  async function deleteTags(
    environmentId: string,
    rows: readonly TagRow[],
    context: OperationContext,
    operation: string,
    mergedInto?: string,
  ) {
    let untagged = 0;
    for (const row of rows) {
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from product_tag where environment_id = ${environmentId} and tag_id = ${row.id}`);
      untagged += Number(counted.rows[0]?.n ?? 0);
      const affected = await db.execute<{ product_id: string }>(sql`
        select product_id from product_tag where environment_id = ${environmentId} and tag_id = ${row.id}`);
      for (const { product_id: productId } of affected.rows) {
        const before = await tagsOfProduct(environmentId, productId);
        await db.execute(sql`delete from product_tag where environment_id = ${environmentId}
          and product_id = ${productId} and tag_id = ${row.id}`);
        if (mergedInto === undefined) {
          await deps.products.reportTags(
            productId,
            { from: before, to: before.filter((id) => id !== row.id) },
            context,
          );
        }
      }
      await db.delete(schema.tag).where(eq(schema.tag.id, row.id));
      await writeAudit(deps.audit, context, {
        operation,
        action: 'delete',
        resource: { type: 'tag', id: row.id, display: row.name },
        before: row,
        ...(mergedInto ? { context: { merged_into: mergedInto } } : {}),
      });
      await emit(context, 'tag.deleted', row.id, presentTag(row));
    }
    return untagged;
  }

  /** Resolves `tag_ids` and `tag_names` of a bulk call to rows; unknown names are created when allowed. */
  async function resolveTags(
    environmentId: string,
    input: { tag_ids?: string[] | undefined; tag_names?: string[] | undefined },
    createMissing: boolean,
    context: OperationContext,
  ): Promise<{ rows: TagRow[]; created: TagRow[] }> {
    const rows = new Map<string, TagRow>();
    const created: TagRow[] = [];
    for (const [index, ref] of (input.tag_ids ?? []).entries()) {
      const row = await findTag(environmentId, ref, { field: `tag_ids[${String(index)}]` });
      rows.set(row.id, row);
    }
    for (const raw of input.tag_names ?? []) {
      const name = checkTagName(raw, 'tag_names');
      const found = await db
        .select()
        .from(schema.tag)
        .where(
          sql`${schema.tag.environment_id} = ${environmentId} and lower(${schema.tag.name}) = lower(${name})`,
        )
        .limit(1);
      let row = found[0];
      if (!row) {
        if (!createMissing) throw notFound('tag_names');
        row = await createTag(environmentId, { name, is_public: false }, context);
        created.push(row);
      }
      rows.set(row.id, row);
    }
    return { rows: [...rows.values()], created };
  }

  return {
    create: (async (input, context) =>
      presentTag(
        await createTag(environmentOf(context).id, input, context),
      )) satisfies OperationHandler<typeof tagCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findTag(environment.id, input.id, { lock: true, field: 'id' });
      const changes: Partial<typeof schema.tag.$inferInsert> = {};
      if (input.name !== undefined) {
        const name = checkTagName(input.name);
        if (
          name.toLowerCase() !== current.name.toLowerCase() &&
          (await nameTaken(environment.id, name, current.id))
        ) {
          throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        changes.name = name;
      }
      if (input.slug !== undefined && input.slug !== current.slug) {
        checkSlug(input.slug);
        if (await slugTaken(environment.id, input.slug, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        changes.slug = input.slug;
      }
      if (input.is_public !== undefined) changes.is_public = input.is_public;
      if (input.color !== undefined) changes.color = checkColor(input.color) ?? null;
      if (input.description !== undefined)
        changes.description = optionalText(input.description) ?? null;
      let updated: TagRow | undefined;
      try {
        [updated] = await db
          .update(schema.tag)
          .set({
            ...changes,
            updated_at: new Date(),
            version: sql`${schema.tag.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.tag.id, current.id))
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'name');
      }
      if (!updated) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'tag.update',
        action: 'update',
        resource: { type: 'tag', id: updated.id, display: updated.name },
        before: current,
        after: updated,
      });
      const diff = diffFields(current, updated, [
        'name',
        'slug',
        'is_public',
        'color',
        'description',
      ]);
      if (Object.keys(diff).length > 0) {
        await emit(context, 'tag.updated', updated.id, presentTag(updated), diff);
      }
      return presentTag(updated);
    }) satisfies OperationHandler<typeof tagUpdate>,

    get: (async (input, context) =>
      presentTag(
        await findTag(environmentOf(context).id, input.id, { field: 'id' }),
      )) satisfies OperationHandler<typeof tagGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'tag.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<TagRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from tag
        where environment_id = ${environment.id}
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
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from tag where environment_id = ${environment.id}
            and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentTag),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof tagList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findTag(environment.id, input.id, { lock: true, field: 'id' });
      await rewriteRuleValues(environment.id, 'tag', [row.id], null, context);
      const untagged = await deleteTags(environment.id, [row], context, 'tag.delete');
      return { deleted: true as const, products_untagged: untagged };
    }) satisfies OperationHandler<typeof tagDelete>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      const deleted: string[] = [];
      const errors: { index: number; code: string }[] = [];
      for (const [index, ref] of input.ids.entries()) {
        try {
          const row = await db.transaction(async () => {
            const found = await findTag(environment.id, ref, { lock: true });
            await rewriteRuleValues(environment.id, 'tag', [found.id], null, context);
            await deleteTags(environment.id, [found], context, 'tag.delete');
            return found;
          });
          deleted.push(tg(row.id));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({ index, code: error.items[0]?.code ?? 'INTERNAL' });
        }
      }
      return { deleted, errors };
    }) satisfies OperationHandler<typeof tagBulkDelete>,

    merge: (async (input, context) => {
      const environment = environmentOf(context);
      const target = await findTag(environment.id, input.target_id, {
        lock: true,
        field: 'target_id',
      });
      const sources: TagRow[] = [];
      for (const [index, ref] of input.source_ids.entries()) {
        const source = await findTag(environment.id, ref, {
          lock: true,
          field: `source_ids[${String(index)}]`,
        });
        if (source.id === target.id) throw categoryError('BRAND_MERGE_INVALID', 'target_id');
        if (!sources.some((s) => s.id === source.id)) sources.push(source);
      }
      const sourceIds = sources.map((source) => source.id);
      const moved = await db.execute<{ product_id: string }>(sql`
        select distinct product_id from product_tag
        where environment_id = ${environment.id} and tag_id in (${sql.join(
          sourceIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
      let retagged = 0;
      for (const { product_id: productId } of moved.rows) {
        const before = await tagsOfProduct(environment.id, productId);
        // The target once per product (AC-F08-46): the primary key refuses a second row.
        await db.execute(sql`insert into product_tag (environment_id, product_id, tag_id, created_by_type, created_by_id)
          values (${environment.id}, ${productId}, ${target.id}, ${context.principal.actor.type}, ${context.principal.actor.id})
          on conflict do nothing`);
        const after = [...new Set([...before.filter((id) => !sourceIds.includes(id)), target.id])];
        await db.execute(sql`delete from product_tag where environment_id = ${environment.id}
          and product_id = ${productId} and tag_id in (${sql.join(
            sourceIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`);
        await deps.products.reportTags(productId, { from: before, to: after }, context);
        retagged += 1;
      }
      await rewriteRuleValues(environment.id, 'tag', sourceIds, target.id, context);
      await deleteTags(environment.id, sources, context, 'tag.merge', target.id);
      await recountTags(environment.id, [target.id]);
      await emit(context, 'tag.merged', target.id, {
        target_id: tg(target.id),
        source_ids: sourceIds.map(tg),
        products_retagged: retagged,
      });
      return {
        target: presentTag(await findTag(environment.id, tg(target.id))),
        products_retagged: retagged,
      };
    }) satisfies OperationHandler<typeof tagMerge>,

    bulkAssign: (async (input, context) => {
      const environment = environmentOf(context);
      const { rows, created } = await resolveTags(
        environment.id,
        input,
        input.create_missing === true,
        context,
      );
      const productIds = new Map<string, string>();
      for (const [index, ref] of input.product_ids.entries()) {
        const id = decodePublicId('prd', ref);
        if (id === undefined) throw notFound(`product_ids[${String(index)}]`);
        productIds.set(id, ref);
      }
      const facts = await deps.products.find([...productIds.keys()]);
      const updated: string[] = [];
      const errors: { product_id: string; code: string }[] = [];
      const touched = new Set<string>(rows.map((row) => row.id));
      for (const [productId, ref] of productIds) {
        if (!facts.has(productId)) {
          errors.push({ product_id: ref, code: 'NOT_FOUND' });
          continue;
        }
        const before = await tagsOfProduct(environment.id, productId);
        const after = [...new Set([...before, ...rows.map((row) => row.id)])];
        if (after.length > MAX_TAGS_PER_PRODUCT) {
          errors.push({ product_id: ref, code: 'TOO_MANY_TAGS' });
          continue;
        }
        const added = after.filter((id) => !before.includes(id));
        if (added.length === 0) continue;
        await db
          .insert(schema.productTag)
          .values(
            added.map((tagId) => ({
              environment_id: environment.id,
              product_id: productId,
              tag_id: tagId,
              created_by_type: context.principal.actor.type,
              created_by_id: context.principal.actor.id,
            })),
          )
          .onConflictDoNothing();
        await deps.products.reportTags(productId, { from: before, to: after }, context);
        updated.push(ref);
      }
      await recountTags(environment.id, [...touched]);
      await writeAudit(deps.audit, context, {
        operation: 'tag.bulk_assign',
        action: 'update',
        resource: {
          type: 'tag',
          id: rows[0]?.id ?? newId(),
          display: rows.map((r) => r.name).join(', '),
        },
        context: { updated_count: updated.length, created_tags: created.length },
      });
      return { updated, created_tags: created.map((row) => tg(row.id)), errors };
    }) satisfies OperationHandler<typeof tagBulkAssign>,

    bulkUnassign: (async (input, context) => {
      const environment = environmentOf(context);
      const { rows } = await resolveTags(environment.id, input, false, context);
      const ids = rows.map((row) => row.id);
      const updated: string[] = [];
      for (const [index, ref] of input.product_ids.entries()) {
        const productId = decodePublicId('prd', ref);
        if (productId === undefined) throw notFound(`product_ids[${String(index)}]`);
        const before = await tagsOfProduct(environment.id, productId);
        const after = before.filter((id) => !ids.includes(id));
        if (after.length === before.length) continue;
        await db.execute(sql`delete from product_tag where environment_id = ${environment.id}
          and product_id = ${productId} and tag_id in (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`);
        await deps.products.reportTags(productId, { from: before, to: after }, context);
        updated.push(ref);
      }
      await recountTags(environment.id, ids);
      await writeAudit(deps.audit, context, {
        operation: 'tag.bulk_unassign',
        action: 'update',
        resource: {
          type: 'tag',
          id: rows[0]?.id ?? newId(),
          display: rows.map((r) => r.name).join(', '),
        },
        context: { updated_count: updated.length },
      });
      return { updated };
    }) satisfies OperationHandler<typeof tagBulkUnassign>,
  };
}

export type TagHandlers = ReturnType<typeof tagHandlers>;
