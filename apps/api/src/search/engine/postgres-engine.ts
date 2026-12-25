import { db, newId, schema, sql, type SQL } from '@commerce/db';
import {
  analyzerFor,
  BUILT_IN_ANALYZERS,
  fold,
  identifierForm,
  textSearchConfig,
} from './analyzers.js';
import {
  MAX_BULK_BYTES,
  MAX_BULK_OPERATIONS,
  type BulkOperation,
  type BulkResult,
  type EngineCapabilities,
  type EngineHealth,
  type FacetRequest,
  type FacetResult,
  type FilterNode,
  type IndexField,
  type IndexSchema,
  type IndexSettings,
  type SearchEngine,
  type SearchHit,
  type SearchRequest,
  type SearchResult,
  type SortClause,
} from './contract.js';
import { filterPath, FilterPathError, variantPath } from './filter-path.js';

// F22 §8.12 built-in engine on Postgres (04 §9: weighted `tsvector` with folding, `pg_trgm` for
// typo tolerance and prefixes, SQL aggregates for facets). Every table is environment-scoped by
// row-level security, so index names never cross environments (T-1). Runs inside the caller's
// scoped transaction (`runInScope`).

export const MAX_DOC_BYTES = 512 * 1024;
export const MAX_RESULT_WINDOW = 10_000;
const TERM_SIZE_CAP = 200;

type IndexRow = { name: string; schema: IndexSchema; settings: IndexSettings };
type Vectors = {
  weighted: Record<'A' | 'B' | 'C' | 'D', string>;
  exact: string;
  autocomplete: string;
  identifiers: string[];
};

export class SearchEngineError extends Error {
  constructor(
    readonly code: 'INDEX_NOT_FOUND' | 'BULK_TOO_LARGE' | 'BAD_REQUEST',
    message: string,
  ) {
    super(message);
  }
}

/** Every value at a dotted path, arrays unwrapped at any level. */
export function valuesAt(doc: unknown, path: string): unknown[] {
  let current: unknown[] = [doc];
  for (const part of path.split('.')) {
    const next: unknown[] = [];
    for (const value of current.flat(Infinity)) {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const child = (value as Record<string, unknown>)[part];
        if (child !== undefined && child !== null) next.push(child);
      }
    }
    current = next;
  }
  return current.flat(Infinity).filter((value) => value !== null && value !== undefined);
}

const weightClass = (weight: number): 'A' | 'B' | 'C' | 'D' =>
  weight >= 8 ? 'A' : weight >= 5 ? 'B' : weight >= 2 ? 'C' : 'D';

/** What a document contributes to the text columns, by the index schema. */
export function vectorsOf(
  fields: readonly IndexField[],
  doc: Record<string, unknown>,
  weights: Record<string, number> = {},
): Vectors {
  const weighted = { A: [] as string[], B: [] as string[], C: [] as string[], D: [] as string[] };
  const exact: string[] = [];
  const autocomplete: string[] = [];
  const identifiers = new Set<string>();
  for (const field of fields) {
    const values = valuesAt(doc, field.path).map((value) => String(value));
    if (values.length === 0) continue;
    if (field.type === 'identifier') {
      for (const value of values) {
        identifiers.add(value.toLowerCase());
        identifiers.add(identifierForm(value));
      }
    }
    const weight = weights[field.path] ?? field.weight;
    if (
      weight !== undefined &&
      (field.type === 'text' || field.type === 'keyword' || field.type === 'identifier')
    ) {
      weighted[weightClass(weight)].push(...values.map(fold));
      exact.push(...values.map((value) => value.toLowerCase()));
    }
    if (field.autocomplete) autocomplete.push(...values.map(fold));
  }
  return {
    weighted: {
      A: weighted.A.join(' '),
      B: weighted.B.join(' '),
      C: weighted.C.join(' '),
      D: weighted.D.join(' '),
    },
    exact: exact.join(' '),
    autocomplete: autocomplete.join(' '),
    identifiers: [...identifiers].filter((value) => value.length > 0),
  };
}

/** A token's words as a safe `to_tsquery('simple', …)` prefix query, or null. */
function prefixQuery(text: string): string | null {
  const words = fold(text).match(/[\p{L}\p{N}]+/gu);
  if (!words || words.length === 0) return null;
  return words.map((word, index) => (index === words.length - 1 ? `${word}:*` : word)).join(' & ');
}

const jsonPathExists = (node: FilterNode) => {
  const compiled = filterPath(node);
  return sql`jsonb_path_exists(d.doc, ${compiled.path}::jsonpath, ${JSON.stringify(compiled.vars)}::jsonb)`;
};

function pathSql(path: string): SQL {
  const parts = path.split('.');
  for (const part of parts) {
    if (!/^[a-z_][a-z0-9_-]*$/i.test(part))
      throw new SearchEngineError('BAD_REQUEST', `Bad path ${path}`);
  }
  return sql`${`{${parts.join(',')}}`}::text[]`;
}

/** §8.5 `nice_buckets`: boundaries on a step of {1, 2, 2.5, 5} × 10^k. */
export function niceBuckets(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (max <= min) return [Math.floor(min), Math.floor(min) + 1];
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let value = start; value <= end + step / 2; value += step)
    out.push(Number(value.toFixed(6)));
  return out;
}

/** The synonyms a token expands to under the index settings (equivalent sets, one-way rules). */
export function expand(token: string, settings: IndexSettings): string[] {
  const folded = fold(token);
  const out = new Set<string>();
  for (const synonym of settings.synonyms ?? []) {
    if (synonym.type === 'equivalent') {
      const terms = (synonym.terms ?? []).map(fold);
      if (terms.includes(folded)) terms.forEach((term) => out.add(term));
    } else if ((synonym.input_terms ?? []).map(fold).includes(folded)) {
      (synonym.synonyms ?? []).forEach((term) => out.add(fold(term)));
    }
  }
  out.delete(folded);
  return [...out];
}

/** The database's own message rather than the driver's query dump. */
function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? error.cause.message : error.message;
}

export class PostgresSearchEngine implements SearchEngine {
  capabilities(): EngineCapabilities {
    return {
      nested_variants: true,
      query_time_boosts: true,
      disjunctive_facets_single_request: true,
      synonyms_query_time: true,
      max_result_window: MAX_RESULT_WINDOW,
      analyzers: [...BUILT_IN_ANALYZERS],
      supports_alias_swap: true,
      max_doc_bytes: MAX_DOC_BYTES,
    };
  }

  private async index(nameOrAlias: string): Promise<IndexRow> {
    const found = await db.execute<IndexRow>(sql`
      select i.name, i.schema, i.settings from search_engine_index i
      where i.name = coalesce(
        (select a.index_name from search_engine_alias a where a.alias = ${nameOrAlias}),
        ${nameOrAlias})
      limit 1`);
    const row = found.rows[0];
    if (!row) throw new SearchEngineError('INDEX_NOT_FOUND', `No index ${nameOrAlias}`);
    return row;
  }

  async createIndex(
    name: string,
    indexSchema: IndexSchema,
    settings: IndexSettings,
  ): Promise<{ ok: true }> {
    await db
      .insert(schema.searchEngineIndex)
      .values({ name, schema: indexSchema, settings })
      .onConflictDoUpdate({
        target: [schema.searchEngineIndex.environment_id, schema.searchEngineIndex.name],
        set: {
          schema: indexSchema,
          settings,
          version: sql`${schema.searchEngineIndex.version} + 1`,
        },
      });
    return { ok: true };
  }

  async deleteIndex(name: string): Promise<void> {
    await db.execute(sql`delete from search_engine_index where name = ${name}`);
  }

  async swapAlias(alias: string, name: string): Promise<void> {
    await this.index(name);
    await db.execute(sql`
      insert into search_engine_alias (id, alias, index_name) values (${newId()}, ${alias}, ${name})
      on conflict (environment_id, alias) do update
        set index_name = excluded.index_name, version = search_engine_alias.version + 1, updated_at = now()`);
  }

  async resolveAlias(alias: string): Promise<string | null> {
    const found = await db.execute<{ index_name: string }>(
      sql`select index_name from search_engine_alias where alias = ${alias}`,
    );
    return found.rows[0]?.index_name ?? null;
  }

  private async write(target: IndexRow, id: string, doc: Record<string, unknown>) {
    const vectors = vectorsOf(target.schema.fields, doc);
    const config = textSearchConfig(target.settings.analyzer);
    const weighted = (['A', 'B', 'C', 'D'] as const).map(
      (weight) =>
        sql`setweight(to_tsvector(${config}::regconfig, ${vectors.weighted[weight]}), ${weight}::"char")`,
    );
    await db.execute(sql`
      insert into search_engine_document (id, index_name, doc_id, doc, tsv, exact_tsv, autocomplete, identifiers)
      values (${newId()}, ${target.name}, ${id}, ${JSON.stringify(doc)}::jsonb, ${sql.join(weighted, sql` || `)},
        to_tsvector('simple', ${vectors.exact}), ${vectors.autocomplete}, ${sql.param(vectors.identifiers)}::text[])
      on conflict (environment_id, index_name, doc_id) do update set
        doc = excluded.doc, tsv = excluded.tsv, exact_tsv = excluded.exact_tsv,
        autocomplete = excluded.autocomplete, identifiers = excluded.identifiers,
        version = search_engine_document.version + 1, updated_at = now()`);
  }

  async bulk(names: readonly string[], ops: readonly BulkOperation[]): Promise<BulkResult> {
    if (ops.length > MAX_BULK_OPERATIONS) {
      throw new SearchEngineError(
        'BULK_TOO_LARGE',
        `At most ${String(MAX_BULK_OPERATIONS)} operations`,
      );
    }
    const bytes = Buffer.byteLength(JSON.stringify(ops));
    if (bytes > MAX_BULK_BYTES) throw new SearchEngineError('BULK_TOO_LARGE', 'At most 10 MB');
    const targets: IndexRow[] = [];
    for (const name of names) targets.push(await this.index(name));
    let succeeded = 0;
    const failed: { id: string; error: string }[] = [];
    for (const op of ops) {
      try {
        for (const target of targets) {
          if (op.op === 'delete') {
            await db.execute(
              sql`delete from search_engine_document where index_name = ${target.name} and doc_id = ${op.id}`,
            );
            continue;
          }
          let doc = op.op === 'upsert' ? op.doc : undefined;
          if (op.op === 'partial') {
            const found = await db.execute<{ doc: Record<string, unknown> }>(sql`
              select doc from search_engine_document
              where index_name = ${target.name} and doc_id = ${op.id} for update`);
            const current = found.rows[0]?.doc;
            if (!current) throw new Error('not_found');
            doc = { ...current, ...op.fields };
          }
          if (Buffer.byteLength(JSON.stringify(doc)) > MAX_DOC_BYTES)
            throw new Error('document_too_large');
          await db.transaction(() => this.write(target, op.id, doc ?? {}));
        }
        succeeded += 1;
      } catch (error) {
        failed.push({ id: op.id, error: reason(error) });
      }
    }
    return { succeeded, failed };
  }

  async pushSettings(name: string, settings: IndexSettings): Promise<void> {
    const target = await this.index(name);
    const reanalyze = target.settings.analyzer !== settings.analyzer;
    await db.execute(sql`
      update search_engine_index set settings = ${JSON.stringify(settings)}::jsonb,
        version = version + 1, updated_at = now()
      where name = ${target.name}`);
    if (!reanalyze) return;
    // A new analyzer re-tokenizes every document of the index.
    const docs = await db.execute<{ doc_id: string; doc: Record<string, unknown> }>(
      sql`select doc_id, doc from search_engine_document where index_name = ${target.name}`,
    );
    for (const row of docs.rows) await this.write({ ...target, settings }, row.doc_id, row.doc);
  }

  async count(name: string): Promise<number> {
    const target = await this.index(name);
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from search_engine_document where index_name = ${target.name}`,
    );
    return Number(found.rows[0]?.n ?? 0);
  }

  async similarTerms(
    name: string,
    word: string,
    limit: number,
  ): Promise<{ term: string; freq: number }[]> {
    const target = await this.index(name);
    const folded = fold(word).trim();
    if (folded.length < 2) return [];
    const found = await db.execute<{ term: string; freq: string }>(sql`
      select w as term, count(distinct d.doc_id)::text as freq
      from search_engine_document d,
        lateral regexp_split_to_table(d.autocomplete, '[^[:alnum:]]+') w
      where d.index_name = ${target.name}
        and w <> ''
        and left(w, 1) = left(${folded}, 1)
        and length(w) between ${Math.floor(folded.length * 0.7)} and ${Math.ceil(folded.length * 1.4)}
        and similarity(w, ${folded}) >= 0.2
      group by w
      order by count(distinct d.doc_id) desc, w
      limit ${limit}`);
    return found.rows.map((row) => ({ term: row.term, freq: Number(row.freq) }));
  }

  async getDocument(name: string, id: string): Promise<Record<string, unknown> | null> {
    const target = await this.index(name);
    const found = await db.execute<{ doc: Record<string, unknown> }>(
      sql`select doc from search_engine_document where index_name = ${target.name} and doc_id = ${id}`,
    );
    return found.rows[0]?.doc ?? null;
  }

  async lookupIdentifier(
    name: string,
    value: string,
  ): Promise<{ product_id: string; variant_id: string | null }[]> {
    const target = await this.index(name);
    const forms = [...new Set([value.trim().toLowerCase(), identifierForm(value.trim())])];
    const found = await db.execute<{ doc_id: string; doc: Record<string, unknown> }>(sql`
      select doc_id, doc from search_engine_document
      where index_name = ${target.name} and identifiers && ${sql.param(forms)}::text[]
      order by doc_id limit 20`);
    const identifierPaths = target.schema.fields.filter((field) => field.type === 'identifier');
    return found.rows.map((row) => {
      const variants = valuesAt(row.doc, 'variants') as Record<string, unknown>[];
      const variant = variants.find((candidate) =>
        identifierPaths.some((field) => {
          if (!field.path.startsWith('variants.')) return false;
          return valuesAt(candidate, field.path.slice('variants.'.length)).some((raw) => {
            const text = String(raw);
            return forms.includes(text.toLowerCase()) || forms.includes(identifierForm(text));
          });
        }),
      );
      return {
        product_id: row.doc_id,
        variant_id: typeof variant?.['id'] === 'string' ? variant['id'] : null,
      };
    });
  }

  async health(): Promise<EngineHealth> {
    const started = performance.now();
    try {
      await db.execute(sql`select 1`);
      const latency = Math.round(performance.now() - started);
      return { status: latency > 1000 ? 'degraded' : 'ok', latency_ms: latency };
    } catch {
      return { status: 'down', latency_ms: Math.round(performance.now() - started) };
    }
  }

  async query(name: string, request: SearchRequest): Promise<SearchResult> {
    const started = performance.now();
    const target = await this.index(name);
    if (request.offset + request.limit > MAX_RESULT_WINDOW) {
      throw new SearchEngineError('BAD_REQUEST', 'Result window exceeded');
    }
    const config = textSearchConfig(target.settings.analyzer);
    const stop = new Set((target.settings.stop_words ?? []).map(fold));
    let tokens = request.tokens.filter((token) => fold(token.text).trim().length > 0);
    // BR-F22-022: stop words go only if a non-stop word stays.
    if (tokens.some((token) => !stop.has(fold(token.text)))) {
      tokens = tokens.filter((token) => !stop.has(fold(token.text)));
    }
    const typo = request.typo ?? target.settings.typo;
    try {
      const tokenSql = tokens.map((token, index) => {
        const last = index === tokens.length - 1;
        const terms = [token.text, ...(token.expansions ?? expand(token.text, target.settings))];
        const queries = terms.map((term, position) =>
          position > 0 && term.includes(' ')
            ? sql`phraseto_tsquery(${config}::regconfig, ${fold(term)})`
            : sql`plainto_tsquery(${config}::regconfig, ${fold(term)})`,
        );
        const prefix = last ? prefixQuery(token.text) : null;
        if (prefix) queries.push(sql`to_tsquery('simple', ${prefix})`);
        const tsquery = sql`(${sql.join(queries, sql` || `)})`;
        const length = fold(token.text).length;
        const allowed =
          typo?.enabled === true &&
          !/\d/.test(token.text) &&
          length >= typo.min_word_length_one_typo
            ? length >= typo.min_word_length_two_typos
              ? 0.4
              : 0.5
            : null;
        const fuzzy =
          allowed === null
            ? sql`false`
            : sql`word_similarity(${fold(token.text)}, d.autocomplete) >= ${allowed}`;
        return { tsquery, match: sql`(d.tsv @@ ${tsquery} or ${fuzzy})`, folded: fold(token.text) };
      });
      const identifierForms = request.identifier
        ? [
            ...new Set([
              request.identifier.trim().toLowerCase(),
              identifierForm(request.identifier.trim()),
            ]),
          ]
        : [];
      const identifierMatch =
        identifierForms.length > 0
          ? sql`d.identifiers && ${sql.param(identifierForms)}::text[]`
          : sql`false`;
      const textMatch =
        tokenSql.length === 0
          ? sql`true`
          : sql`((${sql.join(
              tokenSql.map((token) => token.match),
              request.operator === 'or' ? sql` or ` : sql` and `,
            )}) or ${identifierMatch})`;
      const anyQuery =
        tokenSql.length === 0
          ? null
          : sql`(${sql.join(
              tokenSql.map((token) => token.tsquery),
              sql` || `,
            )})`;
      const fullText = tokens.map((token) => fold(token.text)).join(' ');
      const score =
        anyQuery === null
          ? sql`1.0`
          : sql`(ts_rank_cd('{0.1, 0.2, 0.4, 1.0}', d.tsv, ${anyQuery})
              * (case when d.exact_tsv @@ plainto_tsquery('simple', ${tokens.map((token) => token.text.toLowerCase()).join(' ')}) then 1.2 else 1.0 end)
              * (case when d.tsv @@ phraseto_tsquery(${config}::regconfig, ${fullText}) then 1.5 else 1.0 end)
              + 0.01 * word_similarity(${fullText}, d.autocomplete)
              + (case when ${identifierMatch} then 100 else 0 end))`;
      // §8.4: merch_mult = Π matching boost and bury factors, clamped to [0.01, 10]; the other
      // multipliers (availability) apply as they are.
      const factorOf = (boost: { filter: FilterNode; factor: number }) =>
        sql`(case when ${jsonPathExists(boost.filter)} then ${boost.factor}::float8 else 1.0 end)`;
      const merch = (request.boosts ?? []).filter((boost) => boost.kind === 'merch');
      const ranking = (request.boosts ?? []).filter((boost) => boost.kind !== 'merch');
      const multipliers = [
        ...(merch.length === 0
          ? []
          : [sql`greatest(0.01, least(10.0, ${sql.join(merch.map(factorOf), sql` * `)}))`]),
        ...ranking.map(factorOf),
      ];
      const exclusions = (request.exclusions ?? []).map(
        (node) => sql` and not ${jsonPathExists(node)}`,
      );
      const facetFilters = Object.entries(request.facet_filters ?? {});
      const facetSql = (except?: string) => {
        const parts = facetFilters
          .filter(([key]) => key !== except)
          .map(([, node]) => jsonPathExists(node));
        return parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);
      };
      const matched = sql`
        select d.doc_id, d.doc, d.text_score,
          d.text_score${sql.join(
            multipliers.map((factor) => sql` * ${factor}`),
            sql``,
          )} as score
        from (
          select d.doc_id, d.doc, (${score})::float8 as text_score
          from search_engine_document d
          where d.index_name = ${target.name}
            and ${textMatch}
            and ${request.filter ? jsonPathExists(request.filter) : sql`true`}
            ${sql.join(exclusions, sql``)}
        ) d`;
      const variants = variantPath(request.filter);
      const variantIds = variants
        ? sql`array(select x #>> '{}' from jsonb_path_query(m.doc, ${variants.path}::jsonpath, ${JSON.stringify(variants.vars)}::jsonb) x)`
        : sql`'{}'::text[]`;
      const highlight =
        anyQuery === null
          ? sql`null`
          : sql`ts_headline('simple', coalesce(m.doc ->> 'name', ''), to_tsquery('simple', ${prefixQuery(fullText) ?? ''}), 'StartSel=<em>, StopSel=</em>, HighlightAll=true')`;
      const orderSql = this.order(request.sort, target.schema);
      const facetWhere = facetSql();
      const page = await db.execute<{
        doc_id: string;
        score: number | string;
        variant_ids: string[];
        highlight: string | null;
        source: Record<string, unknown>;
        total: string;
        text_score: number | string | null;
        text_max: number | string | null;
      }>(sql`
        with matched as (${matched})
        select m.doc_id, m.score, ${variantIds} as variant_ids, ${highlight} as highlight,
          m.doc as source, count(*) over ()::text as total,
          ${request.explain ? sql`m.text_score` : sql`null::float8`} as text_score,
          ${request.explain ? sql`max(m.text_score) over ()` : sql`null::float8`} as text_max
        from matched m, lateral (select m.doc as doc) d
        where ${facetWhere}
        order by ${orderSql}
        offset ${request.offset} limit ${request.limit}`);
      let total = Number(page.rows[0]?.total ?? 0);
      if (page.rows.length === 0 && request.offset > 0) {
        const counted = await db.execute<{ n: string }>(sql`
          with matched as (${matched})
          select count(*)::text as n from matched m, lateral (select m.doc as doc) d where ${facetWhere}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const fieldsMatched = request.explain
        ? await this.matchedFields(page.rows, target, request.weights ?? {}, config, anyQuery)
        : new Map<number, string[]>();
      const hits: SearchHit[] = page.rows.map((row, index) => ({
        id: row.doc_id,
        score: Number(row.score),
        matched_variant_ids: row.variant_ids,
        highlights: row.highlight && row.highlight.includes('<em>') ? { name: row.highlight } : {},
        source: row.source,
        ...(request.explain
          ? {
              explain: {
                text_score: Number(row.text_score ?? 0),
                text_max: Number(row.text_max ?? 0),
                matched_fields: fieldsMatched.get(index) ?? [],
              },
            }
          : {}),
      }));
      const facets = await this.facets(matched, request.facets ?? [], facetSql);
      return {
        total,
        hits,
        facets,
        took_ms: Math.round(performance.now() - started),
        approximate_flags: {},
      };
    } catch (error) {
      if (error instanceof FilterPathError)
        throw new SearchEngineError('BAD_REQUEST', error.message);
      throw error;
    }
  }

  /** F22.7 explain: per hit (by row index), the searchable fields whose text matches the query. */
  private async matchedFields(
    rows: readonly { source: Record<string, unknown> }[],
    target: IndexRow,
    weights: Record<string, number>,
    config: string,
    anyQuery: SQL | null,
  ): Promise<Map<number, string[]>> {
    const out = new Map<number, string[]>();
    if (anyQuery === null || rows.length === 0) return out;
    const indexes: number[] = [];
    const paths: string[] = [];
    const texts: string[] = [];
    rows.forEach((row, index) => {
      for (const field of target.schema.fields) {
        if ((weights[field.path] ?? field.weight) === undefined) continue;
        const text = valuesAt(row.source, field.path)
          .map((value) => fold(String(value)))
          .join(' ');
        if (text.trim().length === 0) continue;
        indexes.push(index);
        paths.push(field.path);
        texts.push(text);
      }
    });
    if (indexes.length === 0) return out;
    const found = await db.execute<{ i: number; path: string }>(sql`
      select t.i, t.path
      from unnest(${sql.param(indexes)}::int[], ${sql.param(paths)}::text[], ${sql.param(texts)}::text[])
        as t(i, path, txt)
      where to_tsvector(${config}::regconfig, t.txt) @@ ${anyQuery}
         or to_tsvector('simple', t.txt) @@ ${anyQuery}`);
    for (const row of found.rows) {
      out.set(row.i, [...(out.get(row.i) ?? []), row.path]);
    }
    return out;
  }

  private order(sort: readonly SortClause[] | undefined, indexSchema: IndexSchema): SQL {
    const clauses = (sort ?? [{ relevance: true }]).map((clause) => {
      if ('relevance' in clause) return sql`m.score desc`;
      const field = indexSchema.fields.find((candidate) => candidate.path === clause.path);
      if (!field?.sort) throw new SearchEngineError('BAD_REQUEST', `Not sortable: ${clause.path}`);
      const value =
        field.type === 'number'
          ? sql`(m.doc #>> ${pathSql(clause.path)})::numeric`
          : sql`lower(m.doc #>> ${pathSql(clause.path)})`;
      return clause.direction === 'asc'
        ? sql`${value} asc nulls last`
        : sql`${value} desc nulls last`;
    });
    return sql.join([...clauses, sql`m.score desc`, sql`m.doc_id asc`], sql`, `);
  }

  /** §8.5 in one statement: each facet over the matches with every facet filter but its own. */
  private async facets(
    matched: SQL,
    requests: readonly FacetRequest[],
    facetSql: (except?: string) => SQL,
  ): Promise<FacetResult[]> {
    if (requests.length === 0) return [];
    const values = (path: string) => {
      const compiled = `$${path
        .split('.')
        .map((part) => `."${part}"`)
        .join('')}[*]`;
      // `[*]`: an array value (path_ids) counts per element; lax mode wraps scalars.
      return sql`jsonb_path_query(m.doc, ${compiled}::jsonpath)`;
    };
    for (const request of requests) pathSql(request.path);
    const parts = requests.map((request) => {
      const where = facetSql(request.key);
      if (request.type === 'terms') {
        return sql`(select ${request.key}::text as key, v #>> '{}' as value, jsonb_typeof(v) as kind,
            count(distinct m.doc_id)::int as n, null::numeric as low, null::numeric as high
          from matched m, lateral (select m.doc as doc) d, ${values(request.path)} v
          where ${where}
          group by v #>> '{}', jsonb_typeof(v)
          order by count(distinct m.doc_id) desc, v #>> '{}' asc
          limit ${TERM_SIZE_CAP})`;
      }
      if (request.type === 'boolean') {
        // Named columns: the first part of the union names them for every row.
        return sql`(select ${request.key}::text as key, 'true' as value, 'boolean' as kind,
            count(distinct m.doc_id) filter (where exists (
              select 1 from ${values(request.path)} v where v = 'true'::jsonb))::int as n,
            null::numeric as low, null::numeric as high
          from matched m, lateral (select m.doc as doc) d where ${where})`;
      }
      return sql`(select ${request.key}::text as key, null as value, 'stats' as kind,
          count(distinct m.doc_id)::int as n,
          min((v #>> '{}')::numeric) as low, max((v #>> '{}')::numeric) as high
        from matched m, lateral (select m.doc as doc) d, ${values(request.path)} v
        where ${where} and jsonb_typeof(v) = 'number')`;
    });
    const rows = (
      await db.execute<{
        key: string;
        value: string | null;
        kind: string;
        n: number;
        low: string | null;
        high: string | null;
      }>(sql`with matched as (${matched}) ${sql.join(parts, sql` union all `)}`)
    ).rows;
    const out: FacetResult[] = [];
    for (const request of requests) {
      const mine = rows.filter((row) => row.key === request.key);
      if (request.type === 'terms') {
        const typed = mine.map((row) => ({
          value:
            row.kind === 'number'
              ? Number(row.value)
              : row.kind === 'boolean'
                ? row.value === 'true'
                : (row.value ?? ''),
          count: row.n,
        }));
        if (request.order === 'alpha')
          typed.sort((a, b) => String(a.value).localeCompare(String(b.value)));
        const top = typed.slice(0, request.size ?? 20);
        // Selected values stay listed even outside the top N (count may be 0).
        for (const selected of request.selected ?? []) {
          if (top.some((entry) => entry.value === selected)) continue;
          top.push({
            value: selected,
            count: typed.find((entry) => entry.value === selected)?.count ?? 0,
          });
        }
        out.push({ key: request.key, type: 'terms', values: top });
      } else if (request.type === 'boolean') {
        out.push({ key: request.key, type: 'boolean', count: mine[0]?.n ?? 0 });
      } else {
        const stats = mine[0];
        const min = stats?.low === null || stats?.low === undefined ? null : Number(stats.low);
        const max = stats?.high === null || stats?.high === undefined ? null : Number(stats.high);
        out.push({ key: request.key, type: 'range', min, max, buckets: [] });
      }
    }
    // Range buckets need the bounds first (`auto`); one more statement counts them all.
    const ranges = requests.filter(
      (request): request is Extract<FacetRequest, { type: 'range' }> => request.type === 'range',
    );
    if (ranges.length > 0) {
      const plans = ranges.map((request) => {
        const result = out.find((facet) => facet.key === request.key) as Extract<
          FacetResult,
          { type: 'range' }
        >;
        const bounds =
          request.buckets === undefined || request.buckets === 'auto'
            ? result.min === null || result.max === null
              ? []
              : niceBuckets(result.min, result.max)
            : [...request.buckets].sort((a, b) => a - b);
        const buckets =
          request.mode === 'at_least'
            ? bounds.map((from) => ({ from, to: null as number | null }))
            : bounds.slice(0, -1).map((from, index) => ({ from, to: bounds[index + 1] ?? null }));
        return { request, result, buckets };
      });
      const counts = plans.flatMap(({ request, buckets }) =>
        buckets.map(
          (bucket, index) => sql`(select ${request.key}::text as key, ${index}::int as i,
            count(distinct m.doc_id) filter (where (v #>> '{}')::numeric >= ${bucket.from}
              ${bucket.to === null ? sql`` : sql`and (v #>> '{}')::numeric < ${bucket.to}`})::int as n
            from matched m, lateral (select m.doc as doc) d, ${values(request.path)} v
            where ${facetSql(request.key)} and jsonb_typeof(v) = 'number')`,
        ),
      );
      const found =
        counts.length === 0
          ? []
          : (
              await db.execute<{ key: string; i: number; n: number }>(
                sql`with matched as (${matched}) ${sql.join(counts, sql` union all `)}`,
              )
            ).rows;
      for (const plan of plans) {
        plan.result.buckets = plan.buckets
          .map((bucket, index) => ({
            ...bucket,
            count: found.find((row) => row.key === plan.request.key && row.i === index)?.n ?? 0,
          }))
          // Empty edge buckets of `auto` are dropped (§8.5).
          .filter((bucket, index, all) =>
            plan.request.buckets === 'auto' || plan.request.buckets === undefined
              ? bucket.count > 0 || (index > 0 && index < all.length - 1)
              : true,
          );
      }
    }
    return out;
  }
}

/** The engine an environment's settings choose; only the built-in one until F22.12. */
export function engineFor(): SearchEngine {
  return new PostgresSearchEngine();
}

export { analyzerFor };
