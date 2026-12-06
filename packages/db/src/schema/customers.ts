import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { citext } from './identity.js';
import { country, currency } from './reference-data.js';
import { environment } from './tenancy.js';

// F14 customers (slice F14.1): `customer` (cus), `customer_address` (adr), `customer_note` (cnt),
// `customer_event` (cev). Spec: F14 §5.1, §5.2, §5.9, §5.10. Later slices add the login, session
// and group tables (F14.3, F14.7) and the customer type table (F14.16, which also puts the foreign
// key on `customer.customer_type_id`).
//
// Not built yet, so the column is a plain uuid until the owning module arrives: `last_order_id`
// and the order columns of `customer_event` and `customer_note` (F18 `sales_order`).
// `customer_event` is an ordinary table for now; the monthly partitioning of F14 §5.9 is a pure
// migration for a later slice (the primary key would have to contain `occurred_at`).

export const CUSTOMER_STATUSES = ['active', 'disabled', 'deleted', 'merged', 'erased'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];
export const CUSTOMER_SOURCES = [
  'storefront_signup',
  'checkout_guest',
  'admin',
  'import',
  'api',
  'social',
  'app',
  'merge',
] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];
export const CUSTOMER_GENDERS = [
  'female',
  'male',
  'non_binary',
  'other',
  'prefer_not_to_say',
] as const;
export const VAT_ID_STATUSES = ['unvalidated', 'valid', 'invalid', 'unavailable'] as const;
export const RFM_SEGMENTS = [
  'champions',
  'loyal',
  'potential_loyalist',
  'new',
  'promising',
  'need_attention',
  'about_to_sleep',
  'at_risk',
  'cannot_lose',
  'hibernating',
  'lost',
] as const;
export const ADDRESS_VALIDATION_STATUSES = [
  'unvalidated',
  'valid',
  'invalid',
  'overridden',
] as const;

/** F14 §5.9.1. */
export const CUSTOMER_EVENT_TYPES = [
  'account_created',
  'guest_profile_created',
  'account_claimed',
  'account_confirmed',
  'account_disabled',
  'account_enabled',
  'account_deletion_requested',
  'account_deletion_cancelled',
  'account_deleted',
  'password_set',
  'password_changed',
  'password_reset_requested',
  'password_reset',
  'password_reset_sent_by_staff',
  'email_change_requested',
  'email_changed',
  'email_assigned',
  'name_assigned',
  'phone_changed',
  'phone_confirmed',
  'signed_in_new_device',
  'login_locked',
  'sessions_revoked',
  'social_linked',
  'social_unlinked',
  'passkey_added',
  'passkey_removed',
  'address_added',
  'address_updated',
  'address_removed',
  'default_address_changed',
  'note_added',
  'note_updated',
  'note_deleted',
  'tag_added',
  'tag_removed',
  'group_joined',
  'group_left',
  'order_placed',
  'order_linked',
  'review_submitted',
  'merged_from',
  'merged_into',
  'impersonation_started',
  'impersonation_ended',
  'gdpr_export_requested',
  'gdpr_export_completed',
  'gdpr_erasure_requested',
  'gdpr_erasure_completed',
  'vat_id_validated',
  'imported',
  'account_restored',
] as const;
export type CustomerEventType = (typeof CUSTOMER_EVENT_TYPES)[number];

/** F14 §5.1 `customer`. Soft-deleted (`deleted_at`) and later anonymized (`erased_at`). */
export const customer = pgTable(
  'customer',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    email: citext('email').notNull(),
    is_email_confirmed: boolean('is_email_confirmed').notNull().default(false),
    email_confirmed_at: timestamptz('email_confirmed_at'),
    first_name: text('first_name'),
    last_name: text('last_name'),
    phone: text('phone'),
    is_phone_confirmed: boolean('is_phone_confirmed').notNull().default(false),
    locale: text('locale'),
    birth_date: date('birth_date', { mode: 'string' }),
    gender: text('gender'),
    status: text('status').$type<CustomerStatus>().notNull().default('active'),
    disabled_reason: text('disabled_reason'),
    is_guest_profile: boolean('is_guest_profile').notNull().default(false),
    source: text('source').$type<CustomerSource>().notNull().default('storefront_signup'),
    signup_channel_id: uuid('signup_channel_id').references(() => channel.id, {
      onDelete: 'set null',
    }),
    /** F14.16 adds the foreign key to `customer_type`. */
    customer_type_id: uuid('customer_type_id'),
    default_billing_address_id: uuid('default_billing_address_id'),
    default_shipping_address_id: uuid('default_shipping_address_id'),
    company_name: text('company_name'),
    vat_id: text('vat_id'),
    vat_id_status: text('vat_id_status').notNull().default('unvalidated'),
    vat_id_validated_at: timestamptz('vat_id_validated_at'),
    note: text('note'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    external_reference: text('external_reference'),
    last_login_at: timestamptz('last_login_at'),
    login_locked_until: timestamptz('login_locked_until'),
    failed_login_count: integer('failed_login_count').notNull().default(0),
    // Stats cache (F14.6 recompute job writes it; never API input, BR-F14-10).
    orders_count: integer('orders_count').notNull().default(0),
    spend_stats: jsonb('spend_stats').$type<Record<string, unknown>>().notNull().default({}),
    ltv_amount: numeric('ltv_amount', { precision: 19, scale: 4 }).notNull().default('0'),
    ltv_currency: char('ltv_currency', { length: 3 }).references(() => currency.code),
    aov_amount: numeric('aov_amount', { precision: 19, scale: 4 }).notNull().default('0'),
    first_order_at: timestamptz('first_order_at'),
    last_order_at: timestamptz('last_order_at'),
    /** F18 `sales_order.id`; the foreign key arrives with F18. */
    last_order_id: uuid('last_order_id'),
    returns_count: integer('returns_count').notNull().default(0),
    refunded_amount: numeric('refunded_amount', { precision: 19, scale: 4 }).notNull().default('0'),
    rfm_recency: smallint('rfm_recency'),
    rfm_frequency: smallint('rfm_frequency'),
    rfm_monetary: smallint('rfm_monetary'),
    rfm_segment: text('rfm_segment'),
    stats_refreshed_at: timestamptz('stats_refreshed_at'),
    merged_into_customer_id: uuid('merged_into_customer_id'),
    deleted_at: timestamptz('deleted_at'),
    erased_at: timestamptz('erased_at'),
    /** When the erasure of a soft-deleted customer is due (`customer.delete` `erase_after_days`). */
    erasure_scheduled_for: timestamptz('erasure_scheduled_for'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('customer_email_length', sql`char_length(${t.email}::text) BETWEEN 3 AND 254`),
    check(
      'customer_status_valid',
      sql`${t.status} IN ('active','disabled','deleted','merged','erased')`,
    ),
    check(
      'customer_gender_valid',
      sql`${t.gender} IS NULL OR ${t.gender} IN ('female','male','non_binary','other','prefer_not_to_say')`,
    ),
    check(
      'customer_vat_id_status_valid',
      sql`${t.vat_id_status} IN ('unvalidated','valid','invalid','unavailable')`,
    ),
    check('customer_tags_limit', sql`cardinality(${t.tags}) <= 50`),
    check('customer_note_length', sql`char_length(${t.note}) <= 2000`),
    check('customer_orders_count_non_negative', sql`${t.orders_count} >= 0`),
    check(
      'customer_merged_into_iff_merged',
      sql`(${t.status} = 'merged') = (${t.merged_into_customer_id} IS NOT NULL)`,
    ),
    uniqueIndex('ux_customer_email')
      .on(t.environment_id, t.email)
      .where(sql`${t.status} IN ('active','disabled')`),
    uniqueIndex('ux_customer_external_ref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_customer_phone')
      .on(t.environment_id, t.phone)
      .where(sql`${t.phone} IS NOT NULL`),
    index('ix_customer_name_trgm').using(
      'gin',
      sql`(coalesce(${t.first_name}, '') || ' ' || coalesce(${t.last_name}, '') || ' ' || coalesce(${t.company_name}, '')) gin_trgm_ops`,
    ),
    index('ix_customer_email_trgm').using('gin', sql`(${t.email}::text) gin_trgm_ops`),
    index('ix_customer_tags').using('gin', t.tags),
    index('ix_customer_ltv').on(t.environment_id, sql`${t.ltv_amount} DESC`),
    index('ix_customer_orders_count').on(t.environment_id, t.orders_count),
    index('ix_customer_last_order').on(t.environment_id, t.last_order_at),
    index('ix_customer_created').on(t.environment_id, t.created_at),
    index('ix_customer_rfm').on(t.environment_id, t.rfm_segment),
    index('ix_customer_status').on(t.environment_id, t.status, t.is_guest_profile),
  ],
);
export type CustomerRow = typeof customer.$inferSelect;

/** F14 §5.2 `customer_address` (prefix `adr`). Hard-deleted: orders hold snapshots. */
export const customerAddress = pgTable(
  'customer_address',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    label: text('label'),
    first_name: text('first_name'),
    last_name: text('last_name'),
    company_name: text('company_name'),
    street_address_1: text('street_address_1').notNull(),
    street_address_2: text('street_address_2'),
    city: text('city').notNull(),
    city_area: text('city_area'),
    postal_code: text('postal_code'),
    country: char('country', { length: 2 })
      .notNull()
      .references(() => country.code),
    country_area: text('country_area'),
    phone: text('phone'),
    vat_id: text('vat_id'),
    validation_status: text('validation_status').notNull().default('unvalidated'),
    address_hash: text('address_hash').notNull(),
    last_used_at: timestamptz('last_used_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'customer_address_validation_status_valid',
      sql`${t.validation_status} IN ('unvalidated','valid','invalid','overridden')`,
    ),
    index('ix_customer_address_customer').on(t.environment_id, t.customer_id),
    uniqueIndex('ux_customer_address_hash').on(t.environment_id, t.customer_id, t.address_hash),
  ],
);
export type CustomerAddressRow = typeof customerAddress.$inferSelect;

/** F14 §5.10 `customer_note` (prefix `cnt`). Soft-deleted for the audit trail. */
export const customerNote = pgTable(
  'customer_note',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    is_pinned: boolean('is_pinned').notNull().default(false),
    /** F18 `sales_order.id`; the foreign key arrives with F18. */
    order_id: uuid('order_id'),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('customer_note_body_length', sql`char_length(${t.body}) BETWEEN 1 AND 5000`),
    index('ix_customer_note').on(t.environment_id, t.customer_id, sql`${t.created_at} DESC`),
  ],
);
export type CustomerNoteRow = typeof customerNote.$inferSelect;

/** F14 §5.9 `customer_event` (prefix `cev`): the append-only business timeline of a customer. */
export const customerEvent = pgTable(
  'customer_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    type: text('type').$type<CustomerEventType>().notNull(),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
    /** F18 `sales_order.id`; the foreign key arrives with F18. */
    order_id: uuid('order_id'),
    related_customer_id: uuid('related_customer_id'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    ip_address: text('ip_address'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_customer_event').on(
      t.environment_id,
      t.customer_id,
      sql`${t.occurred_at} DESC`,
      sql`${t.id} DESC`,
    ),
  ],
);
export type CustomerEventRow = typeof customerEvent.$inferSelect;
