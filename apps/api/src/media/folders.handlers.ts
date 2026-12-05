import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  resolveList,
  type assetFolderCreate,
  type assetFolderDelete,
  type assetFolderList,
  type assetFolderUpdate,
  type assetTagDelete,
  type assetTagList,
  type assetTagRename,
  type ListSpec,
  type mediaSettingsGet,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy } from '../lists/index.js';
import { actorOf, auditWrite, invalid, settingsRow } from './assets.js';
import {
  childPath,
  descendantsOf,
  loadFolder,
  mediaError,
  refreshFolderStats,
  siblingNamed,
} from './folders.js';
import { presentAssets, presentFolder, presentSettings, type FolderRow } from './present.js';
import { normalizeTag } from './rules.js';

const FOLDER_LIST: ListSpec = { sortable: ['name', 'sort'], defaultSort: [{ field: 'name' }] };
const FOLDER_COLUMNS = { id: sql`f.id`, name: sql`lower(f.name)`, sort: sql`f.sort` };
const TAG_LIST: ListSpec = { sortable: ['tag', 'count'], defaultSort: [{ field: 'tag' }] };

function folderUuid(field: string, value: string): string {
  const uuid = decodePublicId('fld', value);
  if (uuid === undefined) throw invalid(field, 'invalid_id', 'INVALID_REFERENCE');
  return uuid;
}

const folderAudit = (row: FolderRow) => ({
  name: row.name,
  parent_id: row.parent_id,
  path_names: row.path_names,
  default_visibility: row.default_visibility,
  color: row.color,
});

export function folderHandlers(audit: AuditWriter) {
  async function emitFolder(
    type: 'asset_folder.created' | 'asset_folder.updated' | 'asset_folder.deleted',
    row: FolderRow,
    context: OperationContext,
    changes?: Record<string, [unknown, unknown]>,
  ) {
    await emitEvent({
      type,
      subject: { id: row.id },
      data: presentFolder(row),
      ...(changes ? { changes } : {}),
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  async function requireFolder(id: string, field = 'id', lock = false): Promise<FolderRow> {
    const uuid = decodePublicId('fld', id);
    const row = uuid === undefined ? undefined : await loadFolder(uuid, lock);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field });
    return row;
  }

  return {
    list: (async (input, context) => {
      const list = resolveList(input, FOLDER_LIST);
      const cursorQuery = {
        op: 'asset_folder.list',
        filter: undefined,
        search: list.search,
        sort: list.sort,
        extra: [input.parent_id, input.recursive],
      } as never;
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const scope =
        input.parent_id === undefined
          ? sql`true`
          : input.parent_id === 'root'
            ? input.recursive === true
              ? sql`true`
              : sql`f.parent_id is null`
            : input.recursive === true
              ? sql`f.path_ids @> ARRAY[${folderUuid('parent_id', input.parent_id)}]::uuid[]`
              : sql`f.parent_id = ${folderUuid('parent_id', input.parent_id)}`;
      const sortSelect = sql.join(
        list.sort.map(
          (key) =>
            sql`${FOLDER_COLUMNS[key.field as keyof typeof FOLDER_COLUMNS]} as ${sql.identifier(key.field)}`,
        ),
        sql`, `,
      );
      const found = await db.execute<{ id: string }>(sql`
        select ${sortSelect} from asset_folder f
         where ${scope}
           ${list.search ? sql`and f.path_names ilike ${`%${list.search}%`}` : sql``}
           and ${after ? keysetWhere(list.sort, after, FOLDER_COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, FOLDER_COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.assetFolder).where(inArray(schema.assetFolder.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentFolder(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof assetFolderList>,

    create: (async (input, context) => {
      const parent =
        input.parent_id === undefined || input.parent_id === null
          ? null
          : await requireFolder(input.parent_id, 'parent_id', true);
      const path = childPath(parent, input.name);
      if (await siblingNamed(parent?.id ?? null, input.name)) {
        throw new ApiError({ code: 'UNIQUE', field: 'name' });
      }
      const actor = context.principal.actor;
      const [row] = await db
        .insert(schema.assetFolder)
        .values({
          name: input.name,
          parent_id: parent?.id ?? null,
          ...path,
          color: input.color ?? null,
          description: input.description ?? null,
          default_visibility: input.default_visibility ?? null,
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await emitFolder('asset_folder.created', row, context);
      await auditWrite(audit, context, {
        operation: 'asset_folder.create',
        action: 'create',
        resource: { type: 'asset_folder', id: row.id, display: row.path_names },
        before: null,
        after: folderAudit(row),
      });
      return presentFolder(row);
    }) satisfies OperationHandler<typeof assetFolderCreate>,

    update: (async (input, context) => {
      const current = await requireFolder(input.id, 'id', true);
      assertExpectedVersion(current.version, input.expected_version);
      const renames = input.name !== undefined && input.name !== current.name;
      const newParentId =
        input.parent_id === undefined
          ? current.parent_id
          : input.parent_id === null
            ? null
            : folderUuid('parent_id', input.parent_id);
      const moves = input.parent_id !== undefined && newParentId !== current.parent_id;
      if (current.is_system && (renames || moves)) {
        throw mediaError('SYSTEM_FOLDER_READONLY', renames ? 'name' : 'parent_id');
      }
      const name = input.name ?? current.name;
      const parent = newParentId === null ? null : ((await loadFolder(newParentId, true)) ?? null);
      if (newParentId !== null && !parent) {
        throw new ApiError({ code: 'NOT_FOUND', field: 'parent_id' });
      }
      let moved:
        | { rows: { row: FolderRow; path_ids: string[]; path_names: string; depth: number }[] }
        | undefined;
      if (renames || moves) {
        if (parent && (parent.id === current.id || parent.path_ids.includes(current.id))) {
          throw mediaError('FOLDER_CYCLE', 'parent_id');
        }
        if (await siblingNamed(newParentId, name, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'name' });
        }
        const own = childPath(parent, name);
        const below = await descendantsOf(current);
        const span = below.reduce((max, d) => Math.max(max, d.depth - current.depth), 0);
        if (own.depth + span > 7) throw mediaError('FOLDER_DEPTH_EXCEEDED', 'parent_id');
        const oldPrefixIds = [...current.path_ids, current.id];
        const rows = [{ row: current, ...own }];
        for (const d of below) {
          const tail = d.path_ids.slice(oldPrefixIds.length);
          const tailNames = d.path_names.split('/').slice(current.depth + 1);
          rows.push({
            row: d,
            path_ids: [...own.path_ids, current.id, ...tail],
            path_names: [own.path_names, ...tailNames].join('/'),
            depth: own.depth + (d.depth - current.depth),
          });
        }
        moved = { rows };
      }
      const actor = context.principal.actor;
      const delta: Record<string, [unknown, unknown]> = {};
      const plain: Partial<FolderRow> = {};
      for (const key of ['color', 'description', 'default_visibility', 'sort'] as const) {
        const value = input[key];
        if (value !== undefined && value !== current[key]) {
          plain[key] = value as never;
          delta[key] = [current[key], value];
        }
      }
      if (renames) delta['name'] = [current.name, name];
      if (moves) delta['parent_id'] = [current.parent_id, newParentId];
      if (Object.keys(delta).length === 0) return presentFolder(current);

      for (const entry of moved?.rows ?? []) {
        await db
          .update(schema.assetFolder)
          .set({
            path_ids: entry.path_ids,
            path_names: entry.path_names,
            depth: entry.depth,
            ...(entry.row.id === current.id ? { name, parent_id: newParentId } : {}),
          })
          .where(eq(schema.assetFolder.id, entry.row.id));
      }
      const [row] = await db
        .update(schema.assetFolder)
        .set({
          ...plain,
          version: sql`${schema.assetFolder.version} + 1`,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(eq(schema.assetFolder.id, current.id))
        .returning();
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      if (moves) await refreshFolderStats([current.id, current.parent_id]);
      await emitFolder('asset_folder.updated', row, context, delta);
      await auditWrite(audit, context, {
        operation: 'asset_folder.update',
        action: 'update',
        resource: { type: 'asset_folder', id: row.id, display: row.path_names },
        before: folderAudit(current),
        after: folderAudit(row),
      });
      return presentFolder(row);
    }) satisfies OperationHandler<typeof assetFolderUpdate>,

    delete: (async (input, context) => {
      const current = await requireFolder(input.id, 'id', true);
      if (current.is_system) throw mediaError('SYSTEM_FOLDER_READONLY', 'id');
      const below = await descendantsOf(current);
      const treeIds = [current.id, ...below.map((folder) => folder.id)];
      const treeAssets = await db
        .select({
          id: schema.asset.id,
          folder_id: schema.asset.folder_id,
          usage: schema.asset.usage_count,
        })
        .from(schema.asset)
        .where(
          sql`${schema.asset.deleted_at} is null and ${inArray(schema.asset.folder_id, treeIds)}`,
        );
      const actor = context.principal.actor;
      let movedAssets = 0;
      let trashedAssets = 0;
      if (input.mode === 'trash_contents') {
        // BR-F09-22: blocked while any asset is in use (the F09.5 delete policy `detach` joins later).
        const used = treeAssets.filter((a) => a.usage > 0);
        if (used.length > 0) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: { used_assets: used.length },
          });
        }
        if (treeAssets.length > 0) {
          const settings = await settingsRow();
          await db
            .update(schema.asset)
            .set({
              deleted_at: sql`now()`,
              deleted_by_type: actor.type,
              deleted_by_id: actor.id,
              purge_after: sql`now() + make_interval(days => ${settings.trash_retention_days})`,
              folder_id: null,
            })
            .where(
              inArray(
                schema.asset.id,
                treeAssets.map((a) => a.id),
              ),
            );
        }
        trashedAssets = treeAssets.length;
        for (const folder of [...below].reverse()) {
          await db.delete(schema.assetFolder).where(eq(schema.assetFolder.id, folder.id));
        }
      } else {
        // Assets and subfolders move up one level; the subtree below keeps its shape.
        const parent =
          current.parent_id === null ? null : await loadFolder(current.parent_id, true);
        const direct = treeAssets.filter((a) => a.folder_id === current.id);
        movedAssets = direct.length;
        if (direct.length > 0) {
          await db
            .update(schema.asset)
            .set({ folder_id: parent?.id ?? null })
            .where(
              inArray(
                schema.asset.id,
                direct.map((a) => a.id),
              ),
            );
        }
        const children = below.filter((folder) => folder.parent_id === current.id);
        for (const child of children) {
          if (await siblingNamed(parent?.id ?? null, child.name, child.id)) {
            throw new ApiError({ code: 'UNIQUE', field: 'name', details: { name: child.name } });
          }
        }
        for (const folder of below) {
          const index = current.path_ids.length;
          const ids = [...folder.path_ids.slice(0, index), ...folder.path_ids.slice(index + 1)];
          const names = folder.path_names.split('/');
          names.splice(current.depth, 1);
          await db
            .update(schema.assetFolder)
            .set({
              path_ids: ids,
              path_names: names.join('/'),
              depth: folder.depth - 1,
              ...(folder.parent_id === current.id ? { parent_id: parent?.id ?? null } : {}),
            })
            .where(eq(schema.assetFolder.id, folder.id));
        }
      }
      await db.delete(schema.assetFolder).where(eq(schema.assetFolder.id, current.id));
      await refreshFolderStats([current.parent_id]);
      await emitFolder('asset_folder.deleted', current, context);
      await auditWrite(audit, context, {
        operation: 'asset_folder.delete',
        action: 'delete',
        resource: { type: 'asset_folder', id: current.id, display: current.path_names },
        before: folderAudit(current),
        after: null,
      });
      return { deleted: true as const, moved_assets: movedAssets, trashed_assets: trashedAssets };
    }) satisfies OperationHandler<typeof assetFolderDelete>,
  };
}

export function tagHandlers(audit: AuditWriter) {
  /** Recomputes the cached search text of assets whose tags changed. */
  async function refreshSearchTags(ids: readonly string[]) {
    if (ids.length === 0) return;
    await db.execute(sql`
      update asset set search_tags = coalesce((select string_agg(tag, ' ' order by tag) from asset_tag where asset_id = asset.id), '')
       where id in (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
  }

  async function announce(ids: readonly string[], context: OperationContext, label: string) {
    if (ids.length === 0) return;
    const rows = await db.select().from(schema.asset).where(inArray(schema.asset.id, ids));
    const presented = await presentAssets(rows);
    for (const [index, asset] of presented.entries()) {
      await emitEvent({
        type: 'asset.updated',
        subject: { id: rows[index]?.id ?? '' },
        data: asset,
        changes: { tags: [null, label] },
        actor: actorOf(context),
        ...(context.via ? { actorVia: context.via } : {}),
        correlationId: context.requestId,
      });
    }
    await auditWrite(audit, context, {
      operation: 'asset_tag.update',
      action: 'update',
      resource: { type: 'asset_tag', id: rows[0]?.id ?? ids[0] ?? '', display: label },
      before: null,
      after: { affected: ids.length, change: label },
    });
  }

  return {
    list: (async (input, context) => {
      const list = resolveList(input, TAG_LIST);
      const columns = { id: sql`g.tag`, tag: sql`g.tag`, count: sql`g.count` };
      const cursorQuery = {
        op: 'asset_tag.list',
        filter: undefined,
        search: list.search,
        sort: list.sort,
      } as never;
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const sortSelect = sql.join(
        list.sort.map(
          (key) =>
            sql`${columns[key.field as keyof typeof columns]} as ${sql.identifier(key.field)}`,
        ),
        sql`, `,
      );
      const prefix = list.search === undefined ? undefined : normalizeTag(list.search);
      const found = await db.execute<{ id: string; tag: string; count: number }>(sql`
        select ${sortSelect}, g.tag as tag, g.count as count from (
          select t.tag, count(*)::int as count from asset_tag t join asset a on a.id = t.asset_id
           where a.deleted_at is null ${prefix ? sql`and t.tag like ${`${prefix.replace(/[\\%_]/g, '\\$&')}%`}` : sql``}
           group by t.tag) g
         where ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
         order by ${orderBy(list.sort, columns)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      return {
        items: page.items.map((row) => ({ id: row.tag, tag: row.tag, count: row.count })),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof assetTagList>,

    rename: (async (input, context) => {
      const from = normalizeTag(input.from);
      const to = normalizeTag(input.to);
      if (from === null) throw invalid('from', 'invalid_tag', 'INVALID_FORMAT');
      if (to === null) throw invalid('to', 'invalid_tag', 'INVALID_FORMAT');
      if (from === to) return { affected: 0 };
      const actor = context.principal.actor;
      const holders = await db
        .select({ asset_id: schema.assetTag.asset_id })
        .from(schema.assetTag)
        .where(eq(schema.assetTag.tag, from));
      const ids = holders.map((h) => h.asset_id);
      if (ids.length === 0) return { affected: 0 };
      // BR-F09-23: merging into an existing tag is an insert that ignores the duplicate.
      await db
        .insert(schema.assetTag)
        .values(
          ids.map((id) => ({
            asset_id: id,
            tag: to,
            created_by_type: actor.type,
            created_by_id: actor.id,
          })),
        )
        .onConflictDoNothing();
      await db.delete(schema.assetTag).where(eq(schema.assetTag.tag, from));
      await refreshSearchTags(ids);
      await announce(ids, context, `${from} → ${to}`);
      return { affected: ids.length };
    }) satisfies OperationHandler<typeof assetTagRename>,

    delete: (async (input, context) => {
      const tag = normalizeTag(input.tag);
      if (tag === null) throw invalid('tag', 'invalid_tag', 'INVALID_FORMAT');
      const holders = await db
        .select({ asset_id: schema.assetTag.asset_id })
        .from(schema.assetTag)
        .where(eq(schema.assetTag.tag, tag));
      const ids = holders.map((h) => h.asset_id);
      if (ids.length === 0) return { affected: 0 };
      await db.delete(schema.assetTag).where(eq(schema.assetTag.tag, tag));
      await refreshSearchTags(ids);
      await announce(ids, context, `-${tag}`);
      return { affected: ids.length };
    }) satisfies OperationHandler<typeof assetTagDelete>,
  };
}

export const settingsHandlers = {
  get: (async () => presentSettings(await settingsRow())) satisfies OperationHandler<
    typeof mediaSettingsGet
  >,
};
