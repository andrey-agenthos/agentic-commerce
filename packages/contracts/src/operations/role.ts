// F02 §9.3 roles and permissions (slice F02.3, read side). Handlers: apps/api/src/roles.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const PermissionSchema = z.object({
  code: z.string(),
  resource: z.string(),
  action: z.string(),
  scope: z.enum(['org', 'environment']),
  module: z.string(),
  group_key: z.string(),
  name: z.string(),
  description: z.string(),
  implies: z.array(z.string()),
  is_sensitive: z.boolean(),
  is_channel_scoped: z.boolean(),
  requires_entitlement: z.string().nullable(),
  is_grantable_to_users: z.boolean(),
  /** False when the organization's plan lacks `requires_entitlement`. */
  available: z.boolean(),
  sort: z.number().int(),
});
export type Permission = z.infer<typeof PermissionSchema>;

export const RoleSchema = z.object({
  id: z.string(),
  level: z.enum(['org', 'store']),
  key: z.string().nullable(),
  is_system: z.boolean(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  has_super_access: z.boolean(),
  system_version: z.number().int().nullable(),
  assignment_count: z.number().int(),
  /** Codes as selected; implied codes are expanded at resolution time. */
  permission_codes: z.array(z.string()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
});
export type Role = z.infer<typeof RoleSchema>;

export const permissionList = registry.define({
  name: 'permission.list',
  surface: 'org',
  kind: 'list',
  title: 'List permissions',
  summary:
    'The permission catalog, filtered by scope, module or group, with availability for the plan.',
  input: z.object({
    scope: z.enum(['org', 'environment']).optional(),
    module: z.string().optional(),
    group_key: z.string().optional(),
  }),
  output: z.object({ items: z.array(PermissionSchema) }),
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/permission' },
});

export const roleList = registry.define({
  name: 'role.list',
  surface: 'org',
  kind: 'list',
  title: 'List roles',
  summary: 'System and custom roles of the organization with their permission codes.',
  input: listInput({
    level: z.enum(['org', 'store']).optional(),
    is_system: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
  }),
  output: listOutput(RoleSchema),
  permissions: ['org.roles:read'],
  http: { method: 'GET', path: '/role' },
});

export const roleGet = registry.define({
  name: 'role.get',
  surface: 'org',
  kind: 'get',
  title: 'Get a role',
  summary: 'One role with its permission codes.',
  input: z.object({ id: z.string() }),
  output: RoleSchema,
  permissions: ['org.roles:read'],
  http: { method: 'GET', path: '/role/{id}' },
});

// --- custom roles (F02.7) -----------------------------------------------------------------

const RoleName = z.string().trim().min(2).max(64);
const RoleColor = z.string().regex(/^#[0-9a-f]{6}$/);
const CodeList = z.array(z.string().min(3).max(100)).min(1).max(500);

export const roleCreate = registry.define({
  name: 'role.create',
  surface: 'org',
  kind: 'create',
  title: 'Create a custom role',
  summary:
    'Creates a custom role of the organization. The caller must hold every selected code themselves.',
  input: z.object({
    level: z.enum(['org', 'store']),
    name: RoleName,
    description: z.string().trim().max(500).optional(),
    color: RoleColor.optional(),
    permission_codes: CodeList,
  }),
  output: RoleSchema,
  permissions: ['org.roles:write'],
  http: { method: 'POST', path: '/role' },
});

export const roleDuplicate = registry.define({
  name: 'role.duplicate',
  surface: 'org',
  kind: 'action',
  title: 'Duplicate a role',
  summary: 'Copies a role, a system role included, into a custom role.',
  input: z.object({ id: z.string().min(1).max(64), name: RoleName }),
  output: RoleSchema,
  permissions: ['org.roles:write'],
  http: { method: 'POST', path: '/role/{id}/duplicate' },
});

export const roleUpdate = registry.define({
  name: 'role.update',
  surface: 'org',
  kind: 'update',
  title: 'Update a custom role',
  summary: 'Changes the name, description, colour or permission codes of a custom role.',
  input: z.object({
    id: z.string().min(1).max(64),
    name: RoleName.optional(),
    description: z.string().trim().max(500).nullable().optional(),
    color: RoleColor.nullable().optional(),
    permission_codes: CodeList.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: RoleSchema.extend({ affected_members: z.number().int() }),
  permissions: ['org.roles:write'],
  stepUp: true,
  supportsExpectedVersion: true,
});

export const roleDelete = registry.define({
  name: 'role.delete',
  surface: 'org',
  kind: 'delete',
  title: 'Delete a custom role',
  summary:
    'Deletes a custom role. Members holding it must be moved to `reassign_to_role_id` of the same level.',
  input: z.object({
    id: z.string().min(1).max(64),
    reassign_to_role_id: z.string().min(1).max(64).optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['org.roles:write'],
  destructive: true,
});
