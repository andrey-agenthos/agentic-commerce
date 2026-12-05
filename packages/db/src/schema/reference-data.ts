// F05 §5.10–5.12 global reference data (class G, 06 §2.2): no tenant column and no RLS policy.
// One writer: the T0-D track. Rows come from the generated seed migrations (`pnpm --filter
// @commerce/db run reference-data`); nothing writes them at runtime.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { timestamptz } from '../columns.js';

export const CONTINENTS = ['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const;
export const POSTAL_CODE_LABELS = ['postal', 'zip', 'pin', 'eircode', 'postcode'] as const;
export const SUBDIVISION_LABELS = [
  'state',
  'province',
  'county',
  'region',
  'prefecture',
  'area',
  'district',
  'department',
  'emirate',
  'island',
  'oblast',
  'parish',
  'do_si',
  'voivodeship',
] as const;
export const CITY_LABELS = ['city', 'town', 'suburb', 'district', 'post_town'] as const;

/** The Address value-object fields a country rule may name (01 §5.1). */
export const ADDRESS_RULE_FIELDS = [
  'first_name',
  'last_name',
  'company_name',
  'street_address_1',
  'street_address_2',
  'city',
  'city_area',
  'postal_code',
  'country_area',
  'phone',
  'vat_id',
] as const;
export type AddressRuleField = (typeof ADDRESS_RULE_FIELDS)[number];

/** `{ "uppercase": true, "insert_space_at": 3, "strip": "[\\s-]" }` (F05 §5.10, 01 §5.1). */
export type PostalCodeNormalization = {
  uppercase?: boolean;
  /** Characters to remove before the space is inserted, a regular expression character class. */
  strip?: string;
  /** Positive: after that many characters. Negative: before the last that many (GB "SW1A 1AA"). */
  insert_space_at?: number;
};

/** F05 §5.12. ISO 4217 codes; only `is_active` ones are selectable for channels. */
export const currency = pgTable(
  'currency',
  {
    code: char('code', { length: 3 }).primaryKey(),
    numeric_code: char('numeric_code', { length: 3 }).notNull(),
    name: text('name').notNull(),
    localized_names: jsonb('localized_names').$type<Record<string, string>>().notNull().default({}),
    symbol: text('symbol').notNull(),
    narrow_symbol: text('narrow_symbol').notNull(),
    decimals: smallint('decimals').notNull().default(2),
    cash_rounding_increment: numeric('cash_rounding_increment', { precision: 10, scale: 4 }),
    format_pattern: text('format_pattern').notNull().default('¤#,##0.00'),
    is_active: boolean('is_active').notNull().default(true),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('currency_code_format', sql`${t.code} ~ '^[A-Z]{3}$'`),
    check('currency_decimals_range', sql`${t.decimals} between 0 and 4`),
  ],
);

/** F05 §5.10. ISO 3166-1 plus Google i18n address rules and CLDR names. */
export const country = pgTable(
  'country',
  {
    code: char('code', { length: 2 }).primaryKey(),
    alpha3: char('alpha3', { length: 3 }).notNull().unique(),
    numeric_code: char('numeric_code', { length: 3 }).notNull(),
    name: text('name').notNull(),
    localized_names: jsonb('localized_names').$type<Record<string, string>>().notNull().default({}),
    continent: text('continent', { enum: CONTINENTS }).notNull(),
    is_eu_member: boolean('is_eu_member').notNull().default(false),
    is_eu_vat_territory: boolean('is_eu_vat_territory').notNull().default(false),
    vat_excluded_subdivisions: text('vat_excluded_subdivisions')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    vat_prefix: text('vat_prefix'),
    default_currency: char('default_currency', { length: 3 }).references(
      (): AnyPgColumn => currency.code,
    ),
    phone_prefix: text('phone_prefix'),
    address_format: text('address_format').notNull().default('%N%n%O%n%A%n%C %Z'),
    address_latin_format: text('address_latin_format'),
    required_fields: text('required_fields')
      .array()
      .$type<AddressRuleField[]>()
      .notNull()
      .default(sql`'{street_address_1,city}'::text[]`),
    uppercase_fields: text('uppercase_fields')
      .array()
      .$type<AddressRuleField[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    postal_code_regex: text('postal_code_regex'),
    postal_code_examples: text('postal_code_examples')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    postal_code_normalization: jsonb('postal_code_normalization')
      .$type<PostalCodeNormalization>()
      .notNull()
      .default({}),
    postal_code_label: text('postal_code_label', { enum: POSTAL_CODE_LABELS })
      .notNull()
      .default('postal'),
    subdivision_label: text('subdivision_label', { enum: SUBDIVISION_LABELS })
      .notNull()
      .default('region'),
    city_label: text('city_label', { enum: CITY_LABELS }).notNull().default('city'),
    requires_postal_code: boolean('requires_postal_code').notNull().default(false),
    requires_subdivision: boolean('requires_subdivision').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    data_version: text('data_version').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('country_code_format', sql`${t.code} ~ '^[A-Z]{2}$'`),
    check('country_phone_prefix_format', sql`${t.phone_prefix} ~ '^\\+\\d{1,4}$'`),
  ],
);

/** F05 §5.11. ISO 3166-2 codes (`PL-14`, `US-CA`). */
export const countrySubdivision = pgTable(
  'country_subdivision',
  {
    code: text('code').primaryKey(),
    country_code: char('country_code', { length: 2 })
      .notNull()
      .references(() => country.code),
    name: text('name').notNull(),
    local_name: text('local_name'),
    localized_names: jsonb('localized_names').$type<Record<string, string>>().notNull().default({}),
    short_code: text('short_code'),
    type: text('type').notNull(),
    parent_code: text('parent_code').references((): AnyPgColumn => countrySubdivision.code),
    postal_code_regex: text('postal_code_regex'),
    is_selectable: boolean('is_selectable').notNull().default(true),
    is_active: boolean('is_active').notNull().default(true),
    sort_order: integer('sort_order').notNull().default(0),
  },
  (t) => [index('ix_subdivision_country').on(t.country_code, t.sort_order)],
);
