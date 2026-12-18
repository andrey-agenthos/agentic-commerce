import {
  ApiError,
  assertExpectedVersion,
  MAX_SYNC_SYNONYM_IMPORT,
  resolveList,
  searchError,
  type ListSpec,
  type SearchSynonym,
  type searchSynonymBulkImport,
  type searchSynonymCreate,
  type searchSynonymDelete,
  type searchSynonymGet,
  type searchSynonymList,
  type searchSynonymUpdate,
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
  creatorColumns,
  escapeLike,
  isoRequired,
  locales,
  normalizeTerms,
  publicId,
  rawId,
} from './support.js';

// F22 §5.1.2 synonyms (slice F22.1): equivalent sets and one-way expansions, terms normalized
// with `normalize_query`, at most 10 000 per locale (§17), identical sets in one locale UNIQUE.

type SynonymRow = schema.SearchSynonymRow;
type Shape = {
  type: 'equivalent' | 'one_way';
  locale: string | null;
  terms: string[] | null;
  input_terms: string[] | null;
  synonyms: string[] | null;
};

export const MAX_SYNONYMS_PER_LOCALE = 10_000;
const TERM_LIMITS = { maxLength: 100, maxTokens: 5 };

const LIST_SPEC: ListSpec = {
  filters: { locale: ['eq', 'in'], type: ['eq'], is_enabled: ['eq'], source: ['eq', 'in'] },
  sortable: ['created_at', 'updated_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'syn' },
  locale: { expr: sql`locale`, type: 'text' },
  type: { expr: sql`type`, type: 'text' },
  is_enabled: { expr: sql`is_enabled`, type: 'boolean' },
  source: { expr: sql`source`, type: 'text' },
};

export function presentSynonym(row: SynonymRow): SearchSynonym {
  return {
    id: publicId('syn', row.id),
    locale: row.locale,
    type: row.type,
    terms: row.terms,
    input_terms: row.input_terms,
    synonyms: row.synonyms,
    is_enabled: row.is_enabled,
    source: row.source,
    note: row.note,
    version: row.version,
    created_at: isoRequired(row.created_at),
    updated_at: isoRequired(row.updated_at),
  };
}

/** The stored shape of a set: normalized terms in the arrays its type uses (§5.1.2). */
export function synonymShape(input: {
  type: 'equivalent' | 'one_way';
  locale?: string | null | undefined;
  terms?: readonly string[] | null | undefined;
  input_terms?: readonly string[] | null | undefined;
  synonyms?: readonly string[] | null | undefined;
}): Shape {
  const locale = input.locale ? (locales([input.locale], 'locale')[0] ?? null) : null;
  if (input.type === 'equivalent') {
    if (input.input_terms?.length || input.synonyms?.length) {
      throw invalid(
        input.input_terms?.length ? 'input_terms' : 'synonyms',
        'equivalent_uses_terms',
      );
    }
    const terms = normalizeTerms(input.terms ?? [], 'terms', TERM_LIMITS);
    if (terms.length < 2) throw invalid('terms', 'min_two_distinct');
    if (terms.length > 20) throw invalid('terms', 'too_many', { max: 20 });
    return { type: 'equivalent', locale, terms, input_terms: null, synonyms: null };
  }
  if (input.terms?.length) throw invalid('terms', 'one_way_uses_input_terms');
  const inputTerms = normalizeTerms(input.input_terms ?? [], 'input_terms', TERM_LIMITS);
  const synonyms = normalizeTerms(input.synonyms ?? [], 'synonyms', TERM_LIMITS).filter(
    (term) => !inputTerms.includes(term),
  );
  if (inputTerms.length === 0) throw invalid('input_terms', 'required');
  if (inputTerms.length > 10) throw invalid('input_terms', 'too_many', { max: 10 });
  if (synonyms.length === 0) throw invalid('synonyms', 'required');
  if (synonyms.length > 20) throw invalid('synonyms', 'too_many', { max: 20 });
  return { type: 'one_way', locale, terms: null, input_terms: inputTerms, synonyms };
}

const sorted = (values: string[] | null) => (values === null ? null : [...values].sort());

export function synonymHandlers(deps: SearchDependencies) {
  async function find(environmentId: string, ref: string, lock = false): Promise<SynonymRow> {
    const id = rawId('syn', ref, 'id');
    const query = db
      .select()
      .from(schema.searchSynonym)
      .where(
        and(
          eq(schema.searchSynonym.environment_id, environmentId),
          eq(schema.searchSynonym.id, id),
        ),
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  /** The id of a set with the same terms in the same locale (order ignored), if any. */
  async function identical(environmentId: string, shape: Shape, exceptId?: string) {
    const same = (column: ReturnType<typeof sql>, values: string[] | null) =>
      values === null
        ? sql`${column} is null`
        : sql`${column} @> ${sql.param(values)}::text[] and ${column} <@ ${sql.param(values)}::text[]`;
    const found = await db.execute<{ id: string }>(sql`
      select id from search_synonym
      where environment_id = ${environmentId}
        and locale is not distinct from ${shape.locale}
        and type = ${shape.type}
        and ${same(sql`terms`, sorted(shape.terms))}
        and ${same(sql`input_terms`, sorted(shape.input_terms))}
        and ${same(sql`synonyms`, sorted(shape.synonyms))}
        ${exceptId === undefined ? sql`` : sql`and id <> ${exceptId}`}
      limit 1`);
    return found.rows[0]?.id;
  }

  async function assertCapacity(environmentId: string, locale: string | null) {
    const counted = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from search_synonym
      where environment_id = ${environmentId} and locale is not distinct from ${locale}`);
    if (Number(counted.rows[0]?.n ?? 0) >= MAX_SYNONYMS_PER_LOCALE) {
      throw searchError('SEARCH_SETTINGS_LIMIT', 'locale', { max: MAX_SYNONYMS_PER_LOCALE });
    }
  }

  async function insert(
    context: OperationContext,
    shape: Shape,
    extra: { is_enabled?: boolean; source?: SynonymRow['source']; note?: string | null },
    operation: string,
    events = true,
  ): Promise<SynonymRow> {
    const environment = environmentOf(context);
    if (await identical(environment.id, shape))
      throw new ApiError({ code: 'UNIQUE', field: 'terms' });
    await assertCapacity(environment.id, shape.locale);
    const [row] = (await db
      .insert(schema.searchSynonym)
      .values({
        environment_id: environment.id,
        ...shape,
        is_enabled: extra.is_enabled ?? true,
        source: extra.source ?? (context.via ? 'mcp' : 'manual'),
        note: extra.note ?? null,
        ...creatorColumns(context),
      })
      .returning()) as [SynonymRow];
    await writeAudit(deps.audit, context, {
      operation,
      action: 'create',
      resource: { type: 'search_synonym', id: row.id },
      after: row,
    });
    // A bulk import announces itself once (`search.synonym.bulk_imported`), not per row.
    if (events) await emit(context, 'search.synonym.created', row.id, presentSynonym(row));
    return row;
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'search_synonym.list',
        filter: input.filter ?? null,
        sort: list.sort,
        search: list.search,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const term = list.search ? `%${escapeLike(list.search.toLowerCase())}%` : null;
      const search =
        term === null
          ? sql`true`
          : sql`exists (select 1 from unnest(coalesce(terms, '{}') || coalesce(input_terms, '{}') || coalesce(synonyms, '{}')) t where t ilike ${term})`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<SynonymRow>(sql`
        select * from search_synonym where ${where}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from search_synonym where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentSynonym),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof searchSynonymList>,

    get: (async (input, context) =>
      presentSynonym(await find(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof searchSynonymGet
    >,

    create: (async (input, context) => {
      const shape = synonymShape(input);
      return presentSynonym(
        await insert(
          context,
          shape,
          {
            ...(input.is_enabled === undefined ? {} : { is_enabled: input.is_enabled }),
            ...(input.source === undefined ? {} : { source: input.source }),
            ...(input.note === undefined ? {} : { note: input.note }),
          },
          'search_synonym.create',
        ),
      );
    }) satisfies OperationHandler<typeof searchSynonymCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      assertExpectedVersion(row.version, input.expected_version);
      const type = input.type ?? row.type;
      const pick = <K extends 'terms' | 'input_terms' | 'synonyms'>(key: K) =>
        input[key] !== undefined ? input[key] : type === row.type ? row[key] : null;
      const shape = synonymShape({
        type,
        locale: input.locale !== undefined ? input.locale : row.locale,
        terms: pick('terms'),
        input_terms: pick('input_terms'),
        synonyms: pick('synonyms'),
      });
      if (await identical(environment.id, shape, row.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'terms' });
      }
      if (shape.locale !== row.locale) await assertCapacity(environment.id, shape.locale);
      const next = {
        ...shape,
        is_enabled: input.is_enabled ?? row.is_enabled,
        note: input.note !== undefined ? input.note : row.note,
      };
      const changes = diffFields(row, next, Object.keys(next));
      if (Object.keys(changes).length === 0) return presentSynonym(row);
      const [saved] = (await db
        .update(schema.searchSynonym)
        .set({
          ...next,
          version: sql`${schema.searchSynonym.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.searchSynonym.id, row.id))
        .returning()) as [SynonymRow];
      await writeAudit(deps.audit, context, {
        operation: 'search_synonym.update',
        action: 'update',
        resource: { type: 'search_synonym', id: row.id },
        before: row,
        after: saved,
      });
      await emit(context, 'search.synonym.updated', saved.id, presentSynonym(saved), changes);
      return presentSynonym(saved);
    }) satisfies OperationHandler<typeof searchSynonymUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      await db.delete(schema.searchSynonym).where(eq(schema.searchSynonym.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'search_synonym.delete',
        action: 'delete',
        resource: { type: 'search_synonym', id: row.id },
        before: row,
        after: null,
      });
      await emit(context, 'search.synonym.deleted', row.id, presentSynonym(row));
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof searchSynonymDelete>,

    bulkImport: (async (input, context) => {
      const environment = environmentOf(context);
      if (input.rows.length > MAX_SYNC_SYNONYM_IMPORT) throw invalid('rows', 'too_many');
      const errors: { row: number; code: string; field: string }[] = [];
      const shapes: { index: number; shape: Shape }[] = [];
      input.rows.forEach((row, index) => {
        try {
          shapes.push({ index, shape: synonymShape(row) });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({
            row: index,
            code: error.items[0]?.code ?? 'INVALID',
            field: error.items[0]?.field ?? 'rows',
          });
        }
      });
      if (input.mode === 'replace_locale') {
        const replaced = [...new Set(shapes.map(({ shape }) => shape.locale))];
        for (const locale of replaced) {
          await db.execute(sql`
            delete from search_synonym
            where environment_id = ${environment.id} and locale is not distinct from ${locale}`);
        }
      }
      let created = 0;
      for (const { index, shape } of shapes) {
        try {
          await db.transaction(() =>
            insert(context, shape, { source: 'import' }, 'search_synonym.bulk_import', false),
          );
          created += 1;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({
            row: index,
            code: error.items[0]?.code ?? 'INVALID',
            field: error.items[0]?.field ?? 'rows',
          });
        }
      }
      errors.sort((a, b) => a.row - b.row);
      const locales = [...new Set(shapes.map(({ shape }) => shape.locale))];
      await emit(context, 'search.synonym.bulk_imported', environment.id, {
        locale: locales.length === 1 ? (locales[0] ?? null) : null,
        created,
        updated: 0,
        failed: errors.length,
      });
      return { created, updated: 0, errors };
    }) satisfies OperationHandler<typeof searchSynonymBulkImport>,
  };
}
