import {
  ApiError,
  assertExpectedVersion,
  contentError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type Page,
  type contentDraftPage,
  type pageBulkArchive,
  type pageBulkDelete,
  type pageBulkPublish,
  type pageBulkSetChannels,
  type pageBulkUnpublish,
  type pageCreate,
  type pageDelete,
  type pageGet,
  type pageList,
  type pagePublish,
  type pageReorder,
  type pageRestore,
  type pageTranslate,
  type pageUnpublish,
  type pageUpdate,
} from '@commerce/contracts';
import { db, eq, inArray, newId, schema, sql, type SQL } from '@commerce/db';
import { BLOCK_TYPES, markdownToBlocks } from '@commerce/rich-text';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import { uniqueViolation } from '../brands/brand.handlers.js';
import {
  checkCanonicalUrl,
  checkSlug,
  checkStructuredData,
  imageAsset,
  optionalText,
} from '../categories/rules.js';
import { channelSummary } from '../channels/internal.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { normalizeRichText } from '../rich-text/rich-text.js';
import { eachId } from './bulk.js';
import {
  pathsUnder,
  reclaimPages,
  redirectLostPages,
  redirectMovedPages,
} from './page-redirects.js';
import {
  findPage,
  findPageType,
  MAX_PAGE_DEPTH,
  pag,
  pagePath,
  pageSnapshot,
  pageSourceHash,
  pageState,
  presentPages,
  presentTranslation,
  ptp,
  RESERVED_ROOT_SEGMENTS,
  slugChain,
  withSeoIssues,
} from './pages.js';
import {
  checkRequired,
  heldBy,
  refreshPageReferences,
  translatedTexts,
} from './page-attributes.js';
import type { ContentDependencies } from './ports.js';

// F21 §9.2 pages (slice F21.3, MVP part).

type PageRow = schema.PageRow;
type PageTypeRow = schema.PageTypeRow;
type Insert = typeof schema.page.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof pageCreate>>[0];
type ListInput = Parameters<OperationHandler<typeof pageList>>[0];
type UpdateInput = Parameters<OperationHandler<typeof pageUpdate>>[0];
type Warning = Page['warnings'][number];

export const PAGE_CHANGE_FIELDS = [
  'title',
  'slug',
  'status',
  'published_at',
  'unpublish_at',
  'channel_visibility',
  'channel_ids',
  'parent_page_id',
  'sort',
  'seo_title',
  'seo_description',
  'noindex',
  'canonical_url',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    page_type_id: ['eq', 'in'],
    status: ['eq', 'in'],
    title: ['eq', 'contains', 'starts_with'],
    slug: ['eq', 'in', 'contains', 'starts_with'],
    noindex: ['eq'],
    parent_page_id: ['eq', 'in', 'is_null'],
    published_at: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    external_reference: ['eq', 'in'],
  },
  sortable: ['updated_at', 'created_at', 'title', 'published_at', 'sort', 'word_count'],
  defaultSort: [{ field: 'updated_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  updated_at: sql`updated_at`,
  created_at: sql`created_at`,
  title: sql`lower(title)`,
  published_at: sql`published_at`,
  sort: sql`sort`,
  word_count: sql`word_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'pag' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  page_type_id: { expr: sql`page_type_id`, type: 'uuid', prefix: 'ptp' },
  status: { expr: sql`status`, type: 'text' },
  title: { expr: sql`title`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  noindex: { expr: sql`noindex`, type: 'boolean' },
  parent_page_id: { expr: sql`parent_page_id`, type: 'uuid', prefix: 'pag' },
  published_at: { expr: sql`published_at`, type: 'timestamp' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};
const STATE_SQL = {
  draft: sql`status = 'draft' and deleted_at is null`,
  scheduled: sql`status = 'published' and published_at > now() and deleted_at is null`,
  published: sql`status = 'published' and published_at <= now() and (unpublish_at is null or unpublish_at > now()) and deleted_at is null`,
  expired: sql`status = 'published' and unpublish_at <= now() and deleted_at is null`,
  archived: sql`status = 'archived' and deleted_at is null`,
  trashed: sql`deleted_at is not null`,
} as const;

/** Pages shown in one of the channels (`chn_…` or slug, comma-separated). */
function inChannels(environmentId: string, refs: string): SQL {
  const names = refs.split(',').map((ref) => ref.trim());
  const ids = names.flatMap((ref) => decodePublicId('chn', ref) ?? []);
  return sql`(p.channel_visibility = 'all' or exists (
    select 1 from channel c
     where c.environment_id = ${environmentId} and c.id = any(p.channel_ids)
       and (c.slug in ${names} or ${ids.length === 0 ? sql`false` : sql`c.id in ${ids}`})))`;
}

/** What `page.list` narrows by besides its filter. */
function listExtras(input: ListInput, environmentId: string): SQL {
  const parts = [heldBy(input.attributes)];
  if (input.channel !== undefined) parts.push(inChannels(environmentId, input.channel));
  if (input.missing_translation !== undefined) {
    const locales = [...new Set(input.missing_translation)];
    parts.push(sql`(select count(*) from page_translation t
      where t.page_id = p.id and t.locale in ${locales}
        and coalesce(t.title, '') <> '') < ${locales.length}`);
  }
  if (input.has_audit_issues !== undefined) {
    const found = sql`exists (select 1 from seo_audit_issue i
      where i.environment_id = ${environmentId} and i.entity_type = 'page'
        and i.entity_id = p.id and i.status = 'open')`;
    parts.push(input.has_audit_issues ? found : sql`not ${found}`);
  }
  return sql.join(parts, sql` and `);
}

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** BR-F21-11: the blocks of a page type; NULL means every block but `html`. */
export function allowedBlocksOf(type: PageTypeRow): readonly string[] {
  return type.allowed_blocks ?? BLOCK_TYPES.filter((block) => block !== 'html');
}

const words = (text: string | null) =>
  text === null ? 0 : text.split(/\s+/).filter((word) => word !== '').length;

export function pageHandlers(deps: ContentDependencies) {
  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from page
      where environment_id = ${environmentId} and slug = ${slug} and deleted_at is null
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  /** BR-F21-06: a root page may not take a reserved first segment or another type's prefix. */
  async function reservedFor(type: PageTypeRow): Promise<Set<string>> {
    if (type.url_prefix !== '') return new Set();
    const prefixes = await db.execute<{ url_prefix: string }>(sql`select url_prefix from page_type
      where environment_id = ${type.environment_id} and is_routable and url_prefix <> ''`);
    return new Set([
      ...RESERVED_ROOT_SEGMENTS,
      ...prefixes.rows.map((row) => row.url_prefix.split('/')[0] ?? ''),
    ]);
  }

  async function content(
    type: PageTypeRow,
    document: Record<string, unknown> | null | undefined,
    prefix: string,
    context: OperationContext,
    warnings: Warning[],
  ): Promise<Partial<Insert> | undefined> {
    if (document === undefined) return undefined;
    if (document === null) return { content: null, content_plaintext: null, word_count: 0 };
    const normalized = await normalizeRichText({
      document,
      policy: 'page.content',
      prefix,
      canWriteHtml: context.principal.permissions.has('pages:write_html'),
      allowedBlocks: allowedBlocksOf(type),
    });
    warnings.push(...normalized.warnings);
    const plaintext = normalized.plaintext.slice(0, 1_000_000) || null;
    return {
      content: normalized.document as unknown as Record<string, unknown>,
      content_plaintext: plaintext,
      word_count: words(plaintext),
    };
  }

  async function channelIds(ids: readonly string[]): Promise<string[]> {
    const out: string[] = [];
    for (const [index, id] of ids.entries()) {
      const raw = decodePublicId('chn', id);
      if (raw === undefined || (await channelSummary(raw)) === null) {
        throw new ApiError({ code: 'INVALID_REFERENCE', field: `channel_ids[${String(index)}]` });
      }
      if (!out.includes(raw)) out.push(raw);
    }
    return out;
  }

  /** BR-F21-10: the parent page and the ancestors path; same type, no cycle, depth ≤ 5. */
  async function parentOf(
    environmentId: string,
    type: PageTypeRow,
    ref: string | null,
    self: PageRow | undefined,
  ): Promise<{ parent_page_id: string | null; path_ids: string[] }> {
    if (ref === null) return { parent_page_id: null, path_ids: [] };
    if (!type.is_hierarchical) throw invalid('parent_page_id', 'type_not_hierarchical');
    const parent = await findPage(environmentId, ref, { field: 'parent_page_id' });
    if (parent.page_type_id !== type.id) throw contentError('PAGE_TYPE_MISMATCH', 'parent_page_id');
    if (self && (parent.id === self.id || parent.path_ids.includes(self.id))) {
      throw contentError('PAGE_CYCLE', 'parent_page_id');
    }
    const path = [...parent.path_ids, parent.id];
    if (path.length >= MAX_PAGE_DEPTH) throw contentError('PAGE_DEPTH_EXCEEDED', 'parent_page_id');
    return { parent_page_id: parent.id, path_ids: path };
  }

  /** The columns of the fields every write accepts. */
  async function fieldColumns(
    input: CreateInput | UpdateInput,
    type: PageTypeRow,
    current: PageRow | undefined,
    environmentId: string,
    context: OperationContext,
    warnings: Warning[],
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {
      ...(await content(type, input.content, 'content', context, warnings)),
    };
    if (input.excerpt !== undefined) out.excerpt = optionalText(input.excerpt);
    if (input.parent_page_id !== undefined) {
      Object.assign(out, await parentOf(environmentId, type, input.parent_page_id, current));
    }
    if (input.channel_ids !== undefined) out.channel_ids = await channelIds(input.channel_ids);
    if (input.channel_visibility !== undefined) out.channel_visibility = input.channel_visibility;
    const visibility = out.channel_visibility ?? current?.channel_visibility ?? 'all';
    const channels = out.channel_ids ?? current?.channel_ids ?? [];
    if (visibility === 'selected' && channels.length === 0) {
      throw new ApiError({ code: 'REQUIRED', field: 'channel_ids' });
    }
    if (visibility === 'all' && input.channel_visibility === 'all') out.channel_ids = [];
    if (input.sort !== undefined) out.sort = input.sort;
    if (input.template !== undefined) out.template = input.template;
    if (input.seo_title !== undefined) out.seo_title = optionalText(input.seo_title);
    if (input.seo_description !== undefined) {
      out.seo_description = optionalText(input.seo_description);
    }
    if (input.seo_keywords !== undefined) out.seo_keywords = input.seo_keywords;
    if (input.og_image_asset_id !== undefined) {
      out.og_image_asset_id = await imageAsset(input.og_image_asset_id, 'og_image_asset_id');
    }
    if (input.canonical_url !== undefined) {
      checkCanonicalUrl(input.canonical_url);
      out.canonical_url = input.canonical_url;
    }
    if (input.noindex !== undefined) out.noindex = input.noindex;
    if (input.structured_data_overrides !== undefined) {
      checkStructuredData(input.structured_data_overrides);
      if (JSON.stringify(input.structured_data_overrides).length > 16 * 1024) {
        throw new ApiError({ code: 'TOO_LONG', field: 'structured_data_overrides' });
      }
      out.structured_data_overrides = input.structured_data_overrides;
    }
    if (input.external_reference !== undefined) {
      if (input.external_reference !== null) {
        const rows = await db.execute(sql`select 1 from page
          where environment_id = ${environmentId} and external_reference = ${input.external_reference}
            and deleted_at is null ${current ? sql`and id <> ${current.id}` : sql``} limit 1`);
        if (rows.rows.length > 0)
          throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = input.external_reference;
    }
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  /** Status and dates (BR-F21-08/09, AC-F21-32); `pages:publish` for any change of them. */
  function publication(
    input: Pick<CreateInput, 'status' | 'published_at' | 'unpublish_at'>,
    current: PageRow | undefined,
    context: OperationContext,
    now: Date,
  ): Partial<Insert> {
    const touches =
      (input.status !== undefined && input.status !== (current?.status ?? 'draft')) ||
      input.published_at !== undefined ||
      input.unpublish_at !== undefined;
    if (!touches) return {};
    if (!context.principal.permissions.has('pages:publish')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'status',
        details: { missing_permissions: ['pages:publish'] },
      });
    }
    const out: Partial<Insert> = {};
    const status = input.status ?? current?.status ?? 'draft';
    out.status = status;
    if (input.published_at !== undefined) {
      out.published_at = input.published_at === null ? null : new Date(input.published_at);
    }
    if (input.unpublish_at !== undefined) {
      out.unpublish_at = input.unpublish_at === null ? null : new Date(input.unpublish_at);
    }
    const publishedAt =
      out.published_at !== undefined ? out.published_at : (current?.published_at ?? null);
    if (status === 'published' && publishedAt === null) out.published_at = now;
    const from = out.published_at ?? publishedAt;
    const until =
      out.unpublish_at !== undefined ? out.unpublish_at : (current?.unpublish_at ?? null);
    if (from !== null && until !== null && new Date(until) <= new Date(from)) {
      throw new ApiError({ code: 'OUT_OF_RANGE', field: 'unpublish_at' });
    }
    if (status === 'published' && (current?.first_published_at ?? null) === null) {
      out.first_published_at = out.published_at ?? publishedAt ?? now;
    }
    return out;
  }

  async function publicationEvents(
    before: PageRow | undefined,
    after: PageRow,
    context: OperationContext,
    now: Date,
  ) {
    const wasLive =
      before !== undefined && ['published', 'scheduled'].includes(pageState(before, now));
    const isLive = ['published', 'scheduled'].includes(pageState(after, now));
    if (isLive && (!wasLive || before.published_at?.getTime() !== after.published_at?.getTime())) {
      const type = await findPageType(after.environment_id, ptp(after.page_type_id));
      await emit(context, 'page.published', after.id, {
        page_id: pag(after.id),
        channel_ids: after.channel_ids.map((id) => encodePublicId('chn', id)),
        published_at: new Date(after.published_at ?? now).toISOString(),
        path: pagePath(type, await slugChain(after)),
      });
      // BR-F21-43: its path may still redirect, e.g. from when the page was in the trash.
      const own = (await pathsUnder(after.environment_id, after.id)).get(after.id) ?? [];
      await reclaimPages(context, new Map([[after.id, own]]));
    }
    if (wasLive && !isLive && after.deleted_at === null) {
      await emit(context, 'page.unpublished', after.id, {
        page_id: pag(after.id),
        reason: after.status === 'archived' ? 'archived' : 'unpublished',
      });
    }
  }

  async function saveCreate(input: CreateInput, context: OperationContext) {
    const environment = environmentOf(context);
    const now = new Date();
    const type = await findPageType(environment.id, input.page_type_id, { field: 'page_type_id' });
    const reserved = await reservedFor(type);
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (reserved.has(input.slug)) throw contentError('SLUG_RESERVED', 'slug');
      if (await slugTaken(environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(
        slugBase(input.title, 'page'),
        (candidate) => slugTaken(environment.id, candidate),
        reserved,
      );
    }
    const warnings: Warning[] = [];
    const fields = await fieldColumns(input, type, undefined, environment.id, context, warnings);
    const dates = publication(input, undefined, context, now);
    let row: PageRow | undefined;
    try {
      [row] = await db
        .insert(schema.page)
        .values({
          ...fields,
          ...dates,
          id: newId(),
          environment_id: environment.id,
          page_type_id: type.id,
          title: input.title.trim(),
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
    const values = await deps.attributes.set(
      { kind: 'page', id: row.id },
      input.attributes ?? [],
      context,
      { create: true },
    );
    warnings.push(...(await checkRequired(deps.attributes, row)));
    await writeAudit(deps.audit, context, {
      operation: 'page.create',
      action: 'create',
      resource: { type: 'page', id: row.id, display: row.title },
      after: row,
      ...(Object.keys(values).length > 0 ? { context: { attributes: values } } : {}),
    });
    await emit(context, 'page.created', row.id, await pageSnapshot(deps.attributes, row));
    await publicationEvents(undefined, row, context, now);
    return (await presentPages(deps.attributes, [row], warnings, now))[0];
  }

  async function saveUpdate(input: UpdateInput, context: OperationContext) {
    const environment = environmentOf(context);
    const now = new Date();
    const current = await findPage(environment.id, input.id, { lock: true, field: 'id' });
    if (input.expected_version !== undefined)
      assertExpectedVersion(current.version, input.expected_version);
    const type = await findPageType(environment.id, ptp(current.page_type_id));
    const warnings: Warning[] = [];
    const changes = await fieldColumns(input, type, current, environment.id, context, warnings);
    Object.assign(changes, publication(input, current, context, now));
    if (input.title !== undefined) changes.title = input.title.trim();
    if (input.slug !== undefined && input.slug !== current.slug) {
      checkSlug(input.slug);
      if ((await reservedFor(type)).has(input.slug)) throw contentError('SLUG_RESERVED', 'slug');
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
    }
    const moves = changes.slug !== undefined || changes.path_ids !== undefined;
    const before = moves ? await pathsUnder(environment.id, current.id) : null;
    const updated = await write(current, changes, context);
    const values =
      input.attributes === undefined
        ? {}
        : await deps.attributes.set({ kind: 'page', id: updated.id }, input.attributes, context);
    warnings.push(...(await checkRequired(deps.attributes, updated)));
    if (changes.title !== undefined || changes.slug !== undefined) {
      await refreshPageReferences(context, updated);
    }
    const attributesChanged = Object.keys(values).length > 0;
    const diff = {
      ...diffFields(current, updated, PAGE_CHANGE_FIELDS),
      ...(attributesChanged ? { attributes: [null, values] as [unknown, unknown] } : {}),
    };
    await writeAudit(deps.audit, context, {
      operation: 'page.update',
      action: 'update',
      resource: { type: 'page', id: updated.id, display: updated.title },
      before: current,
      after: updated,
      ...(attributesChanged ? { context: { attributes: values } } : {}),
    });
    await emit(
      context,
      'page.updated',
      updated.id,
      await pageSnapshot(deps.attributes, updated),
      diff,
    );
    await publicationEvents(current, updated, context, now);
    if (changes.path_ids !== undefined) await moveChildren(updated);
    if (before !== null) {
      await redirectMovedPages(
        context,
        deps,
        before,
        await pathsUnder(environment.id, current.id),
        changes.path_ids === undefined ? 'auto_slug_change' : 'auto_path_change',
      );
    }
    return (await presentPages(deps.attributes, [updated], warnings, now))[0];
  }

  async function write(current: PageRow, changes: Partial<Insert>, context: OperationContext) {
    let updated: PageRow | undefined;
    try {
      [updated] = await db
        .update(schema.page)
        .set({ ...changes, version: sql`${schema.page.version} + 1`, ...actorColumns(context) })
        .where(eq(schema.page.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'slug');
    }
    if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
    return updated;
  }

  /** Keeps `path_ids` of the descendants in step after a move. */
  async function moveChildren(parent: PageRow) {
    const path = [...parent.path_ids, parent.id];
    const children = await db
      .select()
      .from(schema.page)
      .where(eq(schema.page.parent_page_id, parent.id));
    if (children.length > 0 && path.length >= MAX_PAGE_DEPTH) {
      throw contentError('PAGE_DEPTH_EXCEEDED', 'parent_page_id');
    }
    for (const child of children) {
      const [moved] = await db
        .update(schema.page)
        .set({ path_ids: path })
        .where(eq(schema.page.id, child.id))
        .returning();
      if (moved) await moveChildren(moved);
    }
  }

  const handlers = {
    create: (async (input, context) => {
      const page = await saveCreate(input, context);
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pageCreate>,

    /** F21.15 `content_draft_page`: the outline as blocks, created as a draft. */
    draft: (async (input, context) => {
      const { outline, ...rest } = input;
      const page = await saveCreate(
        { ...rest, content: markdownToBlocks(outline), status: 'draft' },
        context,
      );
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof contentDraftPage>,

    update: (async (input, context) => {
      const page = await saveUpdate(input, context);
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pageUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findPage(environment.id, input.id, { trashed: 'include' });
      const [page] = await withSeoIssues(
        environment.id,
        await presentPages(deps.attributes, [row]),
      );
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pageGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'page.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
        state: input.state ?? null,
        include_trashed: input.include_trashed ?? false,
        attributes: input.attributes ?? null,
        channel: input.channel,
        missing_translation: input.missing_translation ?? null,
        has_audit_issues: input.has_audit_issues ?? null,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(title ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const state =
        input.state !== undefined
          ? sql`(${sql.join(
              input.state.map((name) => sql`(${STATE_SQL[name]})`),
              sql` or `,
            )})`
          : input.include_trashed
            ? sql`true`
            : sql`deleted_at is null`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search} and ${state}
        and ${listExtras(input, environment.id)}`;
      const found = await db.execute<PageRow & { title_key: string }>(sql`
        select *, lower(title) as title_key from page p
        where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'title' ? { ...key, field: 'title_key' } : key,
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
          sql`select count(*)::text as n from page p where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const rows = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
        published_at: row.published_at === null ? null : new Date(row.published_at),
        unpublish_at: row.unpublish_at === null ? null : new Date(row.unpublish_at),
        first_published_at:
          row.first_published_at === null ? null : new Date(row.first_published_at),
        deleted_at: row.deleted_at === null ? null : new Date(row.deleted_at),
      }));
      return {
        items: await withSeoIssues(environment.id, await presentPages(deps.attributes, rows)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof pageList>,

    publish: (async (input, context) => {
      const environment = environmentOf(context);
      const now = new Date();
      const current = await findPage(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      if (current.status === 'archived') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: 'archived', to: 'published' },
        });
      }
      const dates = publication(
        {
          status: 'published',
          published_at: input.published_at ?? now.toISOString(),
          ...(input.unpublish_at === undefined ? {} : { unpublish_at: input.unpublish_at }),
        },
        { ...current, status: 'draft' },
        context,
        now,
      );
      if (current.first_published_at !== null) delete dates.first_published_at;
      const updated = await write(current, dates, context);
      await checkRequired(deps.attributes, updated);
      await writeAudit(deps.audit, context, {
        operation: 'page.publish',
        action: 'update',
        resource: { type: 'page', id: updated.id, display: updated.title },
        before: current,
        after: updated,
      });
      await emit(
        context,
        'page.updated',
        updated.id,
        await pageSnapshot(deps.attributes, updated),
        diffFields(current, updated, PAGE_CHANGE_FIELDS),
      );
      await publicationEvents(current, updated, context, now);
      const [page] = await presentPages(deps.attributes, [updated], [], now);
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pagePublish>,

    unpublish: (async (input, context) => {
      const environment = environmentOf(context);
      const now = new Date();
      const current = await findPage(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      if (current.status !== 'published') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: current.status, to: 'draft' },
        });
      }
      const updated = await write(current, { status: 'draft' }, context);
      await writeAudit(deps.audit, context, {
        operation: 'page.unpublish',
        action: 'update',
        resource: { type: 'page', id: updated.id, display: updated.title },
        before: current,
        after: updated,
      });
      await emit(
        context,
        'page.updated',
        updated.id,
        await pageSnapshot(deps.attributes, updated),
        diffFields(current, updated, PAGE_CHANGE_FIELDS),
      );
      await publicationEvents(current, updated, context, now);
      const [page] = await presentPages(deps.attributes, [updated], [], now);
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pageUnpublish>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const now = new Date();
      const current = await findPage(environment.id, input.id, { lock: true, field: 'id' });
      const children = await db.execute<{ n: string }>(sql`select count(*)::text as n from page
        where parent_page_id = ${current.id} and deleted_at is null`);
      const childPages = Number(children.rows[0]?.n ?? 0);
      if (childPages > 0 && input.confirm !== true) {
        throw new ApiError({
          code: 'CONFIRMATION_REQUIRED',
          details: { affected: { child_pages: childPages } },
        });
      }
      const wasLive = pageState(current, now) === 'published';
      const located = await pathsUnder(environment.id, current.id);
      // The pages under it stay where they are.
      for (const id of located.keys()) if (id !== current.id) located.delete(id);
      const [trashed] = await db
        .update(schema.page)
        .set({
          deleted_at: now,
          version: sql`${schema.page.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.page.id, current.id))
        .returning();
      if (!trashed) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'page.delete',
        action: 'delete',
        resource: { type: 'page', id: trashed.id, display: trashed.title },
        before: current,
        after: trashed,
      });
      if (wasLive) {
        await emit(context, 'page.unpublished', trashed.id, {
          page_id: pag(trashed.id),
          reason: 'deleted',
        });
      }
      await emit(context, 'page.deleted', trashed.id, {
        page_id: pag(trashed.id),
        slug: trashed.slug,
        page_type_id: ptp(trashed.page_type_id),
      });
      await redirectLostPages(context, deps, located, {
        parentId: current.parent_page_id,
        deleted: true,
      });
      return { trashed: true as const, affected: { child_pages: childPages } };
    }) satisfies OperationHandler<typeof pageDelete>,

    restore: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPage(environment.id, input.id, {
        lock: true,
        field: 'id',
        trashed: 'only',
      });
      const slug = input.slug ?? current.slug;
      if (input.slug !== undefined) checkSlug(input.slug);
      if (await slugTaken(environment.id, slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      const updated = await write(current, { deleted_at: null, status: 'draft', slug }, context);
      await writeAudit(deps.audit, context, {
        operation: 'page.restore',
        action: 'update',
        resource: { type: 'page', id: updated.id, display: updated.title },
        before: current,
        after: updated,
      });
      await emit(
        context,
        'page.updated',
        updated.id,
        await pageSnapshot(deps.attributes, updated),
        diffFields(current, updated, PAGE_CHANGE_FIELDS),
      );
      const [page] = await presentPages(deps.attributes, [updated]);
      if (!page) throw new ApiError({ code: 'INTERNAL' });
      return page;
    }) satisfies OperationHandler<typeof pageRestore>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findPage(environment.id, input.id, { lock: true, field: 'id' });
      if (!(await deps.locales.isTranslatable(input.locale))) {
        throw invalid('locale', 'locale_not_enabled');
      }
      const type = await findPageType(environment.id, ptp(current.page_type_id));
      const values: Partial<typeof schema.pageTranslation.$inferInsert> = {};
      const fields: string[] = [];
      if (input.title !== undefined) {
        values.title = input.title === null ? null : input.title.trim();
        fields.push('title');
      }
      if (input.slug !== undefined) {
        if (input.slug !== null) {
          checkSlug(input.slug);
          if ((await reservedFor(type)).has(input.slug)) {
            throw contentError('SLUG_RESERVED', 'slug');
          }
        }
        values.slug = input.slug;
        fields.push('slug');
      }
      if (input.content !== undefined) {
        const normalized = await content(type, input.content, 'content', context, []);
        values.content = normalized?.content ?? null;
        values.content_plaintext = normalized?.content_plaintext ?? null;
        fields.push('content');
      }
      for (const key of ['excerpt', 'seo_title', 'seo_description'] as const) {
        if (input[key] !== undefined) {
          values[key] = optionalText(input[key]) ?? null;
          fields.push(key);
        }
      }
      const written = {
        ...values,
        status: input.status ?? 'published',
        translated_by: input.translated_by ?? 'human',
        source_hash: pageSourceHash(current),
        updated_at: new Date(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      };
      const before = fields.includes('slug') ? await pathsUnder(environment.id, current.id) : null;
      let row: schema.PageTranslationRow | undefined;
      try {
        [row] = await db
          .insert(schema.pageTranslation)
          .values({
            environment_id: environment.id,
            page_id: current.id,
            locale: input.locale,
            ...written,
          })
          .onConflictDoUpdate({
            target: [
              schema.pageTranslation.environment_id,
              schema.pageTranslation.page_id,
              schema.pageTranslation.locale,
            ],
            set: written,
          })
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'slug');
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await deps.attributes.translate(
        { kind: 'page', id: current.id },
        input.attributes ?? [],
        { locale: row.locale, status: row.status, translatedBy: row.translated_by },
        context,
      );
      if (input.attributes?.length) fields.push('attributes');
      await writeAudit(deps.audit, context, {
        operation: 'page.translate',
        action: 'update',
        resource: { type: 'page', id: current.id, display: current.title },
        after: input.attributes ? { ...row, attributes: input.attributes } : row,
        context: { locale: input.locale },
      });
      await emit(context, 'page.translation.updated', current.id, {
        page_id: pag(current.id),
        locale: input.locale,
        fields,
      });
      if (before !== null) {
        const after = await pathsUnder(environment.id, current.id);
        await redirectMovedPages(context, deps, before, after, 'auto_slug_change');
      }
      const texts = await translatedTexts(deps.attributes, [current.id]);
      return presentTranslation(row, written.source_hash, texts(current.id, row.locale));
    }) satisfies OperationHandler<typeof pageTranslate>,
  };

  return {
    ...handlers,

    bulkPublish: ((input, context) =>
      eachId(input.ids, (id) => handlers.publish({ id }, context))) satisfies OperationHandler<
      typeof pageBulkPublish
    >,

    bulkUnpublish: ((input, context) =>
      eachId(input.ids, (id) => handlers.unpublish({ id }, context))) satisfies OperationHandler<
      typeof pageBulkUnpublish
    >,

    bulkArchive: ((input, context) =>
      eachId(input.ids, (id) =>
        handlers.update({ id, status: 'archived' }, context),
      )) satisfies OperationHandler<typeof pageBulkArchive>,

    bulkSetChannels: (({ ids, ...channels }, context) =>
      eachId(ids, (id) =>
        handlers.update({ id, ...channels }, context),
      )) satisfies OperationHandler<typeof pageBulkSetChannels>,

    reorder: (async ({ moves }, context) => {
      for (const [index, move] of moves.entries()) {
        try {
          await handlers.update(move, context);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(
            error.items.map(({ code, field, message, message_key, details }) => ({
              code,
              field: `moves[${String(index)}].${field ?? 'id'}`,
              message,
              messageKey: message_key,
              ...(details === undefined ? {} : { details }),
            })),
            { status: error.status },
          );
        }
      }
      return { moved: moves.length };
    }) satisfies OperationHandler<typeof pageReorder>,

    bulkDelete: (async (input, context) => {
      // Child pages go first, so a parent selected with all its children has none left.
      const depths = new Map(
        (
          await db
            .select({ id: schema.page.id, path: schema.page.path_ids })
            .from(schema.page)
            .where(
              inArray(
                schema.page.id,
                input.ids.flatMap((id) => decodePublicId('pag', id) ?? []),
              ),
            )
        ).map((row) => [pag(row.id), row.path.length]),
      );
      const ids = [...input.ids].sort((a, b) => (depths.get(b) ?? 0) - (depths.get(a) ?? 0));
      return eachId(ids, (id) => handlers.delete({ id }, context));
    }) satisfies OperationHandler<typeof pageBulkDelete>,
  };
}
