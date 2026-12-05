// F02 §9.4 stores, §9.5 environments (create, read) and `environment_operation` (F02.13).
// Handlers: apps/api/src/environments.
import { z } from 'zod';
import { listInput, listOutput } from '../list.js';
import { EnvironmentTypeSchema } from './dashboard.js';
import { registry } from './registry.js';

export const EnvironmentLifecycleStatusSchema = z.enum([
  'provisioning',
  'active',
  'maintenance',
  'suspended',
  'pending_deletion',
  'deleting',
  'deleted',
  'failed',
]);
export const StoreStatusSchema = z.enum(['active', 'pending_deletion', 'deleted']);
export const EnvironmentOperationTypeSchema = z.enum([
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
]);
export const EnvironmentOperationStatusSchema = z.enum([
  'pending',
  'scheduled',
  'running',
  'awaiting_input',
  'succeeded',
  'failed',
  'canceled',
  'rolled_back',
]);

export const OperationStepSchema = z.object({
  key: z.string(),
  status: z.enum(['pending', 'running', 'succeeded', 'failed']),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  items_done: z.number().int().nullable(),
  items_total: z.number().int().nullable(),
});

/** F02 §5.11 as the API returns it. */
export const EnvironmentOperationSchema = z.object({
  id: z.string(),
  store_id: z.string(),
  environment_id: z.string(),
  type: EnvironmentOperationTypeSchema,
  status: EnvironmentOperationStatusSchema,
  steps: z.array(OperationStepSchema),
  progress_percent: z.number().int(),
  warnings: z.array(z.record(z.string(), z.unknown())),
  result: z.record(z.string(), z.unknown()).nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type EnvironmentOperation = z.infer<typeof EnvironmentOperationSchema>;

/** F02 §5.9 as the API returns it (the derived URLs are the ones F02.13 can compute). */
export const EnvironmentSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  store_id: z.string(),
  name: z.string(),
  slug: z.string(),
  type: EnvironmentTypeSchema,
  region_code: z.string(),
  status: EnvironmentLifecycleStatusSchema,
  status_reason: z.string(),
  status_changed_at: z.iso.datetime(),
  platform_version: z.string(),
  release_channel: z.enum(['stable', 'early_access']),
  auto_upgrade_minor: z.boolean(),
  is_storefront_traffic_allowed: z.boolean(),
  color: z.string().nullable(),
  description: z.string().nullable(),
  api_url: z.string(),
  is_production: z.boolean(),
  provisioned_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  /** `environment.get` and the create operations: the operation that provisions it, when one is running. */
  current_operation: EnvironmentOperationSchema.nullable().optional(),
});
export type Environment = z.infer<typeof EnvironmentSchema>;

export const StoreEnvironmentSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  type: EnvironmentTypeSchema,
  status: EnvironmentLifecycleStatusSchema,
  region_code: z.string(),
});

/** F02 §5.8 as the API returns it. */
export const StoreSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  default_region_code: z.string(),
  production_environment_id: z.string().nullable(),
  status: StoreStatusSchema,
  sort: z.number().int(),
  environments: z.array(StoreEnvironmentSummarySchema),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
});
export type Store = z.infer<typeof StoreSchema>;

const ColorSchema = z.string().regex(/^#[0-9a-f]{6}$/);

export const storeList = registry.define({
  name: 'store.list',
  surface: 'org',
  kind: 'list',
  title: 'List stores',
  summary: 'The stores of the organization the caller can see, each with its environments.',
  input: listInput({
    status: z.array(StoreStatusSchema).max(3).optional(),
  }),
  output: listOutput(StoreSchema),
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/store' },
});

export const storeGet = registry.define({
  name: 'store.get',
  surface: 'org',
  kind: 'get',
  title: 'Get a store',
  summary: 'Reads a store of the organization by public id or slug, with its environments.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: StoreSchema,
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/store/{id}' },
});

export const StoreCreateResultSchema = z.object({
  store: StoreSchema,
  /** The operations that provision the new environments (production first). */
  operation_ids: z.array(z.string()),
});

export const storeCreate = registry.define({
  name: 'store.create',
  surface: 'org',
  kind: 'create',
  title: 'Create a store',
  summary:
    'Creates a store with its production environment and, by default, a sandbox. Environments start in `provisioning`; their operations seed the defaults and make them `active`.',
  input: z.object({
    name: z.string().trim().min(2).max(80),
    slug: z.string().min(1).max(40).optional(),
    default_region_code: z.string().min(1).max(32).optional(),
    description: z.string().trim().max(500).optional(),
    color: ColorSchema.optional(),
    with_sandbox: z.boolean().default(true),
  }),
  output: StoreCreateResultSchema,
  permissions: ['org.stores:write'],
  http: { method: 'POST', path: '/store' },
});

export const storeUpdate = registry.define({
  name: 'store.update',
  surface: 'org',
  kind: 'update',
  title: 'Update a store',
  summary:
    'Changes the name, slug, description, colour, default region or sort position of a store. The slug is frozen once an environment is active.',
  input: z.object({
    id: z.string().min(1).max(64),
    name: z.string().trim().min(2).max(80).optional(),
    slug: z.string().min(1).max(40).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    color: ColorSchema.nullable().optional(),
    default_region_code: z.string().min(1).max(32).optional(),
    sort: z.number().int().min(0).max(100000).optional(),
  }),
  output: StoreSchema,
  permissions: ['org.stores:write'],
  http: { method: 'PATCH', path: '/store/{id}' },
});

export const EnvironmentSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('empty') }),
  z.object({ kind: z.literal('sample_data'), sample_dataset: z.string().min(1).max(64) }),
]);

export const environmentList = registry.define({
  name: 'environment.list',
  surface: 'org',
  kind: 'list',
  title: 'List environments',
  summary: 'The environments of the organization the caller can see, optionally of one store.',
  input: listInput({
    store_id: z.string().min(1).max(64).optional(),
    type: z.array(EnvironmentTypeSchema).max(4).optional(),
    status: z.array(EnvironmentLifecycleStatusSchema).max(8).optional(),
  }),
  output: listOutput(EnvironmentSchema),
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/environment' },
});

export const environmentGet = registry.define({
  name: 'environment.get',
  surface: 'org',
  kind: 'get',
  title: 'Get an environment',
  summary: 'Reads an environment of the organization by public id, with the operation in progress.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: EnvironmentSchema,
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/environment/{id}' },
});

export const environmentCreate = registry.define({
  name: 'environment.create',
  surface: 'org',
  kind: 'create',
  title: 'Create an environment',
  summary:
    'Creates a non-production environment in a store, empty or with sample data. It starts in `provisioning`; the returned operation tracks it.',
  input: z.object({
    store_id: z.string().min(1).max(64),
    name: z.string().trim().min(2).max(64),
    slug: z.string().min(1).max(40).optional(),
    type: z.enum(['staging', 'development', 'sandbox']),
    region_code: z.string().min(1).max(32).optional(),
    release_channel: z.enum(['stable', 'early_access']).default('stable'),
    source: EnvironmentSourceSchema.default({ kind: 'empty' }),
    color: ColorSchema.optional(),
    description: z.string().trim().max(500).optional(),
  }),
  output: z.object({ environment: EnvironmentSchema, operation_id: z.string() }),
  permissions: ['org.environments:write'],
  http: { method: 'POST', path: '/environment' },
});

export const environmentOperationList = registry.define({
  name: 'environment_operation.list',
  surface: 'org',
  kind: 'list',
  title: 'List environment operations',
  summary: 'Operations (provisioning and later clone, reset, …) of the organization, newest first.',
  input: listInput({
    environment_id: z.string().min(1).max(64).optional(),
    type: z.array(EnvironmentOperationTypeSchema).max(11).optional(),
    status: z.array(EnvironmentOperationStatusSchema).max(8).optional(),
  }),
  output: listOutput(EnvironmentOperationSchema),
  permissions: ['org.environments:read'],
  http: { method: 'GET', path: '/environment-operation' },
});

export const environmentOperationGet = registry.define({
  name: 'environment_operation.get',
  surface: 'org',
  kind: 'get',
  title: 'Get an environment operation',
  summary: 'Reads one operation with its steps, progress, warnings and result.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: EnvironmentOperationSchema,
  permissions: ['org.environments:read'],
  http: { method: 'GET', path: '/environment-operation/{id}' },
});
