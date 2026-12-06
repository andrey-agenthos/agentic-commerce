import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
  type PgColumn,
} from 'drizzle-orm/pg-core';
import {
  organizationId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { citext, userAccount } from './identity.js';

// F02 Organizations & RBAC, core tenancy tables (slice F02.1). Spec: features/F02 §5.1, 5.2, 5.8,
// 5.9, 5.13, 5.14 and 06 §2–3. `organization`, `region` and `platform_release` are class G (no
// tenant column, no RLS: they are looked up before a scope exists, 06 TN-09). `organization_member`,
// `store` and `environment` are class O: they carry `organization_id` and one `tenant_isolation`
// policy. `environment.id` is the commerce tenant key (`environment_id` in every E table), but the
// environment row itself belongs to the organization scope.
//
// Columns that point at tables of later slices (`role`, `invitation`, `environment_snapshot`) are
// plain uuid columns until that slice adds the foreign key. `store.production_environment_id` is a
// DEFERRABLE foreign key that drizzle cannot express; the migration adds it by hand.

const std = standardColumns();

/** A `CHECK (col IN (...))` for a text enum column (the spec's `enum(a|b|c)`). */
function oneOf(name: string, column: PgColumn | SQL, values: readonly string[]) {
  // Literals, not bind parameters: DDL cannot take parameters. The values are our own constants.
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column} IN (${list})`);
}

const SLUG_PATTERN = sql.raw(`'^[a-z0-9]+(?:-[a-z0-9]+)*$'`);
const COLOR_PATTERN = sql.raw(`'^#[0-9a-f]{6}$'`);

export const REGION_JURISDICTIONS = ['EU', 'US', 'UK', 'APAC', 'CA', 'AU'] as const;
export const REGION_STATUSES = ['available', 'limited', 'deprecated', 'unavailable'] as const;
export const ENVIRONMENT_TYPES = ['production', 'staging', 'development', 'sandbox'] as const;
export type EnvironmentType = (typeof ENVIRONMENT_TYPES)[number];

/** F02 §5.13. Deployable regions, seeded by the migration; nothing writes them at runtime. */
export const region = pgTable(
  'region',
  {
    code: text('code').primaryKey(),
    name: text('name').notNull(),
    jurisdiction: text('jurisdiction', { enum: REGION_JURISDICTIONS }).notNull(),
    cloud_location: text('cloud_location').notNull(),
    dr_region_code: text('dr_region_code').references((): AnyPgColumn => region.code),
    status: text('status', { enum: REGION_STATUSES }).notNull().default('available'),
    is_standard: boolean('is_standard').notNull().default(false),
    supports_types: text('supports_types')
      .array()
      .$type<EnvironmentType[]>()
      .notNull()
      .default(sql`'{production,staging,development,sandbox}'::text[]`),
    sort: integer('sort').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    check('region_code_format', sql`${t.code} ~ '^[a-z]{2,6}-[a-z]+(-\\d)?$'`),
    oneOf('region_jurisdiction_enum', t.jurisdiction, REGION_JURISDICTIONS),
    oneOf('region_status_enum', t.status, REGION_STATUSES),
  ],
);

export const RELEASE_KINDS = ['major', 'minor', 'patch'] as const;
export const RELEASE_CHANNELS = ['stable', 'early_access'] as const;
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];
export const RELEASE_STATUSES = [
  'preview',
  'available',
  'deprecated',
  'end_of_life',
  'withdrawn',
] as const;

const SEMVER = sql.raw(String.raw`'^\d+\.\d+\.\d+$'`);

/** F02 §5.14. Platform versions and upgrade channels; seeded by the migration. */
export const platformRelease = pgTable(
  'platform_release',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    version: text('version').notNull().unique(),
    kind: text('kind', { enum: RELEASE_KINDS }).notNull(),
    channel: text('channel', { enum: RELEASE_CHANNELS }).notNull().default('stable'),
    status: text('status', { enum: RELEASE_STATUSES }).notNull().default('preview'),
    released_at: timestamptz('released_at'),
    deprecated_at: timestamptz('deprecated_at'),
    end_of_life_at: timestamptz('end_of_life_at'),
    min_upgrade_from: text('min_upgrade_from'),
    has_breaking_changes: boolean('has_breaking_changes').notNull().default(false),
    expected_downtime_seconds: integer('expected_downtime_seconds').notNull().default(0),
    release_notes_url: text('release_notes_url'),
    highlights: jsonb('highlights')
      .$type<
        {
          title: string;
          module: string;
          kind: 'feature' | 'fix' | 'security' | 'deprecation';
        }[]
      >()
      .notNull()
      .default([]),
    is_security_release: boolean('is_security_release').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('ix_platform_release_status').on(t.status, t.channel, t.version),
    check('platform_release_version_semver', sql`${t.version} ~ ${SEMVER}`),
    check(
      'platform_release_min_upgrade_semver',
      sql`${t.min_upgrade_from} is null or ${t.min_upgrade_from} ~ ${SEMVER}`,
    ),
    check('platform_release_downtime_range', sql`${t.expected_downtime_seconds} between 0 and 900`),
    check(
      'platform_release_eol_after_deprecation',
      sql`${t.end_of_life_at} is null or ${t.deprecated_at} is null or ${t.end_of_life_at} >= ${t.deprecated_at} + interval '90 days'`,
    ),
    oneOf('platform_release_kind_enum', t.kind, RELEASE_KINDS),
    oneOf('platform_release_channel_enum', t.channel, RELEASE_CHANNELS),
    oneOf('platform_release_status_enum', t.status, RELEASE_STATUSES),
  ],
);

export const COMPANY_SIZES = ['1', '2_10', '11_50', '51_200', '201_1000', '1000_plus'] as const;
export const ORGANIZATION_STATUSES = [
  'active',
  'read_only',
  'suspended',
  'pending_deletion',
  'deleted',
] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];
export const ORGANIZATION_STATUS_REASONS = [
  'none',
  'billing_past_due',
  'billing_unpaid',
  'trial_expired',
  'plan_limits_exceeded',
  'abuse',
  'inactivity',
  'owner_request',
  'platform',
] as const;
export const ORGANIZATION_MFA_METHODS = ['totp', 'webauthn'] as const;

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/** F02 §5.1. Tenant root (class G); also holds the org-wide security policy F01 reads. */
export const organization = pgTable(
  'organization',
  {
    ...std,
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    logo_storage_key: text('logo_storage_key'),
    primary_email: citext('primary_email').notNull(),
    primary_email_verified_at: timestamptz('primary_email_verified_at'),
    default_region_code: text('default_region_code')
      .notNull()
      .references(() => region.code),
    default_ui_language: text('default_ui_language').notNull().default('en'),
    home_region_code: text('home_region_code')
      .notNull()
      .references(() => region.code),
    website_url: text('website_url'),
    company_size: text('company_size', { enum: COMPANY_SIZES }),
    industry: text('industry'),
    status: text('status', { enum: ORGANIZATION_STATUSES }).notNull().default('active'),
    status_reason: text('status_reason', { enum: ORGANIZATION_STATUS_REASONS })
      .notNull()
      .default('none'),
    status_changed_at: timestamptz('status_changed_at').notNull().defaultNow(),
    status_before_deletion: text('status_before_deletion', { enum: ORGANIZATION_STATUSES }),
    mfa_required: boolean('mfa_required').notNull().default(false),
    mfa_required_since: timestamptz('mfa_required_since'),
    mfa_grace_period_days: integer('mfa_grace_period_days').notNull().default(7),
    mfa_allowed_methods: text('mfa_allowed_methods')
      .array()
      .$type<(typeof ORGANIZATION_MFA_METHODS)[number][]>()
      .notNull()
      .default(sql`'{totp,webauthn}'::text[]`),
    session_idle_timeout_minutes: integer('session_idle_timeout_minutes'),
    session_absolute_lifetime_hours: integer('session_absolute_lifetime_hours'),
    ip_allowlist: text('ip_allowlist')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allowed_email_domains: text('allowed_email_domains')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    support_access_enabled: boolean('support_access_enabled').notNull().default(true),
    ownership_transfer_to_member_id: uuid('ownership_transfer_to_member_id').references(
      (): AnyPgColumn => organizationMember.id,
    ),
    ownership_transfer_requested_by: uuid('ownership_transfer_requested_by').references(
      () => userAccount.id,
    ),
    ownership_transfer_expires_at: timestamptz('ownership_transfer_expires_at'),
    /** FK → role.id (org level, not Owner) is added by F02.3. */
    ownership_transfer_demote_to_role_id: uuid('ownership_transfer_demote_to_role_id'),
    /** SHA-256 of the acceptance link token. */
    ownership_transfer_token_hash: bytea('ownership_transfer_token_hash'),
    deletion_requested_at: timestamptz('deletion_requested_at'),
    deletion_requested_by: uuid('deletion_requested_by').references(() => userAccount.id),
    deletion_reason: text('deletion_reason'),
    scheduled_deletion_at: timestamptz('scheduled_deletion_at'),
    deleted_at: timestamptz('deleted_at'),
    last_activity_at: timestamptz('last_activity_at'),
  },
  (t) => [
    uniqueIndex('ux_organization_slug')
      .on(t.slug)
      .where(sql`${t.status} <> 'deleted'`),
    index('ix_organization_pending_deletion')
      .on(t.status, t.scheduled_deletion_at)
      .where(sql`${t.status} = 'pending_deletion'`),
    index('ix_organization_ownership_transfer')
      .on(t.ownership_transfer_expires_at)
      .where(sql`${t.ownership_transfer_to_member_id} is not null`),
    index('ix_organization_home_region').on(t.home_region_code),
    check('organization_name_length', sql`char_length(btrim(${t.name})) between 2 and 80`),
    check(
      'organization_slug_format',
      sql`${t.status} = 'deleted' or (${t.slug} ~ ${SLUG_PATTERN} and char_length(${t.slug}) between 3 and 48)`,
    ),
    check('organization_mfa_grace_range', sql`${t.mfa_grace_period_days} between 0 and 30`),
    check(
      'organization_mfa_methods',
      sql`${t.mfa_allowed_methods} <@ array['totp','webauthn']::text[] and cardinality(${t.mfa_allowed_methods}) > 0`,
    ),
    check(
      'organization_idle_timeout_range',
      sql`${t.session_idle_timeout_minutes} is null or ${t.session_idle_timeout_minutes} between 15 and 10080`,
    ),
    check(
      'organization_absolute_lifetime_range',
      sql`${t.session_absolute_lifetime_hours} is null or ${t.session_absolute_lifetime_hours} between 1 and 2160`,
    ),
    check('organization_ip_allowlist_size', sql`cardinality(${t.ip_allowlist}) <= 100`),
    check(
      'organization_allowed_email_domains_size',
      sql`cardinality(${t.allowed_email_domains}) <= 50`,
    ),
    check(
      'organization_website_https',
      sql`${t.website_url} is null or (${t.website_url} ~ '^https://' and char_length(${t.website_url}) <= 255)`,
    ),
    check('organization_industry_length', sql`char_length(${t.industry}) <= 64`),
    check('organization_deletion_reason_length', sql`char_length(${t.deletion_reason}) <= 500`),
    oneOf('organization_status_enum', t.status, ORGANIZATION_STATUSES),
    oneOf('organization_status_reason_enum', t.status_reason, ORGANIZATION_STATUS_REASONS),
    oneOf(
      'organization_status_before_deletion_enum',
      sql`coalesce(${t.status_before_deletion}, 'active')`,
      ORGANIZATION_STATUSES,
    ),
    oneOf('organization_company_size_enum', sql`coalesce(${t.company_size}, '1')`, COMPANY_SIZES),
  ],
);

export const MEMBER_STATUSES = ['active', 'suspended'] as const;
export const MEMBER_SOURCES = ['owner_bootstrap', 'invitation', 'jit', 'scim', 'platform'] as const;

/** F02 §5.2 (class O). Hard-deleted on removal; history stays in the audit log. */
export const organizationMember = pgTable(
  'organization_member',
  {
    ...std,
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id),
    status: text('status', { enum: MEMBER_STATUSES }).notNull().default('active'),
    source: text('source', { enum: MEMBER_SOURCES }).notNull(),
    /** FK → invitation.id (ON DELETE SET NULL) is added by hand in migration 0039. */
    invitation_id: uuid('invitation_id'),
    scim_external_id: text('scim_external_id'),
    invited_by_user_id: uuid('invited_by_user_id').references(() => userAccount.id),
    joined_at: timestamptz('joined_at').notNull().defaultNow(),
    last_active_at: timestamptz('last_active_at'),
    suspended_at: timestamptz('suspended_at'),
    suspended_by_type: text('suspended_by_type').$type<ActorType>(),
    suspended_by_id: uuid('suspended_by_id'),
    suspended_reason: text('suspended_reason'),
    title: text('title'),
    note: text('note'),
  },
  (t) => [
    tenantIsolation('organization'),
    uniqueIndex('ux_organization_member_user').on(t.organization_id, t.user_account_id),
    uniqueIndex('ux_organization_member_scim')
      .on(t.organization_id, t.scim_external_id)
      .where(sql`${t.scim_external_id} is not null`),
    index('ix_organization_member_user').on(t.user_account_id, t.status),
    index('ix_organization_member_active').on(
      t.organization_id,
      t.status,
      sql`${t.last_active_at} desc`,
    ),
    check('organization_member_scim_length', sql`char_length(${t.scim_external_id}) <= 255`),
    check('organization_member_reason_length', sql`char_length(${t.suspended_reason}) <= 500`),
    check('organization_member_title_length', sql`char_length(${t.title}) <= 100`),
    check('organization_member_note_length', sql`char_length(${t.note}) <= 1000`),
    oneOf('organization_member_status_enum', t.status, MEMBER_STATUSES),
    oneOf('organization_member_source_enum', t.source, MEMBER_SOURCES),
  ],
);

export const STORE_STATUSES = ['active', 'pending_deletion', 'deleted'] as const;

/** F02 §5.8 (class O). */
export const store = pgTable(
  'store',
  {
    ...std,
    organization_id: organizationId().references(() => organization.id),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    logo_storage_key: text('logo_storage_key'),
    color: text('color'),
    default_region_code: text('default_region_code')
      .notNull()
      .references(() => region.code),
    /** DEFERRABLE FK → environment.id, added by hand in the migration (drizzle cannot express it). */
    production_environment_id: uuid('production_environment_id'),
    status: text('status', { enum: STORE_STATUSES }).notNull().default('active'),
    deletion_requested_at: timestamptz('deletion_requested_at'),
    scheduled_deletion_at: timestamptz('scheduled_deletion_at'),
    deleted_at: timestamptz('deleted_at'),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('organization'),
    uniqueIndex('ux_store_slug')
      .on(t.organization_id, t.slug)
      .where(sql`${t.status} <> 'deleted'`),
    index('ix_store_status').on(t.organization_id, t.status, t.sort),
    // Tombstones keep a placeholder slug, so the format only binds live stores.
    check(
      'store_slug_format',
      sql`${t.status} = 'deleted' or (${t.slug} ~ ${SLUG_PATTERN} and char_length(${t.slug}) between 2 and 40)`,
    ),
    check('store_name_length', sql`char_length(btrim(${t.name})) between 2 and 80`),
    check('store_description_length', sql`char_length(${t.description}) <= 500`),
    check('store_color_format', sql`${t.color} is null or ${t.color} ~ ${COLOR_PATTERN}`),
    oneOf('store_status_enum', t.status, STORE_STATUSES),
  ],
);

export const ENVIRONMENT_STATUSES = [
  'provisioning',
  'active',
  'maintenance',
  'suspended',
  'pending_deletion',
  'deleting',
  'deleted',
  'failed',
] as const;
export type EnvironmentStatus = (typeof ENVIRONMENT_STATUSES)[number];
export const ENVIRONMENT_STATUS_REASONS = [
  'none',
  'manual',
  'platform_upgrade',
  'platform_operation',
  'billing',
  'inactivity',
  'abuse',
  'org_deletion',
  'store_deletion',
  'user_request',
  'provisioning_error',
] as const;

/** `{ day_of_week, start_time_utc, duration_minutes }`, F02 §5.9.1. */
export type MaintenanceWindow = {
  day_of_week: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
  start_time_utc: string;
  duration_minutes: number;
};

/**
 * F02 §5.9 (class O). `id` is the commerce tenant key (`environment_id` in every E table).
 * `UNIQUE (store_id) WHERE type = 'production'` is the "exactly one production" rule (BR-F02-50).
 */
export const environment = pgTable(
  'environment',
  {
    ...std,
    organization_id: organizationId().references(() => organization.id),
    store_id: uuid('store_id')
      .notNull()
      .references(() => store.id),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    previous_slug: text('previous_slug'),
    previous_slug_expires_at: timestamptz('previous_slug_expires_at'),
    type: text('type', { enum: ENVIRONMENT_TYPES }).notNull(),
    region_code: text('region_code')
      .notNull()
      .references(() => region.code),
    /** Shard or cluster inside the region, assigned by the scheduler (F02.13). */
    data_plane_cell: text('data_plane_cell').notNull().default('primary'),
    status: text('status', { enum: ENVIRONMENT_STATUSES }).notNull().default('provisioning'),
    status_reason: text('status_reason', { enum: ENVIRONMENT_STATUS_REASONS })
      .notNull()
      .default('none'),
    status_changed_at: timestamptz('status_changed_at').notNull().defaultNow(),
    status_before_suspension: text('status_before_suspension', {
      enum: ['active', 'maintenance'],
    }),
    maintenance_message: text('maintenance_message'),
    maintenance_started_at: timestamptz('maintenance_started_at'),
    maintenance_expected_end_at: timestamptz('maintenance_expected_end_at'),
    is_storefront_traffic_allowed: boolean('is_storefront_traffic_allowed').notNull().default(true),
    platform_version: text('platform_version')
      .notNull()
      .references(() => platformRelease.version),
    target_platform_version: text('target_platform_version').references(
      () => platformRelease.version,
    ),
    release_channel: text('release_channel', { enum: RELEASE_CHANNELS })
      .notNull()
      .default('stable'),
    /** The create operation sets this to `type <> 'production'`; the column default is the safe one. */
    auto_upgrade_minor: boolean('auto_upgrade_minor').notNull().default(false),
    maintenance_window: jsonb('maintenance_window')
      .$type<MaintenanceWindow>()
      .notNull()
      .default({ day_of_week: 'sun', start_time_utc: '02:00', duration_minutes: 120 }),
    color: text('color'),
    description: text('description'),
    cloned_from_environment_id: uuid('cloned_from_environment_id').references(
      (): AnyPgColumn => environment.id,
      { onDelete: 'set null' },
    ),
    /** FK → environment_snapshot.id (ON DELETE SET NULL) is added by F02.15. */
    created_from_snapshot_id: uuid('created_from_snapshot_id'),
    has_live_transactions: boolean('has_live_transactions').notNull().default(false),
    last_admin_activity_at: timestamptz('last_admin_activity_at'),
    last_order_at: timestamptz('last_order_at'),
    deletion_requested_at: timestamptz('deletion_requested_at'),
    deletion_requested_by_type: text('deletion_requested_by_type').$type<ActorType>(),
    deletion_requested_by_id: uuid('deletion_requested_by_id'),
    scheduled_deletion_at: timestamptz('scheduled_deletion_at'),
    deleted_at: timestamptz('deleted_at'),
    provisioned_at: timestamptz('provisioned_at'),
  },
  (t) => [
    tenantIsolation('organization'),
    uniqueIndex('ux_environment_slug')
      .on(t.slug)
      .where(sql`${t.status} <> 'deleted'`),
    uniqueIndex('ux_environment_production')
      .on(t.store_id)
      .where(sql`${t.type} = 'production' and ${t.status} <> 'deleted'`),
    uniqueIndex('ux_environment_name').on(t.store_id, sql`lower(${t.name})`),
    index('ix_environment_store').on(t.organization_id, t.store_id, t.type),
    index('ix_environment_deletion').on(t.status, t.scheduled_deletion_at),
    index('ix_environment_cell').on(t.region_code, t.data_plane_cell),
    index('ix_environment_target_version')
      .on(t.target_platform_version)
      .where(sql`${t.target_platform_version} is not null`),
    check('environment_name_length', sql`char_length(btrim(${t.name})) between 2 and 64`),
    check(
      'environment_slug_format',
      sql`${t.status} = 'deleted' or (${t.slug} ~ ${SLUG_PATTERN} and char_length(${t.slug}) between 3 and 40)`,
    ),
    check('environment_color_format', sql`${t.color} is null or ${t.color} ~ ${COLOR_PATTERN}`),
    check('environment_description_length', sql`char_length(${t.description}) <= 500`),
    check(
      'environment_maintenance_message_length',
      sql`char_length(${t.maintenance_message}) <= 500`,
    ),
    check(
      'environment_early_access_non_production',
      sql`${t.release_channel} = 'stable' or ${t.type} <> 'production'`,
    ),
    check(
      'environment_maintenance_window_shape',
      sql`${t.maintenance_window}->>'day_of_week' in ('mon','tue','wed','thu','fri','sat','sun')
        and ${t.maintenance_window}->>'start_time_utc' ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'
        and jsonb_typeof(${t.maintenance_window}->'duration_minutes') = 'number'
        and (${t.maintenance_window}->>'duration_minutes')::numeric between 60 and 480
        and (${t.maintenance_window}->>'duration_minutes')::numeric % 30 = 0`,
    ),
    oneOf('environment_type_enum', t.type, ENVIRONMENT_TYPES),
    oneOf('environment_status_enum', t.status, ENVIRONMENT_STATUSES),
    oneOf('environment_status_reason_enum', t.status_reason, ENVIRONMENT_STATUS_REASONS),
    oneOf('environment_release_channel_enum', t.release_channel, RELEASE_CHANNELS),
    oneOf(
      'environment_status_before_suspension_enum',
      sql`coalesce(${t.status_before_suspension}, 'active')`,
      ['active', 'maintenance'],
    ),
  ],
);

/**
 * Outbox of the organization-level events of F02 §10 (`organization.*`, `member.*`, `role.*`,
 * `invitation.*`). `domain_event` is environment-scoped, so it cannot hold events whose envelope
 * has `environment_id = null`; this is its organization-scoped twin, written in the same
 * transaction as the change (`emitOrganizationEvent`, `@commerce/events`). Delivery to consumers
 * (F03, F04, mailer) follows when the first of them exists (F02 OQ-F02-01).
 */
export const organizationEvent = pgTable(
  'organization_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    organization_id: organizationId().references(() => organization.id),
    type: text('type').notNull(),
    schema_version: integer('schema_version').notNull().default(1),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    recorded_at: timestamptz('recorded_at').notNull().defaultNow(),
    actor_type: text('actor_type').notNull(),
    actor_id: uuid('actor_id'),
    actor_via: jsonb('actor_via').$type<Record<string, unknown>>(),
    subject_type: text('subject_type').notNull(),
    subject_id: uuid('subject_id').notNull(),
    subject_sequence: bigint('subject_sequence', { mode: 'number' }).notNull(),
    data: jsonb('data').$type<unknown>().notNull(),
    changes: jsonb('changes').$type<Record<string, unknown>>(),
    correlation_id: text('correlation_id'),
    causation_id: uuid('causation_id'),
    published_at: timestamptz('published_at'),
    payload_bytes: integer('payload_bytes').notNull(),
  },
  (t) => [
    tenantIsolation('organization'),
    index('ix_organization_event_unpublished')
      .on(t.recorded_at, t.id)
      .where(sql`${t.published_at} is null`),
    index('ix_organization_event_type').on(t.organization_id, t.type, sql`${t.occurred_at} desc`),
    index('ix_organization_event_subject').on(t.organization_id, t.subject_id, t.subject_sequence),
  ],
);

/** Per-subject counter behind `organization_event.subject_sequence`; its row lock orders concurrent emits. */
export const organizationEventSubjectCounter = pgTable(
  'organization_event_subject_counter',
  {
    organization_id: organizationId().references(() => organization.id),
    subject_id: uuid('subject_id').notNull(),
    last_sequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    tenantIsolation('organization'),
    primaryKey({ columns: [t.organization_id, t.subject_id] }),
  ],
);

export const ENVIRONMENT_OPERATION_TYPES = [
  'provision',
  'clone',
  'reset',
  'snapshot',
  'restore',
  'delete',
  'purge',
  'upgrade',
  'promote_config',
  'maintenance',
  'change_type',
] as const;
export type EnvironmentOperationType = (typeof ENVIRONMENT_OPERATION_TYPES)[number];
export const ENVIRONMENT_OPERATION_STATUSES = [
  'pending',
  'scheduled',
  'running',
  'awaiting_input',
  'succeeded',
  'failed',
  'canceled',
  'rolled_back',
] as const;
export type EnvironmentOperationStatus = (typeof ENVIRONMENT_OPERATION_STATUSES)[number];

/** One entry of `environment_operation.steps` (§5.11). */
export type OperationStep = {
  key: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  started_at: string | null;
  finished_at: string | null;
  items_done: number | null;
  items_total: number | null;
};

/**
 * F02 §5.11 (class O). One row per long-running change of an environment; F02.13 writes
 * `provision` rows. `lease_owner`, `lease_expires_at` and `attempts` are the worker lease of §8.8
 * (3 attempts, backoff 10 s / 60 s / 300 s); `scheduled_for` doubles as the retry time. The
 * spec's `(environment_id, type, idempotency_key)` uniqueness and the single mutating operation
 * per environment are partial unique indexes.
 */
export const environmentOperation = pgTable(
  'environment_operation',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    organization_id: organizationId().references(() => organization.id),
    store_id: uuid('store_id')
      .notNull()
      .references(() => store.id),
    // Nullable in the catalog like every O table's environment_id (the TN-04 check reads a NOT NULL
    // column as class E); `environment_operation_environment_set` keeps it required.
    environment_id: uuid('environment_id').references(() => environment.id),
    source_environment_id: uuid('source_environment_id').references(() => environment.id),
    /** FK → environment_snapshot.id is added by F02.15. */
    snapshot_id: uuid('snapshot_id'),
    pre_operation_snapshot_id: uuid('pre_operation_snapshot_id'),
    type: text('type', { enum: ENVIRONMENT_OPERATION_TYPES }).notNull(),
    status: text('status', { enum: ENVIRONMENT_OPERATION_STATUSES }).notNull().default('pending'),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    steps: jsonb('steps').$type<OperationStep[]>().notNull().default([]),
    progress_percent: integer('progress_percent').notNull().default(0),
    result: jsonb('result').$type<Record<string, unknown>>(),
    warnings: jsonb('warnings').$type<Record<string, unknown>[]>().notNull().default([]),
    error_code: text('error_code'),
    error_message: text('error_message'),
    scheduled_for: timestamptz('scheduled_for'),
    started_at: timestamptz('started_at'),
    finished_at: timestamptz('finished_at'),
    expires_at: timestamptz('expires_at'),
    requested_by_type: text('requested_by_type').$type<ActorType>().notNull(),
    requested_by_id: uuid('requested_by_id'),
    idempotency_key: text('idempotency_key'),
    is_mutating: boolean('is_mutating').notNull(),
    lease_owner: text('lease_owner'),
    lease_expires_at: timestamptz('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('organization'),
    index('ix_environment_operation_env').on(t.environment_id, sql`${t.created_at} desc`),
    index('ix_environment_operation_org').on(t.organization_id, sql`${t.created_at} desc`),
    index('ix_environment_operation_due')
      .on(t.status, t.scheduled_for)
      .where(sql`${t.status} in ('pending','scheduled')`),
    uniqueIndex('ux_environment_operation_mutating')
      .on(t.environment_id)
      .where(sql`${t.is_mutating} and ${t.status} in ('pending','running','awaiting_input')`),
    uniqueIndex('ux_environment_operation_idempotency')
      .on(t.environment_id, t.type, t.idempotency_key)
      .where(sql`${t.idempotency_key} is not null`),
    index('ix_environment_operation_source')
      .on(t.source_environment_id)
      .where(sql`${t.status} in ('running','awaiting_input')`),
    check('environment_operation_environment_set', sql`${t.environment_id} is not null`),
    check('environment_operation_progress_range', sql`${t.progress_percent} between 0 and 100`),
    oneOf('environment_operation_type_enum', t.type, ENVIRONMENT_OPERATION_TYPES),
    oneOf('environment_operation_status_enum', t.status, ENVIRONMENT_OPERATION_STATUSES),
  ],
);
