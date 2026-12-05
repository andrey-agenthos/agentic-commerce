import { encodePublicId, type Organization } from '@commerce/contracts';
import type { schema } from '@commerce/db';

export type OrganizationRow = typeof schema.organization.$inferSelect;

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function pendingEmail(row: OrganizationRow): string | null {
  const pending = row.private_metadata['pending_primary_email'];
  return typeof pending === 'string' ? pending : null;
}

export function presentOrganization(row: OrganizationRow): Organization {
  return {
    id: encodePublicId('org', row.id),
    name: row.name,
    slug: row.slug,
    // Logos are uploaded through F09; until then there is nothing to serve.
    logo_url: null,
    primary_email: row.primary_email,
    primary_email_verified: row.primary_email_verified_at !== null,
    pending_primary_email: pendingEmail(row),
    default_region_code: row.default_region_code,
    home_region_code: row.home_region_code,
    default_ui_language: row.default_ui_language,
    website_url: row.website_url,
    company_size: row.company_size,
    industry: row.industry,
    status: row.status,
    status_reason: row.status_reason,
    status_changed_at: iso(row.status_changed_at),
    security: {
      mfa_required: row.mfa_required,
      mfa_grace_period_days: row.mfa_grace_period_days,
      mfa_allowed_methods: row.mfa_allowed_methods,
      session_idle_timeout_minutes: row.session_idle_timeout_minutes,
      session_absolute_lifetime_hours: row.session_absolute_lifetime_hours,
      ip_allowlist: row.ip_allowlist,
      allowed_email_domains: row.allowed_email_domains,
      support_access_enabled: row.support_access_enabled,
    },
    scheduled_deletion_at: row.scheduled_deletion_at ? iso(row.scheduled_deletion_at) : null,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
    metadata: row.metadata,
  };
}

/** The `data` of `organization.*` events (the snapshot after the change). */
export function eventSnapshot(row: OrganizationRow) {
  return {
    id: encodePublicId('org', row.id),
    name: row.name,
    slug: row.slug,
    primary_email: row.primary_email,
    default_region_code: row.default_region_code,
    home_region_code: row.home_region_code,
    default_ui_language: row.default_ui_language,
    website_url: row.website_url,
    company_size: row.company_size,
    industry: row.industry,
    status: row.status,
    created_at: iso(row.created_at),
  };
}

/** The profile columns the audit log tracks for an organization. */
export function auditSnapshot(row: OrganizationRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    primary_email: row.primary_email,
    default_region_code: row.default_region_code,
    website_url: row.website_url,
    company_size: row.company_size,
    industry: row.industry,
    status: row.status,
  };
}
