import {
  ApiError,
  assertExpectedVersion,
  contentError,
  resolveList,
  type ListSpec,
  type pageTypeAssignAttributes,
  type pageTypeCreate,
  type pageTypeDelete,
  type pageTypeGet,
  type pageTypeList,
  type pageTypeReorderAttributes,
  type pageTypeUnassignAttributes,
  type pageTypeUpdate,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { BLOCK_TYPES } from '@commerce/rich-text';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { purgeReferenceTargets } from '../attributes/references.js';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import { uniqueViolation } from '../brands/brand.handlers.js';
import { checkName, checkSlug } from '../categories/rules.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  pathsOfType,
  reclaimPages,
  redirectLostPages,
  redirectMovedPages,
  redirectPrefixChange,
  type PagePaths,
} from './page-redirects.js';
import {
  findPageType,
  pag,
  pageCounts,
  presentPageTypes,
  RESERVED_ROOT_SEGMENTS,
} from './pages.js';
import {
  assign,
  AttributeReader,
  reorder,
  resolveRoles,
  unassign,
} from './page-type-attributes.js';
import { dropValues } from './page-attributes.js';
import type { ContentDependencies } from './ports.js';

// F21 §9.1 page types (slice F21.3, MVP part) and their attributes (F21.2).

type PageTypeRow = schema.PageTypeRow;
type Insert = typeof schema.pageType.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof pageTypeCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof pageTypeUpdate>>[0];

const CHANGE_FIELDS = [
  'name',
  'slug',
  'is_routable',
  'url_prefix',
  'url_prefix_translations',
  'has_content',
  'allowed_blocks',
  'is_hierarchical',
  'nested_urls',
  'structured_data_type',
  'role_attribute_map',
  'include_in_sitemap',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_routable: ['eq'],
    name: ['eq', 'contains', 'starts_with'],
    slug: ['eq', 'in', 'contains', 'starts_with'],
  },
  sortable: ['sort', 'name', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'sort' }, { field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort: sql`sort`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'ptp' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_routable: { expr: sql`is_routable`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export function pageTypeHandlers(deps: ContentDependencies, handlers: OperationHandlers) {
  const reader = new AttributeReader(handlers);

  async function taken(
    environmentId: string,
    column: 'slug' | 'url_prefix',
    value: string,
    ignoreId?: string,
  ) {
    const rows = await db.execute(sql`select 1 from page_type
      where environment_id = ${environmentId} and ${sql.raw(column)} = ${value}
        ${column === 'url_prefix' ? sql`and is_routable` : sql``}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  /** BR-F21-06: routable prefixes are unique and do not take a reserved first segment. */
  async function checkPrefix(environmentId: string, prefix: string, ignoreId?: string) {
    if (prefix !== '' && RESERVED_ROOT_SEGMENTS.has(prefix.split('/')[0] ?? '')) {
      throw contentError('SLUG_RESERVED', 'url_prefix');
    }
    if (await taken(environmentId, 'url_prefix', prefix, ignoreId)) {
      throw contentError('URL_PREFIX_CONFLICT', 'url_prefix');
    }
  }

  function fieldColumns(input: CreateInput | UpdateInput): Partial<Insert> {
    const out: Partial<Insert> = {};
    if (input.description !== undefined) out.description = input.description;
    if (input.icon !== undefined) out.icon = input.icon;
    if (input.url_prefix_translations !== undefined) {
      out.url_prefix_translations = input.url_prefix_translations;
    }
    if (input.has_content !== undefined) out.has_content = input.has_content;
    if (input.allowed_blocks !== undefined) {
      const unknown = (input.allowed_blocks ?? []).findIndex(
        (block) => !(BLOCK_TYPES as readonly string[]).includes(block),
      );
      if (unknown >= 0) throw invalid(`allowed_blocks[${String(unknown)}]`, 'unknown_block_type');
      out.allowed_blocks = input.allowed_blocks;
    }
    if (input.is_hierarchical !== undefined) out.is_hierarchical = input.is_hierarchical;
    if (input.nested_urls !== undefined) out.nested_urls = input.nested_urls;
    if (input.structured_data_type !== undefined) {
      out.structured_data_type = input.structured_data_type;
    }
    if (input.default_sort !== undefined) out.default_sort = input.default_sort;
    if (input.include_in_sitemap !== undefined) out.include_in_sitemap = input.include_in_sitemap;
    if (input.sitemap_priority !== undefined) {
      out.sitemap_priority =
        input.sitemap_priority === null ? null : input.sitemap_priority.toFixed(1);
    }
    if (input.sitemap_changefreq !== undefined) out.sitemap_changefreq = input.sitemap_changefreq;
    if (input.template_hint !== undefined) out.template_hint = input.template_hint;
    if (input.sort !== undefined) out.sort = input.sort;
    if (input.metadata !== undefined) out.metadata = input.metadata;
    return out;
  }

  function checkShape(
    row: Pick<PageTypeRow, 'is_routable' | 'url_prefix' | 'nested_urls' | 'is_hierarchical'>,
  ) {
    if (row.is_routable && row.url_prefix === null) {
      throw new ApiError({ code: 'REQUIRED', field: 'url_prefix' });
    }
    if (row.nested_urls && !row.is_hierarchical) throw invalid('nested_urls', 'requires_hierarchy');
  }

  const present = async (row: PageTypeRow) => {
    const [out] = await presentPageTypes([row]);
    if (!out) throw new ApiError({ code: 'INTERNAL' });
    return out;
  };

  /** A change of a type's attributes: new version, audit, `page_type.updated` with the attributes. */
  async function touch(
    current: PageTypeRow,
    context: OperationContext,
    operation: string,
    changes: Partial<Insert> = {},
  ) {
    const before = await present(current);
    const [updated] = await db
      .update(schema.pageType)
      .set({ ...changes, version: sql`${schema.pageType.version} + 1`, ...actorColumns(context) })
      .where(eq(schema.pageType.id, current.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
    const out = await present(updated);
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'page_type', id: updated.id, display: updated.name },
      before: { attributes: before.attributes, role_attribute_map: before.role_attribute_map },
      after: { attributes: out.attributes, role_attribute_map: out.role_attribute_map },
    });
    await emit(context, 'page_type.updated', updated.id, out, {
      attributes: [before.attributes, out.attributes],
    });
    return out;
  }

  return {
    create: (async (input, context) => {
      const environment = environmentOf(context);
      const name = checkName(input.name);
      let slug: string;
      if (input.slug !== undefined) {
        checkSlug(input.slug);
        if (await taken(environment.id, 'slug', input.slug)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        slug = input.slug;
      } else {
        slug = await freeSlug(slugBase(name, 'page-type'), (candidate) =>
          taken(environment.id, 'slug', candidate),
        );
      }
      const prefix = input.is_routable ? (input.url_prefix ?? null) : null;
      if (!input.is_routable && input.url_prefix !== undefined && input.url_prefix !== null) {
        throw invalid('url_prefix', 'not_routable');
      }
      const fields = fieldColumns(input);
      checkShape({
        is_routable: input.is_routable,
        url_prefix: prefix,
        nested_urls: fields.nested_urls ?? false,
        is_hierarchical: fields.is_hierarchical ?? false,
      });
      if (prefix !== null) await checkPrefix(environment.id, prefix);
      let row: PageTypeRow | undefined;
      try {
        [row] = await db
          .insert(schema.pageType)
          .values({
            ...fields,
            id: newId(),
            environment_id: environment.id,
            name,
            slug,
            is_routable: input.is_routable,
            url_prefix: prefix,
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
            ...actorColumns(context),
          })
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'slug');
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      if (input.attributes && input.attributes.length > 0) {
        await assign(reader, context, row, input.attributes, 'attributes');
      }
      if (input.role_attribute_map !== undefined) {
        const roles = await resolveRoles(reader, context, row.id, input.role_attribute_map);
        [row] = await db
          .update(schema.pageType)
          .set({ role_attribute_map: roles })
          .where(eq(schema.pageType.id, row.id))
          .returning();
        if (!row) throw new ApiError({ code: 'INTERNAL' });
      }
      await writeAudit(deps.audit, context, {
        operation: 'page_type.create',
        action: 'create',
        resource: { type: 'page_type', id: row.id, display: row.name },
        after: row,
      });
      const out = await present(row);
      await emit(context, 'page_type.created', row.id, out);
      return out;
    }) satisfies OperationHandler<typeof pageTypeCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPageType(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      const changes = fieldColumns(input);
      if (input.role_attribute_map !== undefined) {
        changes.role_attribute_map = await resolveRoles(
          reader,
          context,
          current.id,
          input.role_attribute_map,
        );
      }
      if (input.name !== undefined) changes.name = checkName(input.name);
      if (input.slug !== undefined && input.slug !== current.slug) {
        checkSlug(input.slug);
        if (await taken(environment.id, 'slug', input.slug, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        changes.slug = input.slug;
      }
      const routable = input.is_routable ?? current.is_routable;
      let prefix = input.url_prefix !== undefined ? input.url_prefix : current.url_prefix;
      if (!routable) prefix = null;
      if (routable !== current.is_routable) changes.is_routable = routable;
      if (prefix !== current.url_prefix) {
        if (prefix !== null) await checkPrefix(environment.id, prefix, current.id);
        changes.url_prefix = prefix;
      }
      checkShape({
        is_routable: routable,
        url_prefix: prefix,
        nested_urls: changes.nested_urls ?? current.nested_urls,
        is_hierarchical: changes.is_hierarchical ?? current.is_hierarchical,
      });
      // BR-F21-05: published pages lose their URLs.
      if (current.is_routable && !routable && input.confirm_url_loss !== true) {
        const live = await db.execute<{ n: string }>(sql`select count(*)::text as n from page
          where page_type_id = ${current.id} and status = 'published' and deleted_at is null`);
        const count = Number(live.rows[0]?.n ?? 0);
        if (count > 0) {
          throw new ApiError({
            code: 'CONFIRMATION_REQUIRED',
            field: 'is_routable',
            details: { published_pages: count },
          });
        }
      }
      const moves =
        changes.is_routable !== undefined ||
        changes.url_prefix !== undefined ||
        changes.nested_urls !== undefined ||
        changes.url_prefix_translations !== undefined;
      const located: PagePaths = moves
        ? await pathsOfType(environment.id, current.id)
        : new Map<string, never>();
      let updated: PageTypeRow | undefined;
      try {
        [updated] = await db
          .update(schema.pageType)
          .set({
            ...changes,
            version: sql`${schema.pageType.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.pageType.id, current.id))
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'slug');
      }
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'page_type.update',
        action: 'update',
        resource: { type: 'page_type', id: updated.id, display: updated.name },
        before: current,
        after: updated,
      });
      const out = await present(updated);
      await emit(
        context,
        'page_type.updated',
        updated.id,
        out,
        diffFields(current, updated, CHANGE_FIELDS),
      );
      if (current.is_routable && !updated.is_routable) {
        await redirectLostPages(context, deps, located, { parentId: null, deleted: false });
      } else if (!current.is_routable && updated.is_routable) {
        await reclaimPages(context, await pathsOfType(environment.id, updated.id));
      } else if (current.nested_urls !== updated.nested_urls) {
        const after = await pathsOfType(environment.id, updated.id);
        await redirectMovedPages(context, deps, located, after, 'auto_path_change');
      } else if (moves) {
        await redirectPrefixChange(context, deps, current, updated, located);
      }
      return out;
    }) satisfies OperationHandler<typeof pageTypeUpdate>,

    get: (async (input, context) =>
      present(await findPageType(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof pageTypeGet
    >,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'page_type.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<PageTypeRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from page_type
        where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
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
          sql`select count(*)::text as n from page_type where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const rows = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
      }));
      return {
        items: await presentPageTypes(rows),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof pageTypeList>,

    assignAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPageType(environment.id, input.id, { lock: true, field: 'id' });
      await assign(reader, context, current, input.items);
      return touch(current, context, 'page_type.assign_attributes');
    }) satisfies OperationHandler<typeof pageTypeAssignAttributes>,

    unassignAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPageType(environment.id, input.id, { lock: true, field: 'id' });
      const removed = new Set(await unassign(reader, context, current.id, input.attribute_ids));
      await dropValues(
        deps.attributes,
        current.id,
        [...removed],
        input.confirm_value_loss === true,
      );
      const roles = Object.fromEntries(
        Object.entries(current.role_attribute_map).filter(([, id]) => !removed.has(id)),
      );
      return touch(current, context, 'page_type.unassign_attributes', {
        role_attribute_map: roles,
      });
    }) satisfies OperationHandler<typeof pageTypeUnassignAttributes>,

    reorderAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPageType(environment.id, input.id, { lock: true, field: 'id' });
      await reorder(reader, context, current.id, input.moves);
      return touch(current, context, 'page_type.reorder_attributes');
    }) satisfies OperationHandler<typeof pageTypeReorderAttributes>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findPageType(environment.id, input.id, { lock: true, field: 'id' });
      const count = (await pageCounts([row.id])).get(row.id) ?? 0;
      const trashedOnly = await db.execute<{ n: string }>(sql`select count(*)::text as n from page
        where page_type_id = ${row.id} and deleted_at is not null`);
      const inTrash = Number(trashedOnly.rows[0]?.n ?? 0);
      if (count + inTrash > 0) {
        if (input.delete_pages !== true) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: { pages: count, trashed_pages: inTrash },
          });
        }
        if (!context.principal.permissions.has('pages:delete')) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            details: { missing_permissions: ['pages:delete'] },
          });
        }
      }
      // F21 §9.1 `delete_pages`: a page cannot outlive its type (`page.page_type_id` RESTRICT), so
      // the pages, trashed ones included, are deleted with it; `page.deleted` for the live ones.
      const pages = await db
        .select({ id: schema.page.id, slug: schema.page.slug, deleted: schema.page.deleted_at })
        .from(schema.page)
        .where(eq(schema.page.page_type_id, row.id));
      for (const page of pages) {
        if (page.deleted === null) {
          await emit(context, 'page.deleted', page.id, {
            page_id: pag(page.id),
            slug: page.slug,
            page_type_id: input.id,
          });
        }
      }
      const located = await pathsOfType(environment.id, row.id);
      await redirectLostPages(context, deps, located, { parentId: null, deleted: true });
      const ids = pages.map((page) => page.id);
      await deps.attributes.deleteHeld('page', ids, null);
      await purgeReferenceTargets({ ...context, environmentId: environment.id }, 'page', ids);
      await db.delete(schema.page).where(eq(schema.page.page_type_id, row.id));
      const snapshot = await present(row);
      await db.delete(schema.pageType).where(eq(schema.pageType.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'page_type.delete',
        action: 'delete',
        resource: { type: 'page_type', id: row.id, display: row.name },
        before: row,
        context: { pages_trashed: count },
      });
      await emit(context, 'page_type.deleted', row.id, snapshot);
      return { deleted: true as const, pages_trashed: count };
    }) satisfies OperationHandler<typeof pageTypeDelete>,
  };
}
