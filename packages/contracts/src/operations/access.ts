// F02 §9.3 access introspection (slice F02.4). Handlers: apps/api/src/access.
import { z } from 'zod';
import { registry } from './registry.js';

/** `"all"`, or the public ids (`chn_…`) of the channels the permission is restricted to. */
export const ChannelScopeSchema = z.union([z.literal('all'), z.array(z.string())]);
export type ChannelScopeOutput = z.infer<typeof ChannelScopeSchema>;

const ContextInput = z.object({
  store_id: z.string().optional(),
  environment_id: z.string().optional(),
});

export const accessMyPermissions = registry.define({
  name: 'access.my_permissions',
  surface: 'org',
  kind: 'get',
  title: 'My permissions',
  summary:
    'The effective permission codes of the caller in the organization, optionally for one store or environment.',
  input: ContextInput,
  output: z.object({
    codes: z.array(z.object({ code: z.string(), channels: ChannelScopeSchema })),
    super_access: z.boolean(),
    org_role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }).nullable(),
    is_owner: z.boolean(),
  }),
  // Every member holds `dashboard:read` (F02 11.2.3): it only asks for a valid organization context.
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/access/my-permissions' },
});

export const accessCheck = registry.define({
  name: 'access.check',
  surface: 'org',
  kind: 'read_action',
  title: 'Check permissions',
  summary: 'Tells whether the caller holds each of up to 50 permission codes, per channel.',
  input: ContextInput.extend({
    checks: z
      .array(z.object({ code: z.string(), channel_id: z.string().optional() }))
      .min(1)
      .max(50),
  }),
  output: z.object({
    items: z.array(
      z.object({
        code: z.string(),
        allowed: z.boolean(),
        reason: z.enum(['not_granted', 'channel_restricted', 'unknown_code']).optional(),
      }),
    ),
  }),
  permissions: ['dashboard:read'],
  http: { method: 'POST', path: '/access/check' },
});

export const accessExplain = registry.define({
  name: 'access.explain',
  surface: 'org',
  kind: 'get',
  title: 'Explain a permission',
  summary: 'Which assignments of a member give (or do not give) a permission in an environment.',
  input: z.object({ member_id: z.string(), environment_id: z.string(), code: z.string() }),
  output: z.object({
    allowed: z.boolean(),
    via: z.array(
      z.object({
        assignment_id: z.string(),
        role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }),
        scope: z.enum(['organization', 'store', 'environment']),
        channels: ChannelScopeSchema,
      }),
    ),
  }),
  permissions: ['org.members:read', 'org.roles:read'],
  http: { method: 'GET', path: '/access/explain' },
});
