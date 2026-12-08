import {
  ApiError,
  decodePublicId,
  resolveList,
  type assetBulkUpdate,
  type assetFacets,
  type assetGet,
  type assetList,
  type assetMove,
  type assetTranslate,
  type assetTranslations,
  type assetUpdate,
  type ListSpec,
  ASSET_FILTER_FIELDS,
  ASSET_SORT_FIELDS,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy } from '../lists/index.js';
import { actorOf, invalid, requireAsset, updateAssetRow, type AssetPatch } from './assets.js';
import { assetWhere, sortColumns } from './query.js';
import type { MediaDependencies } from './ports.js';
import {
  assetId,
  folderId,
  presentAssets,
  presentTranslation,
  type AssetRow,
  type TranslationRow,
} from './present.js';
import { sourceHash } from './rules.js';

const LIST_SPEC: ListSpec = {
  filters: ASSET_FILTER_FIELDS,
  sortable: ASSET_SORT_FIELDS,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};

const TOTAL_CAP = 10_000;

function bulkError(error: unknown): { code: string; message: string } {
  if (error instanceof ApiError) {
    return { code: error.items[0]?.code ?? 'INVALID', message: error.message };
  }
  throw error;
}

export function assetHandlers(deps: MediaDependencies, audit: AuditWriter) {
  async function overlayFor(
    row: AssetRow,
    locale: string,
  ): Promise<Partial<Pick<AssetRow, 'alt' | 'title' | 'caption' | 'description'>> | null> {
    // BR-F09-80: a published translation wins field by field; anything missing falls back to the source.
    const [translation] = await db
      .select()
      .from(schema.assetTranslation)
      .where(
        sql`${schema.assetTranslation.asset_id} = ${row.id} and ${schema.assetTranslation.locale} = ${locale} and ${schema.assetTranslation.status} = 'published'`,
      )
      .limit(1);
    if (!translation) return null;
    return {
      alt: translation.alt,
      title: translation.title,
      caption: translation.caption,
      description: translation.description,
    };
  }

  async function updateOne(
    reference: string,
    patch: AssetPatch,
    expected: number | undefined,
    context: OperationContext,
  ) {
    const current = await requireAsset(reference, { lock: true });
    const { row } = await updateAssetRow(current, patch, expected, context, deps, audit);
    const [asset] = await presentAssets([row]);
    if (!asset) throw new ApiError({ code: 'INTERNAL' });
    return asset;
  }

  async function bulk(
    ids: readonly string[],
    patchFor: (row: AssetRow) => AssetPatch,
    context: OperationContext,
  ) {
    const items = [];
    for (const id of ids) {
      try {
        const current = await requireAsset(id, { lock: true });
        const { row } = await updateAssetRow(
          current,
          patchFor(current),
          undefined,
          context,
          deps,
          audit,
        );
        const [asset] = await presentAssets([row]);
        items.push({ id, ok: true, error: null, asset: asset ?? null });
      } catch (error) {
        items.push({ id, ok: false, error: bulkError(error), asset: null });
      }
    }
    return { items };
  }

  return {
    get: (async (input) => {
      const row = await requireAsset(input.id);
      const defaultLocale = await deps.locales.defaultLocale();
      const overlay =
        input.locale !== undefined && input.locale !== defaultLocale
          ? await overlayFor(row, input.locale)
          : null;
      const [asset] = await presentAssets([row], new Map([[row.id, overlay]]));
      if (!asset) throw new ApiError({ code: 'NOT_FOUND' });
      return asset;
    }) satisfies OperationHandler<typeof assetGet>,

    list: (async (input, context) => {
      const list = resolveList(input, LIST_SPEC);
      if (list.sort.some((key) => key.field === 'relevance') && list.search === undefined) {
        throw invalid('sort', 'relevance_needs_search');
      }
      const columns = sortColumns(list.search);
      const where = assetWhere({
        ...input,
        search: list.search,
        filter: list.filter,
      });
      const cursorQuery = {
        op: 'asset.list',
        filter: input.filter,
        search: list.search,
        sort: list.sort,
        extra: [
          input.ids,
          input.folder_id,
          input.include_subfolders,
          input.tags_all,
          input.tags_any,
          input.tags_none,
          input.missing_alt,
          input.missing_alt_locale,
          input.is_used,
          input.include_trashed,
          input.only_trashed,
        ],
      } as never;
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const sortSelect = sql.join(
        list.sort.map((key) => sql`${columns[key.field] as never} as ${sql.identifier(key.field)}`),
        sql`, `,
      );
      const found = await db.execute<{ id: string }>(sql`
        select ${sortSelect}
          from asset a
         where ${where}
           and ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
         order by ${orderBy(list.sort, columns)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.asset)
              .where(
                sql`${schema.asset.id} in (${sql.join(
                  ids.map((id) => sql`${id}`),
                  sql`, `,
                )})`,
              );
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
      const items = await presentAssets(ordered);
      let total: { total_count: number; total_count_is_estimate?: boolean } | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from (select 1 from asset a where ${where} limit ${TOTAL_CAP + 1}) c`,
        );
        const n = counted.rows[0]?.n ?? 0;
        total =
          n > TOTAL_CAP
            ? { total_count: TOTAL_CAP, total_count_is_estimate: true }
            : { total_count: n };
      }
      return { items, page_info: page.page_info, ...total };
    }) satisfies OperationHandler<typeof assetList>,

    facets: (async (input) => {
      const filter =
        input.filter === undefined
          ? undefined
          : resolveList({ first: 1, filter: input.filter }, LIST_SPEC).filter;
      const where = assetWhere({
        folder_id: input.folder_id,
        include_subfolders: input.include_subfolders,
        include_trashed: input.include_trashed,
        search: input.search,
        filter,
      });
      const count = async (column: string): Promise<Record<string, number>> => {
        const result = await db.execute<{ key: string | null; n: number }>(
          sql`select ${sql.raw(`a.${column}`)}::text as key, count(*)::int as n from asset a where ${where} group by 1`,
        );
        return Object.fromEntries(
          result.rows.flatMap((r) => (r.key === null ? [] : [[r.key, r.n] as const])),
        );
      };
      const totals = (
        await db.execute<{ total: number; missing_alt: number; unused: number }>(sql`
          select count(*)::int as total,
                 count(*) filter (where a.alt is null and a.kind in ('image', 'spin_360'))::int as missing_alt,
                 count(*) filter (where a.usage_count = 0)::int as unused
            from asset a where ${where}`)
      ).rows[0];
      const tags = await db.execute<{ tag: string; count: number }>(sql`
        select t.tag, count(*)::int as count from asset_tag t join asset a on a.id = t.asset_id
         where ${where} group by t.tag order by count desc, t.tag limit 50`);
      const parentId =
        input.folder_id === undefined || input.folder_id === 'root'
          ? null
          : (decodePublicId('fld', input.folder_id) ?? null);
      const folders = await db.execute<{ id: string; name: string; count: number }>(sql`
        select f.id, f.name,
               (select count(*)::int from asset a
                 where a.deleted_at is null and (a.folder_id = f.id or a.folder_id in (select id from asset_folder where path_ids @> ARRAY[f.id]::uuid[]))) as count
          from asset_folder f
         where f.parent_id is not distinct from ${parentId}::uuid
         order by lower(f.name)`);
      return {
        kind: await count('kind'),
        status: await count('status'),
        visibility: await count('visibility'),
        orientation: await count('orientation'),
        license_status: await count('license_status'),
        tags: tags.rows,
        folders: folders.rows.map((f) => ({ id: folderId(f.id), name: f.name, count: f.count })),
        missing_alt: totals?.missing_alt ?? 0,
        unused: totals?.unused ?? 0,
        total: totals?.total ?? 0,
      };
    }) satisfies OperationHandler<typeof assetFacets>,

    update: (async (input, context) => {
      const { id, expected_version: expected, ...patch } = input;
      return updateOne(id, patch, expected, context);
    }) satisfies OperationHandler<typeof assetUpdate>,

    bulkUpdate: (async (input, context) => {
      const { set } = input;
      return bulk(
        input.ids,
        (row) => {
          const patch: AssetPatch = {};
          if (set.folder_id !== undefined) patch.folder_id = set.folder_id;
          if (set.visibility !== undefined) patch.visibility = set.visibility;
          if (set.license !== undefined) patch.license = set.license;
          if (set.title !== undefined) patch.title = set.title;
          // BR-F09-81: bulk alt only fills empty alts.
          if (set.alt !== undefined && row.alt === null) patch.alt = set.alt;
          return patch;
        },
        context,
      ).then(async (result) => {
        if (set.add_tags === undefined && set.remove_tags === undefined) return result;
        // Tag deltas need each asset's own set, so they run as a second pass on the same assets.
        const second = [];
        for (const item of result.items) {
          if (!item.ok) {
            second.push(item);
            continue;
          }
          try {
            const current = await requireAsset(item.id, { lock: true });
            const have = (
              await db
                .select({ tag: schema.assetTag.tag })
                .from(schema.assetTag)
                .where(eq(schema.assetTag.asset_id, current.id))
            ).map((r) => r.tag);
            const remove = new Set(
              (set.remove_tags ?? []).map((t) => t.trim().toLowerCase().replace(/\s+/g, ' ')),
            );
            const merged = [...have.filter((t) => !remove.has(t)), ...(set.add_tags ?? [])];
            const { row } = await updateAssetRow(
              current,
              { tags: merged },
              undefined,
              context,
              deps,
              audit,
            );
            const [asset] = await presentAssets([row]);
            second.push({ ...item, asset: asset ?? item.asset });
          } catch (error) {
            second.push({ ...item, ok: false, error: bulkError(error), asset: null });
          }
        }
        return { items: second };
      });
    }) satisfies OperationHandler<typeof assetBulkUpdate>,

    move: (async (input, context) =>
      bulk(input.ids, () => ({ folder_id: input.folder_id }), context)) satisfies OperationHandler<
      typeof assetMove
    >,

    translate: (async (input, context) => {
      const row = await requireAsset(input.id, { lock: true });
      const defaultLocale = await deps.locales.defaultLocale();
      if (input.locale === defaultLocale) throw invalid('locale', 'is_default_locale');
      if (!(await deps.locales.isEnabled(input.locale))) {
        throw invalid('locale', 'locale_not_enabled');
      }
      const [existing] = await db
        .select()
        .from(schema.assetTranslation)
        .where(
          sql`${schema.assetTranslation.asset_id} = ${row.id} and ${schema.assetTranslation.locale} = ${input.locale}`,
        )
        .limit(1);
      const fields = ['alt', 'title', 'caption', 'description'] as const;
      const values = Object.fromEntries(
        fields.map((field) => [
          field,
          input[field] === undefined ? (existing?.[field] ?? null) : input[field],
        ]),
      ) as Record<(typeof fields)[number], string | null>;
      const actor = context.principal.actor;
      const [saved] = await db
        .insert(schema.assetTranslation)
        .values({
          asset_id: row.id,
          locale: input.locale,
          ...values,
          translated_by: input.translated_by ?? 'human',
          status: input.status ?? existing?.status ?? 'published',
          source_hash: sourceHash(row),
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .onConflictDoUpdate({
          target: [
            schema.assetTranslation.environment_id,
            schema.assetTranslation.asset_id,
            schema.assetTranslation.locale,
          ],
          set: {
            ...values,
            translated_by: input.translated_by ?? 'human',
            status: input.status ?? existing?.status ?? 'published',
            source_hash: sourceHash(row),
            updated_at: new Date(),
            updated_by_type: actor.type,
            updated_by_id: actor.id,
          },
        })
        .returning();
      if (!saved) throw new ApiError({ code: 'INTERNAL' });
      const changed = fields.filter((field) => input[field] !== undefined);
      await emitEvent({
        type: 'asset.translation.updated',
        subject: { id: row.id },
        data: { asset_id: assetId(row.id), locale: input.locale, fields: changed },
        actor: actorOf(context),
        ...(context.via ? { actorVia: context.via } : {}),
        correlationId: context.requestId,
      });
      return presentTranslation(saved, row);
    }) satisfies OperationHandler<typeof assetTranslate>,

    translations: (async (input) => {
      const row = await requireAsset(input.id);
      const rows: TranslationRow[] = await db
        .select()
        .from(schema.assetTranslation)
        .where(eq(schema.assetTranslation.asset_id, row.id))
        .orderBy(schema.assetTranslation.locale);
      return { items: rows.map((translation) => presentTranslation(translation, row)) };
    }) satisfies OperationHandler<typeof assetTranslations>,
  };
}
