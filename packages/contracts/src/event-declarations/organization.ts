// F02 §10 organization-level events. Emitted with `emitOrganizationEvent` (@commerce/events).
import { z } from 'zod';
import { eventRegistry } from '../events.js';

/** The organization snapshot carried by `organization.*` events (no security policy, no tokens). */
export const OrganizationEventSnapshotSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  primary_email: z.string(),
  default_region_code: z.string(),
  home_region_code: z.string(),
  default_ui_language: z.string(),
  website_url: z.string().nullable(),
  company_size: z.string().nullable(),
  industry: z.string().nullable(),
  status: z.string(),
  created_at: z.iso.datetime(),
});

const SAMPLE = {
  id: 'org_4FhX7mQ2nWc9RtYb1KzLpE',
  name: 'Acme',
  slug: 'acme',
  primary_email: 'owner@acme.test',
  default_region_code: 'eu-central',
  home_region_code: 'eu-central',
  default_ui_language: 'en',
  website_url: null,
  company_size: null,
  industry: null,
  status: 'active',
  created_at: '2026-12-02T09:12:44.000Z',
};

export const organizationCreated = eventRegistry.define({
  type: 'organization.created',
  emitterModule: 'F02',
  subjectType: 'organization',
  description: 'An organization was created with its Owner (F03 starts the trial subscription).',
  data: OrganizationEventSnapshotSchema,
  sample: SAMPLE,
  requiredPermission: 'org.settings:read',
  containsPii: true,
});

export const organizationUpdated = eventRegistry.define({
  type: 'organization.updated',
  emitterModule: 'F02',
  subjectType: 'organization',
  description: 'The profile or security policy of an organization changed.',
  data: OrganizationEventSnapshotSchema,
  sample: SAMPLE,
  requiredPermission: 'org.settings:read',
  containsPii: true,
});
