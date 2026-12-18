import {
  ApiError,
  assertExpectedVersion,
  contentError,
  decodePublicId,
  MAX_MENUS,
  resolveList,
  type ListSpec,
  type MenuItemInput,
  type menuCreate,
  type menuDelete,
  type menuGet,
  type menuItemTranslate,
  type menuList,
  type menuReplaceTree,
  type menuUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { diffFields, emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import { uniqueViolation } from '../brands/brand.handlers.js';
import { checkName, checkSlug } from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  checkMenuUrl,
  findMenu,
  flattenTree,
  itemsOf,
  itemSourceHash,
  missingTarget,
  presentMenu,
  presentMenuSummary,
} from './menus.js';
import type { ContentDependencies } from './ports.js';

// F21 §9.3 menus (slice F21.7, MVP part).

type MenuRow = schema.MenuRow;
type Insert = typeof schema.menu.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof menuCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof menuUpdate>>[0];

const CHANGE_FIELDS = [
  'name',
  'slug',
  'placement',
  'description',
  'max_depth',
  'channel_visibility',
  'channel_ids',
  'hide_unavailable_targets',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    placement: ['eq', 'in'],
    name: ['eq', 'contains', 'starts_with'],
    slug: ['eq', 'in'],
  },
  sortable: ['name', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'mnu' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  placement: { expr: sql`placement`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

function channelIds(ids: readonly string[] | undefined, field: string): string[] | undefined {
  return ids?.map((id, index) => {
    const raw = decodePublicId('chn', id);
    if (raw === undefined) throw notFound(`${field}[${String(index)}]`);
    return raw;
  });
}

function fieldColumns(input: CreateInput | UpdateInput): Partial<Insert> {
  const out: Partial<Insert> = {};
  if (input.placement !== undefined) out.placement = input.placement;
  if (input.description !== undefined) out.description = input.description;
  if (input.max_depth !== undefined) out.max_depth = input.max_depth;
  if (input.channel_visibility !== undefined) out.channel_visibility = input.channel_visibility;
  const channels = channelIds(input.channel_ids, 'channel_ids');
  if (channels !== undefined) out.channel_ids = channels;
  if (input.hide_unavailable_targets !== undefined) {
    out.hide_unavailable_targets = input.hide_unavailable_targets;
  }
  if (input.metadata !== undefined) out.metadata = input.metadata;
  return out;
}

/** Writes the tree of a menu (create or replace) and returns the item count. */
async function writeTree(
  context: OperationContext,
  menu: MenuRow,
  items: readonly MenuItemInput[],
): Promise<number> {
  const environment = environmentOf(context);
  const existing = await itemsOf(menu.id);
  const flat = flattenTree(items, menu.max_depth, new Set(existing.map((row) => row.id)));
  const ids: string[] = [];
  try {
    for (const node of flat) {
      const parentId = node.parentIndex === undefined ? null : (ids[node.parentIndex] ?? null);
      const placement = { parent_id: parentId, depth: node.depth, sort: node.sort };
      if (node.id !== undefined) {
        const before = existing.find((row) => row.id === node.id);
        await db
          .update(schema.menuItem)
          .set({
            ...node.values,
            ...placement,
            version: sql`${schema.menuItem.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.menuItem.id, node.id));
        // A changed source marks its translations outdated (F26 source hash).
        const source = {
          name: node.values.name,
          badge: node.values.badge ?? null,
          description: node.values.description ?? null,
          url: node.values.url ?? null,
        };
        if (before && itemSourceHash(before) !== itemSourceHash(source)) {
          await db
            .update(schema.menuItemTranslation)
            .set({ source_hash: itemSourceHash(source) })
            .where(eq(schema.menuItemTranslation.menu_item_id, node.id));
        }
        ids.push(node.id);
      } else {
        const id = newId();
        await db.insert(schema.menuItem).values({
          ...node.values,
          ...placement,
          id,
          environment_id: environment.id,
          menu_id: menu.id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        });
        ids.push(id);
      }
    }
  } catch (error) {
    throw missingTarget(error);
  }
  // Removed items go after the upserts, so a kept child of a removed parent was moved first.
  await db.delete(schema.menuItem).where(
    and(
      eq(schema.menuItem.menu_id, menu.id),
      ids.length === 0
        ? sql`true`
        : sql`${schema.menuItem.id} not in (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
    ),
  );
  return flat.length;
}

export function menuHandlers(deps: ContentDependencies) {
  async function taken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from menu
      where environment_id = ${environmentId} and slug = ${slug}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function setCount(menuId: string, count: number) {
    const [row] = await db
      .update(schema.menu)
      .set({ item_count: count })
      .where(eq(schema.menu.id, menuId))
      .returning();
    if (!row) throw notFound();
    return row;
  }

  return {
    create: (async (input, context) => {
      const environment = environmentOf(context);
      const name = checkName(input.name);
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from menu where environment_id = ${environment.id}`,
      );
      if (Number(counted.rows[0]?.n ?? 0) >= MAX_MENUS) {
        throw new ApiError({ code: 'TOO_MANY_ITEMS', details: { max: MAX_MENUS } });
      }
      let slug: string;
      if (input.slug !== undefined) {
        checkSlug(input.slug);
        if (await taken(environment.id, input.slug)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        slug = input.slug;
      } else {
        slug = await freeSlug(slugBase(name, 'menu'), (candidate) =>
          taken(environment.id, candidate),
        );
      }
      const fields = fieldColumns(input);
      if (fields.channel_visibility === 'selected' && (fields.channel_ids ?? []).length === 0) {
        throw new ApiError({ code: 'REQUIRED', field: 'channel_ids' });
      }
      let row: MenuRow | undefined;
      try {
        [row] = await db
          .insert(schema.menu)
          .values({
            ...fields,
            id: newId(),
            environment_id: environment.id,
            name,
            slug,
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
            ...actorColumns(context),
          })
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'slug');
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      if (input.items !== undefined && input.items.length > 0) {
        row = await setCount(row.id, await writeTree(context, row, input.items));
      }
      await writeAudit(deps.audit, context, {
        operation: 'menu.create',
        action: 'create',
        resource: { type: 'menu', id: row.id, display: row.name },
        after: row,
      });
      const out = await presentMenu(row);
      await emit(context, 'menu.created', row.id, out);
      return out;
    }) satisfies OperationHandler<typeof menuCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findMenu(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const changes = fieldColumns(input);
      if (input.name !== undefined) changes.name = checkName(input.name);
      if (input.slug !== undefined && input.slug !== current.slug) {
        checkSlug(input.slug);
        if (await taken(environment.id, input.slug, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
        changes.slug = input.slug;
      }
      const visibility = changes.channel_visibility ?? current.channel_visibility;
      if (visibility === 'selected' && (changes.channel_ids ?? current.channel_ids).length === 0) {
        throw new ApiError({ code: 'REQUIRED', field: 'channel_ids' });
      }
      if (changes.max_depth !== undefined && changes.max_depth < current.max_depth) {
        const deepest = await db.execute<{ d: number | null }>(
          sql`select max(depth) as d from menu_item where menu_id = ${current.id}`,
        );
        const depth = deepest.rows[0]?.d ?? null;
        if (depth !== null && depth >= changes.max_depth) {
          throw contentError('MENU_DEPTH_EXCEEDED', 'max_depth', { deepest_level: depth + 1 });
        }
      }
      let updated: MenuRow | undefined;
      try {
        [updated] = await db
          .update(schema.menu)
          .set({ ...changes, version: sql`${schema.menu.version} + 1`, ...actorColumns(context) })
          .where(eq(schema.menu.id, current.id))
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'slug');
      }
      if (!updated) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'menu.update',
        action: 'update',
        resource: { type: 'menu', id: updated.id, display: updated.name },
        before: current,
        after: updated,
      });
      const out = await presentMenu(updated);
      await emit(
        context,
        'menu.updated',
        updated.id,
        out,
        diffFields(current, updated, CHANGE_FIELDS),
      );
      return out;
    }) satisfies OperationHandler<typeof menuUpdate>,

    replaceTree: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findMenu(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const count = await writeTree(context, current, input.items);
      const [updated] = await db
        .update(schema.menu)
        .set({
          item_count: count,
          version: sql`${schema.menu.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.menu.id, current.id))
        .returning();
      if (!updated) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'menu.replace_tree',
        action: 'update',
        resource: { type: 'menu', id: updated.id, display: updated.name },
        before: { item_count: current.item_count },
        after: { item_count: count },
      });
      const out = await presentMenu(updated);
      await emit(context, 'menu.updated', updated.id, out, {
        items: [current.item_count, count],
      });
      return out;
    }) satisfies OperationHandler<typeof menuReplaceTree>,

    get: (async (input, context) =>
      presentMenu(await findMenu(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof menuGet
    >,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'menu.list',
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
      const found = await db.execute<MenuRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from menu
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
          sql`select count(*)::text as n from menu where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map((row) =>
          presentMenuSummary({
            ...row,
            created_at: new Date(row.created_at),
            updated_at: new Date(row.updated_at),
          }),
        ),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof menuList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findMenu(environment.id, input.id, { lock: true, field: 'id' });
      const snapshot = await presentMenu(row);
      await db.delete(schema.menu).where(eq(schema.menu.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'menu.delete',
        action: 'delete',
        resource: { type: 'menu', id: row.id, display: row.name },
        before: row,
      });
      await emit(context, 'menu.deleted', row.id, snapshot);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof menuDelete>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const id = decodePublicId('mni', input.id);
      if (id === undefined) throw notFound('id');
      const [item] = await db
        .select()
        .from(schema.menuItem)
        .where(and(eq(schema.menuItem.environment_id, environment.id), eq(schema.menuItem.id, id)))
        .limit(1);
      if (!item) throw notFound('id');
      if (!(await deps.locales.isTranslatable(input.locale))) {
        throw new ApiError({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
      }
      if (input.url !== undefined && input.url !== null) {
        if (item.link_type !== 'url') throw new ApiError({ code: 'INVALID', field: 'url' });
        checkMenuUrl(input.url, 'url');
      }
      const fields = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.badge !== undefined ? { badge: input.badge } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
      };
      const [row] = await db
        .insert(schema.menuItemTranslation)
        .values({
          environment_id: environment.id,
          menu_item_id: item.id,
          locale: input.locale,
          ...fields,
          source_hash: itemSourceHash(item),
        })
        .onConflictDoUpdate({
          target: [
            schema.menuItemTranslation.environment_id,
            schema.menuItemTranslation.menu_item_id,
            schema.menuItemTranslation.locale,
          ],
          set: { ...fields, source_hash: itemSourceHash(item), updated_at: new Date() },
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'menu_item.translate',
        action: 'update',
        resource: { type: 'menu_item', id: item.id, display: item.name },
        after: row,
      });
      return {
        locale: row.locale,
        name: row.name,
        badge: row.badge,
        description: row.description,
        url: row.url,
      };
    }) satisfies OperationHandler<typeof menuItemTranslate>,
  };
}
