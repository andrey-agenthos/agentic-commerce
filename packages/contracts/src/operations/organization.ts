// F02 §9.1 organizations. Handlers: apps/api/src/organizations.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const OrganizationStatusSchema = z.enum([
  'active',
  'read_only',
  'suspended',
  'pending_deletion',
  'deleted',
]);
export const CompanySizeSchema = z.enum(['1', '2_10', '11_50', '51_200', '201_1000', '1000_plus']);

/** F02 §5.1 as the API returns it. Ids are public ids (`org_…`); the security policy is read-only here. */
export const OrganizationSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  logo_url: z.string().nullable(),
  primary_email: z.string(),
  primary_email_verified: z.boolean(),
  /** A change of the primary email waits here for its verification link (BR-F02-04). */
  pending_primary_email: z.string().nullable(),
  default_region_code: z.string(),
  home_region_code: z.string(),
  default_ui_language: z.string(),
  website_url: z.string().nullable(),
  company_size: CompanySizeSchema.nullable(),
  industry: z.string().nullable(),
  status: OrganizationStatusSchema,
  status_reason: z.string(),
  status_changed_at: z.iso.datetime(),
  security: z.object({
    mfa_required: z.boolean(),
    mfa_grace_period_days: z.number().int(),
    mfa_allowed_methods: z.array(z.string()),
    session_idle_timeout_minutes: z.number().int().nullable(),
    session_absolute_lifetime_hours: z.number().int().nullable(),
    ip_allowlist: z.array(z.string()),
    allowed_email_domains: z.array(z.string()),
    support_access_enabled: z.boolean(),
  }),
  scheduled_deletion_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  /** `organization.get` only: members holding the Owner role (F02.4). */
  owner_count: z.number().int().optional(),
  /** `organization.get` only: the caller's own organization permission codes (F02.4). */
  my_permissions: z.array(z.string()).optional(),
});
export type Organization = z.infer<typeof OrganizationSchema>;

export const OrganizationMembershipSchema = z.object({
  organization: OrganizationSchema,
  membership_status: z.enum(['active', 'suspended']),
  /** The member's organization-level role (F02.4); null until roles exist for the organization. */
  org_role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }).nullable(),
  /** Stores the member can see (F02.13); 0 until stores exist. */
  stores_count: z.number().int(),
});
export type OrganizationMembership = z.infer<typeof OrganizationMembershipSchema>;

export const organizationListMine = registry.define({
  name: 'organization.list_mine',
  surface: 'org',
  kind: 'list',
  title: 'List my organizations',
  summary:
    'The organizations the signed-in user is a member of (any status), for the organization switcher.',
  input: listInput(),
  output: listOutput(OrganizationMembershipSchema),
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/organization' },
});

export const organizationCreate = registry.define({
  name: 'organization.create',
  surface: 'org',
  kind: 'create',
  title: 'Create an organization',
  summary:
    'Creates an organization with its system roles and makes the caller its Owner. Needs a verified email. Does not create a store.',
  input: z.object({
    name: z.string().trim().min(2).max(80),
    slug: z.string().min(1).max(48).optional(),
    default_region_code: z.string().min(1).max(32),
    primary_email: z.email().max(254).optional(),
    website_url: z
      .url({ protocol: /^https$/ })
      .max(255)
      .optional(),
    company_size: CompanySizeSchema.optional(),
    industry: z.string().trim().min(1).max(64).optional(),
  }),
  output: OrganizationSchema,
  permissions: [],
  access: 'authenticated',
  http: { method: 'POST', path: '/organization' },
});

export const organizationGet = registry.define({
  name: 'organization.get',
  surface: 'org',
  kind: 'get',
  title: 'Get an organization',
  summary: 'Reads an organization the caller is a member of, by public id or slug.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: OrganizationSchema,
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/organization/{id}' },
});

export const organizationUpdate = registry.define({
  name: 'organization.update',
  surface: 'org',
  kind: 'update',
  title: 'Update an organization',
  summary:
    'Changes the profile of the organization: name, slug (once per 30 days), primary email (verified first), default region, website, size, industry.',
  input: z.object({
    id: z.string().min(1).max(64),
    expected_version: ExpectedVersionSchema.optional(),
    name: z.string().trim().min(2).max(80).optional(),
    slug: z.string().min(1).max(48).optional(),
    remove_logo: z.boolean().optional(),
    primary_email: z.email().max(254).optional(),
    default_region_code: z.string().min(1).max(32).optional(),
    website_url: z
      .url({ protocol: /^https$/ })
      .max(255)
      .nullable()
      .optional(),
    company_size: CompanySizeSchema.nullable().optional(),
    industry: z.string().trim().min(1).max(64).nullable().optional(),
  }),
  output: OrganizationSchema,
  permissions: ['org.settings:write'],
  supportsExpectedVersion: true,
});
