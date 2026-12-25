import {
  ApiError,
  assertExpectedVersion,
  brandGet,
  categoryGet,
  collectionGet,
  contentError,
  decodePublicId,
  encodePublicId,
  productGet,
  resolveList,
  type ListSpec,
  type Operation,
  MAX_REDIRECT_CSV_ROWS,
  MAX_REDIRECT_PURGE,
  parseRedirectCsv,
  type RedirectCsvProblem,
  type redirectsFromCsvText,
  type urlRedirectBulkCreate,
  type urlRedirectBulkDelete,
  type urlRedirectBulkDisable,
  type urlRedirectBulkEnable,
  type urlRedirectCreate,
  type urlRedirectDelete,
  type urlRedirectGet,
  type urlRedirectList,
  type urlRedirectPurgeUnused,
  type urlRedirectTest,
  type urlRedirectUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import { uniqueViolation } from '../brands/brand.handlers.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { eachId } from './bulk.js';
import { findPage, findPageType, pagePath, slugChain } from './pages.js';
import type { ContentDependencies } from './ports.js';
import {
  compilePattern,
  ENTITY_PREFIX,
  isReservedSource,
  lookupRedirect,
  matchRule,
  normalizePath,
  presentRedirect,
  rdr,
  type EntityPathResolver,
  type LookupTrace,
} from './redirects.js';

// F21 §9.4 redirects (slice F21.5, MVP part; bulk operations F21.14) and the write rules of §8.4.4.

type RedirectRow = schema.UrlRedirectRow;
type Insert = typeof schema.urlRedirect.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof urlRedirectCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof urlRedirectUpdate>>[0];
type BulkCreateInput = Parameters<OperationHandler<typeof urlRedirectBulkCreate>>[0];
type BulkItemError = { code: string; field: string | null; message: string };

/** The first problem of a refused item, for per-item results; other errors are rethrown. */
function itemError(error: unknown): BulkItemError {
  if (!(error instanceof ApiError)) throw error;
  const first = error.items[0];
  return {
    code: first?.code ?? 'INTERNAL',
    field: first?.field ?? null,
    message: first?.message ?? '',
  };
}

const MAX_HOPS = 10;

const LIST_SPEC: ListSpec = {
  filters: {
    match_type: ['eq', 'in'],
    status_code: ['eq', 'in'],
    origin: ['eq', 'in'],
    is_enabled: ['eq'],
    target_type: ['eq', 'in'],
    hit_count: ['eq', 'gte', 'lte', 'gt', 'lt', 'between'],
    last_hit_at: ['gte', 'lte', 'gt', 'lt', 'between', 'is_null'],
  },
  sortable: ['source_path', 'hit_count', 'last_hit_at', 'created_at', 'priority'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  source_path: sql`source_path`,
  hit_count: sql`hit_count`,
  last_hit_at: sql`last_hit_at`,
  created_at: sql`created_at`,
  priority: sql`priority`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'rdr' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  match_type: { expr: sql`match_type`, type: 'text' },
  status_code: { expr: sql`status_code`, type: 'number' },
  origin: { expr: sql`origin`, type: 'text' },
  is_enabled: { expr: sql`is_enabled`, type: 'boolean' },
  target_type: { expr: sql`target_type`, type: 'text' },
  hit_count: { expr: sql`hit_count`, type: 'number' },
  last_hit_at: { expr: sql`last_hit_at`, type: 'timestamp' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** Calls an owner's admin `get` with the caller's context; null when it does not exist. */
async function ownerGet<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  id: string,
  context: OperationContext,
): Promise<z.output<O['output']> | null> {
  const handler = handlers.get(operation.name);
  if (!handler) return null;
  try {
    return (await handler({ id }, { ...context, operation: operation.name })) as z.output<
      O['output']
    >;
  } catch (error) {
    if (error instanceof ApiError && error.items.some((item) => item.code === 'NOT_FOUND')) {
      return null;
    }
    throw error;
  }
}

/**
 * The default-pattern path (§8.3.1) of an entity that exists, through its owner's admin read
 * (03 C-24 b), pages through F21's own tables.
 */
export function adminEntityPaths(
  handlers: OperationHandlers,
  context: OperationContext,
): EntityPathResolver {
  const base = async (type: string, rawId: string | null): Promise<string | null> => {
    if (type === 'home') return '/';
    if (rawId === null) return null;
    const id = encodePublicId(ENTITY_PREFIX[type] ?? 'ent', rawId);
    switch (type) {
      case 'category': {
        const found = await ownerGet(handlers, categoryGet, id, context);
        return found ? `${CATEGORY_ROUTE_PREFIX}${found.slug_path}` : null;
      }
      case 'product': {
        const found = await ownerGet(handlers, productGet, id, context);
        return found ? `/products/${found.slug}` : null;
      }
      case 'collection': {
        const found = await ownerGet(handlers, collectionGet, id, context);
        return found ? `/collections/${found.slug}` : null;
      }
      case 'brand': {
        const found = await ownerGet(handlers, brandGet, id, context);
        return found ? `/brands/${found.slug}` : null;
      }
      case 'page': {
        const environment = environmentOf(context);
        const page = await findPage(environment.id, id).catch(() => null);
        if (!page) return null;
        const pageType = await findPageType(
          environment.id,
          encodePublicId('ptp', page.page_type_id),
        );
        return pagePath(pageType, await slugChain(page));
      }
      default:
        return null;
    }
  };
  return async (type, rawId, locale) => {
    const path = await base(type, rawId);
    if (path === null || locale === undefined) return path;
    return path === '/' ? `/${locale}` : `/${locale}${path}`;
  };
}

export type RedirectDraft = Omit<
  Insert,
  'id' | 'environment_id' | 'source_path_normalized' | 'version' | 'created_at' | 'updated_at'
>;

/** §8.4.4 on a draft: normalization, reserved sources, chain collapse and loops. */
async function prepare(
  environmentId: string,
  draft: RedirectDraft,
  selfId: string | undefined,
  resolve: EntityPathResolver,
): Promise<{
  values: RedirectDraft & { source_path_normalized: string };
  collapsedFrom: string | null;
}> {
  const matchType = draft.match_type ?? 'exact';
  const caseSensitive = draft.case_sensitive ?? false;
  const matchQuery = draft.match_query ?? false;
  if (matchQuery && matchType !== 'exact') throw invalid('match_query', 'exact_only');
  const source = normalizePath(draft.source_path, { caseSensitive, matchQuery });
  if (isReservedSource(source.split('?')[0] ?? source)) {
    throw contentError('SOURCE_RESERVED', 'source_path');
  }
  if (matchType === 'pattern') compilePattern(source);
  const values = { ...draft, match_type: matchType, source_path_normalized: source };
  let collapsedFrom: string | null = null;
  const status = values.status_code ?? 301;
  if ((status === 410) !== (values.target_type === 'none')) {
    throw invalid('status_code', 'gone_has_no_target');
  }
  switch (values.target_type) {
    case 'path': {
      if (!values.target_path) throw new ApiError({ code: 'REQUIRED', field: 'target_path' });
      if (!values.target_path.startsWith('/')) {
        throw new ApiError({ code: 'INVALID_FORMAT', field: 'target_path' });
      }
      let target = normalizePath(values.target_path, { caseSensitive: true, field: 'target_path' });
      let stillPath = true;
      // Forward collapse over exact redirects in the same scope (BR-F21-42).
      for (let hops = 0; hops < MAX_HOPS && matchType === 'exact'; hops += 1) {
        const next = await db.execute<RedirectRow>(sql`select * from url_redirect
          where environment_id = ${environmentId} and is_enabled and match_type = 'exact'
            and source_path_normalized = ${target.toLowerCase()}
            and channel_id is not distinct from ${values.channel_id ?? null}
            and locale is not distinct from ${values.locale ?? null}
            ${selfId ? sql`and id <> ${selfId}` : sql``} limit 1`);
        const hop = next.rows[0];
        if (!hop) break;
        collapsedFrom ??= values.target_path;
        stillPath = hop.target_type === 'path';
        if (hop.target_type === 'path' && hop.target_path !== null) {
          target = hop.target_path;
          continue;
        }
        Object.assign(values, {
          target_type: hop.target_type,
          target_path: null,
          target_url: hop.target_url,
          target_entity_type: hop.target_entity_type,
          target_entity_id: hop.target_entity_id,
          ...(hop.target_type === 'none' ? { status_code: 410 } : {}),
        });
        break;
      }
      if (stillPath) {
        values.target_path = target;
        const self = { ...values, case_sensitive: caseSensitive };
        if (
          target.toLowerCase() === source.toLowerCase() ||
          (matchType !== 'exact' && matchRule(self, target) !== null)
        ) {
          throw contentError('REDIRECT_LOOP', 'target_path');
        }
      }
      break;
    }
    case 'url':
      if (!values.target_url) throw new ApiError({ code: 'REQUIRED', field: 'target_url' });
      if (!/^https?:\/\/[^\s/]+/i.test(values.target_url)) {
        throw new ApiError({ code: 'INVALID_FORMAT', field: 'target_url' });
      }
      break;
    case 'entity': {
      if (!values.target_entity_type) {
        throw new ApiError({ code: 'REQUIRED', field: 'target_entity' });
      }
      const path = await resolve(values.target_entity_type, values.target_entity_id ?? null);
      if (path === null) throw notFound('target_entity.id');
      if (path.toLowerCase() === source.toLowerCase()) {
        throw contentError('REDIRECT_LOOP', 'target_entity');
      }
      break;
    }
    case 'none':
      break;
  }
  return { values, collapsedFrom };
}

/** Clears the target columns the target type does not use. */
function targetColumns(values: RedirectDraft): Partial<Insert> {
  return {
    target_path: values.target_type === 'path' ? (values.target_path ?? null) : null,
    target_url: values.target_type === 'url' ? (values.target_url ?? null) : null,
    target_entity_type:
      values.target_type === 'entity' ? (values.target_entity_type ?? null) : null,
    target_entity_id: values.target_type === 'entity' ? (values.target_entity_id ?? null) : null,
  };
}

/** Backward collapse (BR-F21-42): exact path redirects onto `source` now go to its target. */
async function rewriteIncoming(context: OperationContext, row: RedirectRow): Promise<number> {
  if (row.match_type !== 'exact' || !row.is_enabled) return 0;
  const incoming = await db.execute<RedirectRow>(sql`select * from url_redirect
    where environment_id = ${row.environment_id} and is_enabled and target_type = 'path'
      and lower(target_path) = ${row.source_path_normalized.toLowerCase()} and id <> ${row.id}
      and channel_id is not distinct from ${row.channel_id}
      and locale is not distinct from ${row.locale}`);
  for (const other of incoming.rows) {
    const [updated] = await db
      .update(schema.urlRedirect)
      .set({
        target_type: row.target_type,
        target_path: row.target_path,
        target_url: row.target_url,
        target_entity_type: row.target_entity_type,
        target_entity_id: row.target_entity_id,
        status_code:
          row.target_type === 'none' ? 410 : other.status_code === 410 ? 301 : other.status_code,
        version: sql`${schema.urlRedirect.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.urlRedirect.id, other.id))
      .returning();
    if (updated) await emit(context, 'url_redirect.updated', updated.id, presentRedirect(updated));
  }
  return incoming.rows.length;
}

/**
 * Creates a redirect, or (auto origins) updates the enabled exact one of the same source and
 * scope (BR-F21-44). Used by `url_redirect.create` and the F08 category redirect port.
 */
export async function upsertRedirect(
  context: OperationContext,
  draft: RedirectDraft,
  resolve: EntityPathResolver,
  deps: ContentDependencies,
): Promise<{ row: RedirectRow; collapsedFrom: string | null; rewritten: number }> {
  const environment = environmentOf(context);
  const { values, collapsedFrom } = await prepare(environment.id, draft, undefined, resolve);
  const auto =
    values.origin !== undefined && values.origin !== 'manual' && values.origin !== 'import';
  let row: RedirectRow | undefined;
  if (auto && values.match_type === 'exact') {
    const [existing] = await db
      .select()
      .from(schema.urlRedirect)
      .where(
        and(
          eq(schema.urlRedirect.environment_id, environment.id),
          eq(schema.urlRedirect.is_enabled, true),
          eq(schema.urlRedirect.match_type, 'exact'),
          eq(schema.urlRedirect.source_path_normalized, values.source_path_normalized),
          sql`${schema.urlRedirect.channel_id} is not distinct from ${values.channel_id ?? null}`,
          sql`${schema.urlRedirect.locale} is not distinct from ${values.locale ?? null}`,
        ),
      )
      .limit(1);
    if (existing) {
      [row] = await db
        .update(schema.urlRedirect)
        .set({
          ...values,
          ...targetColumns(values),
          version: sql`${schema.urlRedirect.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.urlRedirect.id, existing.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await emit(context, 'url_redirect.updated', row.id, presentRedirect(row));
      return { row, collapsedFrom, rewritten: await rewriteIncoming(context, row) };
    }
  }
  try {
    [row] = await db
      .insert(schema.urlRedirect)
      .values({
        ...values,
        ...targetColumns(values),
        id: newId(),
        environment_id: environment.id,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
  } catch (error) {
    throw uniqueViolation(error, 'source_path');
  }
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  const rewritten = await rewriteIncoming(context, row);
  await writeAudit(deps.audit, context, {
    operation: 'url_redirect.create',
    action: 'create',
    resource: { type: 'url_redirect', id: row.id, display: row.source_path },
    after: row,
  });
  await emit(context, 'url_redirect.created', row.id, presentRedirect(row));
  return { row, collapsedFrom, rewritten };
}

/**
 * BR-F21-43 reclaim: enabled, non-forced exact redirects from `path` are disabled when an entity
 * becomes visible there.
 */
export async function reclaimPath(
  context: OperationContext,
  path: string,
  locale: string | null,
): Promise<number> {
  const environment = environmentOf(context);
  const source = normalizePath(path);
  const rows = await db
    .update(schema.urlRedirect)
    .set({
      is_enabled: false,
      disabled_reason: 'reclaimed',
      version: sql`${schema.urlRedirect.version} + 1`,
      ...actorColumns(context),
    })
    .where(
      and(
        eq(schema.urlRedirect.environment_id, environment.id),
        eq(schema.urlRedirect.is_enabled, true),
        eq(schema.urlRedirect.is_forced, false),
        eq(schema.urlRedirect.match_type, 'exact'),
        eq(schema.urlRedirect.source_path_normalized, source),
        locale === null ? sql`true` : sql`(locale is null or locale = ${locale})`,
      ),
    )
    .returning();
  for (const row of rows) await emit(context, 'url_redirect.updated', row.id, presentRedirect(row));
  return rows.length;
}

function draftOf(input: CreateInput | UpdateInput, current?: RedirectRow): RedirectDraft {
  const out: Partial<RedirectDraft> = current ? { ...current } : {};
  if (input.match_type !== undefined) out.match_type = input.match_type;
  if (input.source_path !== undefined) out.source_path = input.source_path;
  if (input.match_query !== undefined) out.match_query = input.match_query;
  if (input.case_sensitive !== undefined) out.case_sensitive = input.case_sensitive;
  if (input.channel_id !== undefined) {
    if (input.channel_id === null) out.channel_id = null;
    else {
      const raw = decodePublicId('chn', input.channel_id);
      if (raw === undefined) throw notFound('channel_id');
      out.channel_id = raw;
    }
  }
  if (input.locale !== undefined) out.locale = input.locale;
  if (input.apply_to_locale_variants !== undefined) {
    out.apply_to_locale_variants = input.apply_to_locale_variants;
  }
  if (input.target_type !== undefined) out.target_type = input.target_type;
  if (input.target_path !== undefined) out.target_path = input.target_path;
  if (input.target_url !== undefined) out.target_url = input.target_url;
  if (input.target_entity !== undefined) {
    if (input.target_entity === null) {
      out.target_entity_type = null;
      out.target_entity_id = null;
    } else {
      out.target_entity_type = input.target_entity.type;
      if (input.target_entity.type === 'home') out.target_entity_id = null;
      else {
        const prefix = ENTITY_PREFIX[input.target_entity.type] ?? '';
        const raw =
          input.target_entity.id === undefined
            ? undefined
            : decodePublicId(prefix, input.target_entity.id);
        if (raw === undefined) throw notFound('target_entity.id');
        out.target_entity_id = raw;
      }
    }
  }
  if (input.status_code !== undefined) out.status_code = input.status_code;
  else if (!current) out.status_code = input.target_type === 'none' ? 410 : 301;
  if (input.preserve_query !== undefined) out.preserve_query = input.preserve_query;
  if (input.preserve_suffix !== undefined) out.preserve_suffix = input.preserve_suffix;
  if (input.is_forced !== undefined) out.is_forced = input.is_forced;
  if (input.priority !== undefined) out.priority = input.priority;
  if (input.starts_at !== undefined)
    out.starts_at = input.starts_at ? new Date(input.starts_at) : null;
  if (input.expires_at !== undefined) {
    out.expires_at = input.expires_at ? new Date(input.expires_at) : null;
  }
  if (out.starts_at && out.expires_at && out.expires_at <= out.starts_at) {
    throw new ApiError({ code: 'OUT_OF_RANGE', field: 'expires_at' });
  }
  if (input.note !== undefined) out.note = input.note;
  if (out.source_path === undefined || out.target_type === undefined) {
    throw new ApiError({ code: 'REQUIRED', field: 'source_path' });
  }
  return out as RedirectDraft;
}

async function findRedirect(environmentId: string, ref: string, lock = false) {
  const id = decodePublicId('rdr', ref);
  if (id === undefined) throw notFound('id');
  const query = db
    .select()
    .from(schema.urlRedirect)
    .where(and(eq(schema.urlRedirect.environment_id, environmentId), eq(schema.urlRedirect.id, id)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

export function redirectHandlers(deps: ContentDependencies, handlers: OperationHandlers) {
  async function updateOne(input: UpdateInput, context: OperationContext) {
    const environment = environmentOf(context);
    const current = await findRedirect(environment.id, input.id, true);
    if (input.expected_version !== undefined) {
      assertExpectedVersion(current.version, input.expected_version);
    }
    const { values } = await prepare(
      environment.id,
      draftOf(input, current),
      current.id,
      adminEntityPaths(handlers, context),
    );
    const enabled = input.is_enabled ?? current.is_enabled;
    let updated: RedirectRow | undefined;
    try {
      [updated] = await db
        .update(schema.urlRedirect)
        .set({
          ...values,
          ...targetColumns(values),
          is_enabled: enabled,
          disabled_reason: enabled
            ? null
            : input.is_enabled === false
              ? 'manual'
              : current.disabled_reason,
          version: sql`${schema.urlRedirect.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.urlRedirect.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'source_path');
    }
    if (!updated) throw notFound();
    await rewriteIncoming(context, updated);
    await writeAudit(deps.audit, context, {
      operation: 'url_redirect.update',
      action: 'update',
      resource: { type: 'url_redirect', id: updated.id, display: updated.source_path },
      before: current,
      after: updated,
    });
    const out = presentRedirect(updated);
    await emit(context, 'url_redirect.updated', updated.id, out);
    return out;
  }

  async function deleteOne(ref: string, context: OperationContext, operation: string) {
    const environment = environmentOf(context);
    const row = await findRedirect(environment.id, ref, true);
    await db.delete(schema.urlRedirect).where(eq(schema.urlRedirect.id, row.id));
    await writeAudit(deps.audit, context, {
      operation,
      action: 'delete',
      resource: { type: 'url_redirect', id: row.id, display: row.source_path },
      before: row,
    });
    await emit(context, 'url_redirect.deleted', row.id, presentRedirect(row));
  }

  /**
   * One `bulk_create` item: an enabled exact redirect of the same source and scope is skipped,
   * updated to the new target, or refused as UNIQUE, as `on_conflict` says.
   */
  async function createItem(
    item: BulkCreateInput['items'][number],
    input: BulkCreateInput,
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    const onConflict = input.on_conflict ?? 'error';
    const draft = draftOf(item);
    if (onConflict !== 'error' && (draft.match_type ?? 'exact') === 'exact') {
      const source = normalizePath(draft.source_path, {
        caseSensitive: draft.case_sensitive ?? false,
        matchQuery: draft.match_query ?? false,
      });
      const [existing] = await db
        .select()
        .from(schema.urlRedirect)
        .where(
          and(
            eq(schema.urlRedirect.environment_id, environment.id),
            eq(schema.urlRedirect.is_enabled, true),
            eq(schema.urlRedirect.match_type, 'exact'),
            eq(schema.urlRedirect.source_path_normalized, source),
            sql`${schema.urlRedirect.channel_id} is not distinct from ${draft.channel_id ?? null}`,
            sql`${schema.urlRedirect.locale} is not distinct from ${draft.locale ?? null}`,
          ),
        )
        .limit(1);
      if (existing && onConflict === 'skip') {
        return { status: 'skipped' as const, redirect_id: rdr(existing.id), error: null };
      }
      if (existing) {
        const updated = await updateOne({ ...item, id: rdr(existing.id) }, context);
        return { status: 'updated' as const, redirect_id: updated.id, error: null };
      }
    }
    const { row } = await upsertRedirect(
      context,
      { ...draft, origin: input.origin ?? 'manual' },
      adminEntityPaths(handlers, context),
      deps,
    );
    return { status: 'created' as const, redirect_id: rdr(row.id), error: null };
  }

  return {
    create: (async (input, context) => {
      const { row, collapsedFrom, rewritten } = await upsertRedirect(
        context,
        { ...draftOf(input), origin: 'manual' },
        adminEntityPaths(handlers, context),
        deps,
      );
      return {
        ...presentRedirect(row),
        collapsed_from: collapsedFrom,
        rewritten_redirects: rewritten,
      };
    }) satisfies OperationHandler<typeof urlRedirectCreate>,

    update: (async (input, context) => updateOne(input, context)) satisfies OperationHandler<
      typeof urlRedirectUpdate
    >,

    get: (async (input, context) =>
      presentRedirect(
        await findRedirect(environmentOf(context).id, input.id),
      )) satisfies OperationHandler<typeof urlRedirectGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'url_redirect.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(source_path ilike ${`%${escapeLike(list.search)}%`} or target_path ilike ${`%${escapeLike(list.search)}%`} or target_url ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<RedirectRow>(sql`select * from url_redirect
        where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)} limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from url_redirect where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentRedirect),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof urlRedirectList>,

    delete: (async (input, context) => {
      await deleteOne(input.id, context, 'url_redirect.delete');
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof urlRedirectDelete>,

    bulkCreate: (async (input, context) => {
      const results = [];
      for (const [index, item] of input.items.entries()) {
        try {
          results.push({
            index,
            ...(await db.transaction(() => createItem(item, input, context))),
          });
        } catch (error) {
          results.push({
            index,
            status: 'failed' as const,
            redirect_id: null,
            error: itemError(error),
          });
        }
      }
      return { results };
    }) satisfies OperationHandler<typeof urlRedirectBulkCreate>,

    /** F21.15 `redirects_from_csv_text`: the dashboard CSV, read on the server, one row at a time. */
    fromCsv: (async (input, context) => {
      const parsed = parseRedirectCsv(input.csv);
      const problems: { line: number; reason: RedirectCsvProblem['reason'] | 'too_many_rows' }[] = [
        ...parsed.problems,
      ];
      const rows = parsed.rows.slice(0, MAX_REDIRECT_CSV_ROWS);
      for (const row of parsed.rows.slice(MAX_REDIRECT_CSV_ROWS)) {
        problems.push({ line: row.line, reason: 'too_many_rows' });
      }
      const results = [];
      if (input.dry_run !== true) {
        const options: BulkCreateInput = {
          items: [],
          origin: 'import',
          ...(input.on_conflict === undefined ? {} : { on_conflict: input.on_conflict }),
        };
        for (const row of rows) {
          try {
            results.push({
              line: row.line,
              ...(await db.transaction(() => createItem(row.item, options, context))),
            });
          } catch (error) {
            results.push({
              line: row.line,
              status: 'failed' as const,
              redirect_id: null,
              error: itemError(error),
            });
          }
        }
      }
      return { rows: rows.length, problems, results };
    }) satisfies OperationHandler<typeof redirectsFromCsvText>,

    bulkDelete: (async (input, context) =>
      eachId(input.ids, (id) =>
        deleteOne(id, context, 'url_redirect.bulk_delete'),
      )) satisfies OperationHandler<typeof urlRedirectBulkDelete>,

    purgeUnused: (async (input, context) => {
      const environment = environmentOf(context);
      const before = new Date(Date.now() - input.no_hits_days * 86_400_000);
      const unused = sql`environment_id = ${environment.id}
        and created_at < ${before} and updated_at < ${before}
        and (last_hit_at is null or last_hit_at < ${before})
        ${input.origin === undefined ? sql`` : sql`and origin = ${input.origin}`}`;
      const total = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from url_redirect where ${unused}`,
      );
      const rows = (
        await db.execute<schema.UrlRedirectRow>(sql`select * from url_redirect where ${unused}
          order by created_at, id limit ${input.dry_run === true ? 20 : MAX_REDIRECT_PURGE}`)
      ).rows;
      const sample = rows.slice(0, 20).map(presentRedirect);
      if (input.dry_run !== true) {
        for (const row of rows) await deleteOne(rdr(row.id), context, 'url_redirect.purge_unused');
      }
      return {
        count: Number(total.rows[0]?.n ?? 0),
        deleted: input.dry_run === true ? 0 : rows.length,
        sample,
      };
    }) satisfies OperationHandler<typeof urlRedirectPurgeUnused>,

    bulkEnable: (async (input, context) =>
      eachId(input.ids, (id) =>
        updateOne({ id, is_enabled: true }, context),
      )) satisfies OperationHandler<typeof urlRedirectBulkEnable>,

    bulkDisable: (async (input, context) =>
      eachId(input.ids, (id) =>
        updateOne({ id, is_enabled: false }, context),
      )) satisfies OperationHandler<typeof urlRedirectBulkDisable>,

    test: (async (input, context) => {
      const environment = environmentOf(context);
      let channelId: string | null = null;
      if (input.channel_id !== undefined) {
        const raw = decodePublicId('chn', input.channel_id);
        if (raw === undefined) throw notFound('channel_id');
        channelId = raw;
      }
      const trace: LookupTrace = [];
      const found = await lookupRedirect(
        environment.id,
        input.path,
        {
          channelId,
          locale: input.locale ?? null,
          isLocale: (segment) => deps.locales.isTranslatable(segment),
        },
        adminEntityPaths(handlers, context),
        trace,
      );
      return { result: found?.result ?? null, trace };
    }) satisfies OperationHandler<typeof urlRedirectTest>,
  };
}

export { rdr };
