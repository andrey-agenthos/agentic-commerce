import { sql } from 'drizzle-orm';
import {
  customType,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation } from '../columns.js';
import { environment } from './tenancy.js';

// F22 §8.12 built-in search engine storage (slice F22.2): Postgres full text (04 §9). Engine
// internals, not the §5.2 `search_index` versions (F22.3): an index is a named document set with
// its field schema and analyzer settings, an alias points at one index, documents carry their
// weighted `tsvector`s, a trigram text for typo-tolerant prefix matching and their identifiers.

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const searchEngineIndex = pgTable(
  'search_engine_index',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    schema: jsonb('schema').$type<Record<string, unknown>>().notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    // A constraint, not only an index: the alias and document foreign keys reference it.
    unique('search_engine_index_name_unique').on(t.environment_id, t.name),
  ],
);

export const searchEngineAlias = pgTable(
  'search_engine_alias',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    alias: text('alias').notNull(),
    index_name: text('index_name').notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('search_engine_alias_unique').on(t.environment_id, t.alias),
    foreignKey({
      name: 'search_engine_alias_index_fk',
      columns: [t.environment_id, t.index_name],
      foreignColumns: [searchEngineIndex.environment_id, searchEngineIndex.name],
    }).onDelete('cascade'),
  ],
);

export const searchEngineDocument = pgTable(
  'search_engine_document',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    index_name: text('index_name').notNull(),
    doc_id: text('doc_id').notNull(),
    doc: jsonb('doc').$type<Record<string, unknown>>().notNull(),
    /** Folded (accents off), weighted A–D by field weight. */
    tsv: tsvector('tsv').notNull(),
    /** Unfolded, for the 1.2× exact-match factor (§8.4). */
    exact_tsv: tsvector('exact_tsv').notNull(),
    /** Folded autocomplete fields for trigram typo tolerance and prefixes. */
    autocomplete: text('autocomplete').notNull().default(''),
    /** §8.2 `identifier` forms (raw lower case and stripped) of SKUs, GTINs, MPNs. */
    identifiers: text('identifiers')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('search_engine_document_unique').on(t.environment_id, t.index_name, t.doc_id),
    foreignKey({
      name: 'search_engine_document_index_fk',
      columns: [t.environment_id, t.index_name],
      foreignColumns: [searchEngineIndex.environment_id, searchEngineIndex.name],
    }).onDelete('cascade'),
    index('search_engine_document_tsv_idx').using('gin', t.tsv),
    index('search_engine_document_trgm_idx').using('gin', sql`${t.autocomplete} gin_trgm_ops`),
    index('search_engine_document_identifiers_idx').using('gin', t.identifiers),
  ],
);

export type SearchEngineIndexRow = typeof searchEngineIndex.$inferSelect;
export type SearchEngineDocumentRow = typeof searchEngineDocument.$inferSelect;
