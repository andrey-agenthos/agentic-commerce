import {
  ApiError,
  assertExpectedVersion,
  resolveList,
  searchError,
  type ListSpec,
  type SearchRedirect,
  type searchRedirectCreate,
  type searchRedirectDelete,
  type searchRedirectGet,
  type searchRedirectList,
  type searchRedirectUpdate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { SearchDependencies } from './ports.js';
import {
  actorColumns,
  channelIds,
  creatorColumns,
  escapeLike,
  iso,
  isoRequired,
  locales,
  normalizeTerms,
  publicId,
  rawId,
  window,
} from './support.js';

// F22 §5.1.3 query redirects (slice F22.1): normalized queries sent straight to an entity or a
// URL before searching (BR-F22-020). Matching at query time comes with F22.4.

type RedirectRow = schema.SearchRedirectRow;
type TargetType = RedirectRow['target_type'];
type Writable = {
  name: string;
  queries: string[];
  match_type: RedirectRow['match_type'];
  channel_ids: string[];
  locales: string[];
  target_type: TargetType;
  target_id: string | null;
  target_url: string | null;
  is_enabled: boolean;
  starts_at: Date | null;
  ends_at: Date | null;
};

export const MAX_SEARCH_REDIRECTS = 1000;

const TARGET_PREFIX: Record<Exclude<TargetType, 'url'>, string> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};

const LIST_SPEC: ListSpec = {
  filters: { match_type: ['eq'], target_type: ['eq', 'in'], is_enabled: ['eq'] },
  sortable: ['name', 'created_at', 'updated_at', 'hit_count'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`name`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  hit_count: sql`hit_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'srd' },
  match_type: { expr: sql`match_type`, type: 'text' },
  target_type: { expr: sql`target_type`, type: 'text' },
  is_enabled: { expr: sql`is_enabled`, type: 'boolean' },
};

export function presentRedirect(row: RedirectRow): SearchRedirect {
  return {
    id: publicId('srd', row.id),
    name: row.name,
    queries: row.queries,
    match_type: row.match_type,
    channel_ids: row.channel_ids.map((id) => publicId('chn', id)),
    locales: row.locales,
    target_type: row.target_type,
    target_id:
      row.target_type === 'url' || row.target_id === null
        ? null
        : publicId(TARGET_PREFIX[row.target_type], row.target_id),
    target_url: row.target_url,
    is_enabled: row.is_enabled,
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
    // Raw list queries return bigint as text.
    hit_count: Number(String(row.hit_count)),
    last_hit_at: iso(row.last_hit_at),
    version: row.version,
    created_at: isoRequired(row.created_at),
    updated_at: isoRequired(row.updated_at),
  };
}

/** A storefront-relative path (`/…`, not `//…`) or an absolute http(s) URL. */
export function validTargetUrl(url: string): boolean {
  if (url.startsWith('/')) return !url.startsWith('//');
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function redirectHandlers(deps: SearchDependencies) {
  async function find(environmentId: string, ref: string, lock = false): Promise<RedirectRow> {
    const id = rawId('srd', ref, 'id');
    const query = db
      .select()
      .from(schema.searchRedirect)
      .where(
        and(
          eq(schema.searchRedirect.environment_id, environmentId),
          eq(schema.searchRedirect.id, id),
        ),
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function target(
    environmentId: string,
    type: TargetType,
    targetId: string | null | undefined,
    targetUrl: string | null | undefined,
  ): Promise<{ target_id: string | null; target_url: string | null }> {
    if (type === 'url') {
      if (targetId) throw invalid('target_id', 'forbidden');
      if (!targetUrl) throw new ApiError({ code: 'REQUIRED', field: 'target_url' });
      if (!validTargetUrl(targetUrl)) throw invalid('target_url', 'url');
      return { target_id: null, target_url: targetUrl };
    }
    if (targetUrl) throw invalid('target_url', 'forbidden');
    if (!targetId) throw new ApiError({ code: 'REQUIRED', field: 'target_id' });
    const id = rawId(TARGET_PREFIX[type], targetId, 'target_id');
    const exists =
      type === 'product'
        ? await deps.products.existing(environmentId, [id])
        : await deps.targets[type](environmentId, [id]);
    if (!exists.has(id)) throw notFound('target_id');
    return { target_id: id, target_url: null };
  }

  /** BR-F22-020: an enabled redirect may not share a query with another in an overlapping scope. */
  async function assertNoOverlap(environmentId: string, values: Writable, exceptId?: string) {
    if (!values.is_enabled) return;
    const overlaps = (column: ReturnType<typeof sql>, list: string[], cast: string) =>
      list.length === 0
        ? sql`true`
        : sql`(cardinality(${column}) = 0 or ${column} && ${sql.param(list)}::${sql.raw(cast)})`;
    const found = await db.execute<{ id: string }>(sql`
      select id from search_redirect
      where environment_id = ${environmentId} and is_enabled
        and queries && ${sql.param(values.queries)}::text[]
        and ${overlaps(sql`channel_ids`, values.channel_ids, 'uuid[]')}
        and ${overlaps(sql`locales`, values.locales, 'text[]')}
        ${exceptId === undefined ? sql`` : sql`and id <> ${exceptId}`}
      limit 1`);
    if (found.rows[0]) {
      throw new ApiError({
        code: 'UNIQUE',
        field: 'queries',
        details: { redirect_id: publicId('srd', found.rows[0].id) },
      });
    }
  }

  async function writable(
    environmentId: string,
    input: {
      name: string;
      queries: readonly string[];
      match_type?: RedirectRow['match_type'] | undefined;
      channel_ids?: readonly string[] | undefined;
      locales?: readonly string[] | undefined;
      target_type: TargetType;
      target_id?: string | null | undefined;
      target_url?: string | null | undefined;
      is_enabled?: boolean | undefined;
      starts_at?: string | null | undefined;
      ends_at?: string | null | undefined;
    },
  ): Promise<Writable> {
    window(input.starts_at, input.ends_at);
    const name = input.name.trim();
    if (name.length === 0) throw invalid('name', 'empty');
    return {
      name,
      queries: normalizeTerms(input.queries, 'queries'),
      match_type: input.match_type ?? 'exact',
      channel_ids: await channelIds(deps, environmentId, input.channel_ids ?? [], 'channel_ids'),
      locales: locales(input.locales ?? [], 'locales'),
      target_type: input.target_type,
      ...(await target(environmentId, input.target_type, input.target_id, input.target_url)),
      is_enabled: input.is_enabled ?? true,
      starts_at: input.starts_at ? new Date(input.starts_at) : null,
      ends_at: input.ends_at ? new Date(input.ends_at) : null,
    };
  }

  const audit = (
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    before: RedirectRow | null,
    after: RedirectRow | null,
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action,
      resource: {
        type: 'search_redirect',
        id: (after ?? before)?.id ?? '',
        display: (after ?? before)?.name ?? '',
      },
      before,
      after,
    });

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'search_redirect.list',
        filter: input.filter ?? null,
        sort: list.sort,
        search: list.search,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const term = list.search ? `%${escapeLike(list.search)}%` : null;
      const search =
        term === null
          ? sql`true`
          : sql`(name ilike ${term} or exists (select 1 from unnest(queries) q where q ilike ${term}))`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<RedirectRow>(sql`
        select * from search_redirect where ${where}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from search_redirect where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentRedirect),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof searchRedirectList>,

    get: (async (input, context) =>
      presentRedirect(await find(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof searchRedirectGet
    >,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const values = await writable(environment.id, input);
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from search_redirect where environment_id = ${environment.id}`,
      );
      if (Number(counted.rows[0]?.n ?? 0) >= MAX_SEARCH_REDIRECTS) {
        throw searchError('SEARCH_SETTINGS_LIMIT', 'queries', { max: MAX_SEARCH_REDIRECTS });
      }
      await assertNoOverlap(environment.id, values);
      const [row] = (await db
        .insert(schema.searchRedirect)
        .values({ environment_id: environment.id, ...values, ...creatorColumns(context) })
        .returning()) as [RedirectRow];
      await audit(context, 'search_redirect.create', 'create', null, row);
      await emit(context, 'search.redirect.created', row.id, presentRedirect(row));
      return presentRedirect(row);
    }) satisfies OperationHandler<typeof searchRedirectCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      assertExpectedVersion(row.version, input.expected_version);
      const current = presentRedirect(row);
      const targetType = input.target_type ?? row.target_type;
      const keepTarget = targetType === row.target_type;
      const pick = <K extends keyof typeof input & keyof SearchRedirect>(key: K) =>
        input[key] !== undefined ? input[key] : current[key];
      const values = await writable(environment.id, {
        name: input.name ?? row.name,
        queries: input.queries ?? row.queries,
        match_type: input.match_type ?? row.match_type,
        channel_ids: input.channel_ids ?? current.channel_ids,
        locales: input.locales ?? row.locales,
        target_type: targetType,
        target_id:
          input.target_id !== undefined ? input.target_id : keepTarget ? current.target_id : null,
        target_url:
          input.target_url !== undefined
            ? input.target_url
            : keepTarget
              ? current.target_url
              : null,
        is_enabled: input.is_enabled ?? row.is_enabled,
        starts_at: pick('starts_at'),
        ends_at: pick('ends_at'),
      });
      const changes = diffFields(
        { ...row, starts_at: iso(row.starts_at), ends_at: iso(row.ends_at) },
        { ...values, starts_at: iso(values.starts_at), ends_at: iso(values.ends_at) },
        Object.keys(values),
      );
      if (Object.keys(changes).length === 0) return current;
      await assertNoOverlap(environment.id, values, row.id);
      const [saved] = (await db
        .update(schema.searchRedirect)
        .set({
          ...values,
          version: sql`${schema.searchRedirect.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.searchRedirect.id, row.id))
        .returning()) as [RedirectRow];
      await audit(context, 'search_redirect.update', 'update', row, saved);
      await emit(context, 'search.redirect.updated', saved.id, presentRedirect(saved), changes);
      return presentRedirect(saved);
    }) satisfies OperationHandler<typeof searchRedirectUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      await db.delete(schema.searchRedirect).where(eq(schema.searchRedirect.id, row.id));
      await audit(context, 'search_redirect.delete', 'delete', row, null);
      await emit(context, 'search.redirect.deleted', row.id, presentRedirect(row));
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof searchRedirectDelete>,
  };
}
