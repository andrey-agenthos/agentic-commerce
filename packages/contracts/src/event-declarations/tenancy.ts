// F02 §10 store and environment events (F02.13). Organization-level: emitted with
// `emitOrganizationEvent`, because an environment that is still provisioning has no scope of its own.
import { z } from 'zod';
import { eventRegistry } from '../events.js';

export const StoreEventSnapshotSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  default_region_code: z.string(),
  production_environment_id: z.string().nullable(),
  status: z.string(),
  created_at: z.iso.datetime(),
});

export const EnvironmentEventSnapshotSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  store_id: z.string(),
  name: z.string(),
  slug: z.string(),
  type: z.string(),
  region_code: z.string(),
  status: z.string(),
  platform_version: z.string(),
  created_at: z.iso.datetime(),
});

const STORE_SAMPLE = {
  id: 'str_9aaXk2mQ7nWc9RtYb1KzLp',
  organization_id: 'org_4FhX7mQ2nWc9RtYb1KzLpE',
  name: 'Acme Webshop',
  slug: 'acme-webshop',
  description: null,
  default_region_code: 'eu-central',
  production_environment_id: 'env_7QpX7mQ2nWc9RtYb1KzLpE',
  status: 'active',
  created_at: '2026-12-02T09:12:44.000Z',
};

const ENVIRONMENT_SAMPLE = {
  id: 'env_7QpX7mQ2nWc9RtYb1KzLpE',
  organization_id: 'org_4FhX7mQ2nWc9RtYb1KzLpE',
  store_id: 'str_9aaXk2mQ7nWc9RtYb1KzLp',
  name: 'Production',
  slug: 'acme-webshop-production',
  type: 'production',
  region_code: 'eu-central',
  status: 'provisioning',
  platform_version: '1.0.0',
  created_at: '2026-12-02T09:12:44.000Z',
};

export const storeCreated = eventRegistry.define({
  type: 'store.created',
  emitterModule: 'F02',
  subjectType: 'store',
  description: 'A store was created with its production environment.',
  data: StoreEventSnapshotSchema,
  sample: STORE_SAMPLE,
  requiredPermission: 'org.stores:read',
});

export const storeUpdated = eventRegistry.define({
  type: 'store.updated',
  emitterModule: 'F02',
  subjectType: 'store',
  description: 'The name, slug, description or defaults of a store changed.',
  data: StoreEventSnapshotSchema,
  sample: STORE_SAMPLE,
  requiredPermission: 'org.stores:read',
});

export const environmentCreated = eventRegistry.define({
  type: 'environment.created',
  emitterModule: 'F02',
  subjectType: 'environment',
  description: 'An environment was requested; it is `provisioning` until its operation finishes.',
  data: EnvironmentEventSnapshotSchema,
  sample: ENVIRONMENT_SAMPLE,
  requiredPermission: 'org.environments:read',
});

export const environmentStatusChanged = eventRegistry.define({
  type: 'environment.status_changed',
  emitterModule: 'F02',
  subjectType: 'environment',
  description: 'The status of an environment changed (provisioning → active, …).',
  data: EnvironmentEventSnapshotSchema.extend({
    from: z.string(),
    to: z.string(),
    reason: z.string(),
  }),
  sample: {
    ...ENVIRONMENT_SAMPLE,
    status: 'active',
    from: 'provisioning',
    to: 'active',
    reason: 'none',
  },
  requiredPermission: 'org.environments:read',
});
