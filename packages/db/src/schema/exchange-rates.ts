import { sql } from 'drizzle-orm';
import {
  char,
  check,
  date,
  index,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz, type ActorType } from '../columns.js';
import { newId } from '../id.js';
import { currency } from './reference-data.js';
import { environment } from './tenancy.js';

// F05 §5.13, slice F05.8. Immutable rows: a correction is a new row with a later `effective_from`.

export const EXCHANGE_RATE_SOURCES = ['manual', 'provider', 'derived'] as const;

export const exchangeRate = pgTable(
  'exchange_rate',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    base_currency: char('base_currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    quote_currency: char('quote_currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    /** 1 base = `rate` quote. */
    rate: numeric('rate', { precision: 20, scale: 10 }).notNull(),
    source: text('source', { enum: EXCHANGE_RATE_SOURCES }).notNull(),
    provider: text('provider'),
    effective_from: timestamptz('effective_from').notNull().defaultNow(),
    /** Store-local date of the rate, set at insert (F22 daily lookups). */
    effective_on: date('effective_on', { mode: 'string' }).notNull(),
    fetched_at: timestamptz('fetched_at'),
    note: text('note'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_xr').on(t.environment_id, t.base_currency, t.quote_currency, t.effective_from),
    index('ix_xr_lookup').on(
      t.environment_id,
      t.base_currency,
      t.quote_currency,
      sql`${t.effective_from} desc`,
    ),
    check('exchange_rate_currencies_differ', sql`${t.base_currency} <> ${t.quote_currency}`),
    check('exchange_rate_positive', sql`${t.rate} > 0 and ${t.rate} <= 1000000000`),
    check('exchange_rate_source_enum', sql`${t.source} in ('manual', 'provider', 'derived')`),
    check('exchange_rate_note_length', sql`char_length(${t.note}) <= 500`),
  ],
);
