// F19 customer data foundations (slice F19.1). Spec: F19 §5.1, §5.3, §5.5, §5.6.
// Differences from the spec tables, recorded in F19 §16.1:
// - `automation_settings` has one row per environment, created on first read with the defaults
//   below (the spec creates it with the environment; F02 provisioning has no module hook yet).
//   `default_timezone_fallback` is nullable: NULL means the store timezone (F05).
// - `customer_profile` keeps only the columns of §5.3 (no `id`, no metadata): `customer_id` is the
//   primary key, and `created_at` is added for the backfill's bookkeeping.
import { sql } from 'drizzle-orm';
import {
  bigint,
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { category } from './categories.js';
import { brand } from './collections.js';
import { customer, RFM_SEGMENTS } from './customers.js';
import { environment } from './tenancy.js';

// ---------------------------------------------------------------------------------------------
// §5.1 automation_settings

export const TRACKING_CONSENT_MODES = ['required', 'implied', 'disabled'] as const;
export type TrackingConsentMode = (typeof TRACKING_CONSENT_MODES)[number];
export const ATTRIBUTION_EVENTS = ['order_created', 'order_paid'] as const;
export const ONE_CLICK_UNSUBSCRIBE_SCOPES = ['topic', 'all_marketing'] as const;

export const DEFAULT_AUTO_CAPTURE = {
  enabled: true,
  events: {
    search_performed: 'server',
    added_to_cart: 'server',
    removed_from_cart: 'server',
    checkout_started: 'server',
    checkout_step_completed: 'server',
    product_list_viewed: 'client',
    product_viewed: 'client',
    page_viewed: 'client',
  },
} as const;
export const DEFAULT_TRACKING_HEALTH_THRESHOLDS = {
  order_session_link_pct: 70,
  min_daily_sessions: 20,
  schema_mismatch_pct: 5,
} as const;
const QUIET = { enabled: true, start: '21:00', end: '08:00', days: [1, 2, 3, 4, 5, 6, 7] };
export const DEFAULT_QUIET_HOURS = {
  sms: QUIET,
  push: QUIET,
  whatsapp: QUIET,
  viber: QUIET,
  // BR-F19-164: marketing email waits until the morning too.
  email: QUIET,
} as const;
export const DEFAULT_SANDBOX_ALLOWLIST = { emails: [], domains: [], phones: [] } as const;
export const DEFAULT_UTM = {
  utm_source: '{{store.slug}}',
  utm_medium: '{{message.channel}}',
  utm_campaign: '{{campaign.utm_campaign | default: source.slug}}',
  utm_content: '{{source.node_key}}',
} as const;
export const DEFAULT_PREFERENCE_CENTER = {
  mode: 'hosted',
  headless_url: null,
  show_global_unsubscribe: true,
  logo_asset_id: null,
  accent_color: '#111111',
} as const;
export const DEFAULT_DOUBLE_OPT_IN = {
  email: { mode: 'countries', countries: ['DE', 'AT', 'CH'] },
  sms: { mode: 'always' },
  whatsapp: { mode: 'always' },
  viber: { mode: 'always' },
} as const;
export const DEFAULT_SUNSET_POLICY = { enabled: false, action: 'exclude_marketing' } as const;
export const DEFAULT_PROFILE_TRAIT_SETTINGS = {
  rfm_window_days: 365,
  favorite_window_days: 365,
  engaged_days: 90,
} as const;

type Json = Record<string, unknown>;
const json = (name: string, value: object) =>
  jsonb(name)
    .$type<Json>()
    .notNull()
    .default(value as Json);

/** F19 §5.1: one row per environment (UNIQUE environment_id). */
export const automationSettings = pgTable(
  'automation_settings',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    tracking_consent_mode: text('tracking_consent_mode')
      .$type<TrackingConsentMode>()
      .notNull()
      .default('required'),
    event_retention_days: integer('event_retention_days').notNull().default(395),
    message_body_retention_days: integer('message_body_retention_days').notNull().default(30),
    auto_register_events: boolean('auto_register_events').notNull().default(true),
    auto_register_attributes: boolean('auto_register_attributes').notNull().default(false),
    bot_filtering_enabled: boolean('bot_filtering_enabled').notNull().default(true),
    auto_capture: json('auto_capture', DEFAULT_AUTO_CAPTURE),
    tracking_health_thresholds: json(
      'tracking_health_thresholds',
      DEFAULT_TRACKING_HEALTH_THRESHOLDS,
    ),
    attribution_click_window_hours: integer('attribution_click_window_hours')
      .notNull()
      .default(120),
    attribution_open_window_hours: integer('attribution_open_window_hours').notNull().default(24),
    attribution_event: text('attribution_event', { enum: ATTRIBUTION_EVENTS })
      .notNull()
      .default('order_created'),
    attribution_include_transactional: boolean('attribution_include_transactional')
      .notNull()
      .default(false),
    /** IANA timezone; NULL = the store timezone (F05). */
    default_timezone_fallback: text('default_timezone_fallback'),
    quiet_hours: json('quiet_hours', DEFAULT_QUIET_HOURS),
    send_time_default_hour: smallint('send_time_default_hour').notNull().default(10),
    sandbox_allowlist: json('sandbox_allowlist', DEFAULT_SANDBOX_ALLOWLIST),
    is_marketing_paused: boolean('is_marketing_paused').notNull().default(false),
    link_tracking_default: boolean('link_tracking_default').notNull().default(true),
    open_tracking_default: boolean('open_tracking_default').notNull().default(true),
    utm_defaults: json('utm_defaults', DEFAULT_UTM),
    preference_center: json('preference_center', DEFAULT_PREFERENCE_CENTER),
    one_click_unsubscribe_scope: text('one_click_unsubscribe_scope', {
      enum: ONE_CLICK_UNSUBSCRIBE_SCOPES,
    })
      .notNull()
      .default('topic'),
    double_opt_in: json('double_opt_in', DEFAULT_DOUBLE_OPT_IN),
    sunset_policy: json('sunset_policy', DEFAULT_SUNSET_POLICY),
    profile_trait_settings: json('profile_trait_settings', DEFAULT_PROFILE_TRAIT_SETTINGS),
    reporting_currency: char('reporting_currency', { length: 3 }),
    channel_locale_policy: json('channel_locale_policy', {}),
    template_variables: json('template_variables', {}),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_automation_settings_environment').on(t.environment_id),
    check('automation_settings_event_retention', sql`${t.event_retention_days} BETWEEN 90 AND 760`),
    check(
      'automation_settings_body_retention',
      sql`${t.message_body_retention_days} BETWEEN 7 AND 90`,
    ),
    check(
      'automation_settings_click_window',
      sql`${t.attribution_click_window_hours} BETWEEN 1 AND 720`,
    ),
    check(
      'automation_settings_open_window',
      sql`${t.attribution_open_window_hours} BETWEEN 0 AND 168`,
    ),
    check('automation_settings_send_hour', sql`${t.send_time_default_hour} BETWEEN 0 AND 23`),
    check(
      'automation_settings_tracking_consent_mode',
      sql`${t.tracking_consent_mode} IN ('required','implied','disabled')`,
    ),
  ],
);
export type AutomationSettingsRow = typeof automationSettings.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.3 customer_profile

export const ENGAGEMENT_STATUSES = ['new', 'engaged', 'at_risk', 'unengaged', 'sunset'] as const;
export type EngagementStatus = (typeof ENGAGEMENT_STATUSES)[number];
export const TIMEZONE_SOURCES = ['explicit', 'device', 'address', 'ip', 'fallback'] as const;

/** F19 §5.3: the F19-owned 1:1 extension of F14 `customer`; F19 never writes `customer`. */
export const customerProfile = pgTable(
  'customer_profile',
  {
    customer_id: uuid('customer_id')
      .primaryKey()
      .references(() => customer.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    attributes: jsonb('attributes').$type<Json>().notNull().default({}),
    traits: jsonb('traits').$type<Json>().notNull().default({}),
    timezone: text('timezone'),
    timezone_source: text('timezone_source', { enum: TIMEZONE_SOURCES }),
    locale: text('locale'),
    first_seen_at: timestamptz('first_seen_at'),
    last_seen_at: timestamptz('last_seen_at'),
    last_order_at: timestamptz('last_order_at'),
    orders_count: integer('orders_count').notNull().default(0),
    ltv_reporting_amount: numeric('ltv_reporting_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    aov_reporting_amount: numeric('aov_reporting_amount', { precision: 19, scale: 4 }),
    rfm_segment: text('rfm_segment', { enum: RFM_SEGMENTS }),
    rfm_score: char('rfm_score', { length: 3 }),
    predicted_next_order_at: timestamptz('predicted_next_order_at'),
    favorite_category_id: uuid('favorite_category_id').references(() => category.id, {
      onDelete: 'set null',
    }),
    favorite_brand_id: uuid('favorite_brand_id').references(() => brand.id, {
      onDelete: 'set null',
    }),
    engagement_status: text('engagement_status', { enum: ENGAGEMENT_STATUSES })
      .notNull()
      .default('new'),
    last_email_open_at: timestamptz('last_email_open_at'),
    last_email_click_at: timestamptz('last_email_click_at'),
    best_send_hour: smallint('best_send_hour'),
    is_test_profile: boolean('is_test_profile').notNull().default(false),
    traits_computed_at: timestamptz('traits_computed_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_customer_profile_rfm').on(t.environment_id, t.rfm_segment),
    index('ix_customer_profile_last_order').on(t.environment_id, t.last_order_at),
    index('ix_customer_profile_next_order').on(t.environment_id, t.predicted_next_order_at),
    index('ix_customer_profile_engagement').on(t.environment_id, t.engagement_status),
    index('ix_customer_profile_attributes').using('gin', sql`${t.attributes} jsonb_path_ops`),
    check('customer_profile_rfm_score', sql`${t.rfm_score} ~ '^[1-5]{3}$'`),
    check('customer_profile_best_send_hour', sql`${t.best_send_hour} BETWEEN 0 AND 23`),
    check('customer_profile_attributes_size', sql`pg_column_size(${t.attributes}) <= 65536`),
  ],
);
export type CustomerProfileRow = typeof customerProfile.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.5 customer_attribute_definition

export const ATTRIBUTE_DATA_TYPES = [
  'string',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'string_list',
  'json',
] as const;
export type AttributeDataType = (typeof ATTRIBUTE_DATA_TYPES)[number];
export const ATTRIBUTE_DEFINITION_STATUSES = ['active', 'inferred', 'archived'] as const;
export type AttributeDefinitionStatus = (typeof ATTRIBUTE_DEFINITION_STATUSES)[number];

export const customerAttributeDefinition = pgTable(
  'customer_attribute_definition',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    description: text('description'),
    data_type: text('data_type').$type<AttributeDataType>().notNull(),
    enum_options: jsonb('enum_options').$type<{ value: string; label: string }[]>(),
    is_pii: boolean('is_pii').notNull().default(false),
    is_writable_from_storefront: boolean('is_writable_from_storefront').notNull().default(false),
    is_writable_by_customer: boolean('is_writable_by_customer').notNull().default(false),
    status: text('status').$type<AttributeDefinitionStatus>().notNull().default('active'),
    default_value: jsonb('default_value').$type<unknown>(),
    usage_count: integer('usage_count').notNull().default(0),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_customer_attribute_definition_key').on(t.environment_id, t.key),
    index('ix_customer_attribute_definition_status').on(t.environment_id, t.status),
    check('customer_attribute_definition_key', sql`${t.key} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    check('customer_attribute_definition_label', sql`char_length(${t.label}) BETWEEN 1 AND 120`),
    check(
      'customer_attribute_definition_data_type',
      sql`${t.data_type} IN ('string','number','boolean','date','datetime','enum','string_list','json')`,
    ),
    check(
      'customer_attribute_definition_status',
      sql`${t.status} IN ('active','inferred','archived')`,
    ),
  ],
);
export type CustomerAttributeDefinitionRow = typeof customerAttributeDefinition.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.6 event_definition (evd)

export const EVENT_DEFINITION_KINDS = [
  'behavioural',
  'page',
  'domain_projection',
  'custom',
] as const;
export type EventDefinitionKind = (typeof EVENT_DEFINITION_KINDS)[number];
export const EVENT_DEFINITION_STATUSES = ['active', 'inferred', 'blocked'] as const;
export type EventDefinitionStatus = (typeof EVENT_DEFINITION_STATUSES)[number];
export const EVENT_ENFORCEMENTS = ['none', 'warn', 'reject'] as const;
export type EventEnforcement = (typeof EVENT_ENFORCEMENTS)[number];
export const EVENT_SOURCES = ['storefront', 'server', 'journey', 'import'] as const;

export const eventDefinition = pgTable(
  'event_definition',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<EventDefinitionKind>().notNull(),
    display_name: text('display_name').notNull(),
    description: text('description'),
    status: text('status').$type<EventDefinitionStatus>().notNull().default('active'),
    is_system: boolean('is_system').notNull().default(false),
    properties_schema: jsonb('properties_schema').$type<Json>().notNull().default({}),
    enforcement: text('enforcement').$type<EventEnforcement>().notNull().default('warn'),
    allowed_sources: text('allowed_sources')
      .array()
      .notNull()
      .default(sql`'{storefront,server}'::text[]`),
    first_seen_at: timestamptz('first_seen_at'),
    last_seen_at: timestamptz('last_seen_at'),
    volume_30d: bigint('volume_30d', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_event_definition_name').on(t.environment_id, t.name),
    index('ix_event_definition_status').on(t.environment_id, t.status),
    check('event_definition_name', sql`${t.name} ~ '^[a-z][a-z0-9_.]{0,63}$'`),
    check(
      'event_definition_kind',
      sql`${t.kind} IN ('behavioural','page','domain_projection','custom')`,
    ),
    check('event_definition_status', sql`${t.status} IN ('active','inferred','blocked')`),
    check('event_definition_enforcement', sql`${t.enforcement} IN ('none','warn','reject')`),
    check('event_definition_display_name', sql`char_length(${t.display_name}) BETWEEN 1 AND 120`),
  ],
);
export type EventDefinitionRow = typeof eventDefinition.$inferSelect;
