// F27 §9.1 storefront clients and definition push, §10.1 events (slice F27.2). The layout
// operations (`storefront_layout.*`) join this file with F27.3–F27.6. Handlers: apps/api/src/layouts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Key = z.string().regex(/^[a-z][a-z0-9_-]{1,47}$/);
const ChannelId = z.string().min(1).max(100);

export const StorefrontClientSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  /** Public channel ids (`chn_…`); empty = all channels. */
  channel_ids: z.array(z.string()),
  preview_url_template: z.string().nullable(),
  /** The active definition version, null until the first push. */
  active_definition_version: z
    .object({
      id: z.string(),
      number: z.number().int(),
      definitions_hash: z.string(),
      sdk_name: z.string(),
      sdk_version: z.string(),
      pushed_at: z.iso.datetime(),
    })
    .nullable(),
  last_pushed_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type StorefrontClient = z.infer<typeof StorefrontClientSchema>;

const TargetSchema = z.object({
  type: z.string(),
  id: z.string().nullish(),
  key: z.string().nullish(),
});

/** §8.6 report. */
export const CompatibilityReportSchema = z.object({
  from_version: z.number().int().nullable(),
  to_version: z.number().int().nullable(),
  changes: z.array(
    z.object({
      kind: z.string(),
      path: z.string(),
      class: z.enum(['non_breaking', 'warning', 'breaking']),
    }),
  ),
  affected: z.array(
    z.object({
      layout_id: z.string(),
      target: TargetSchema,
      channel_id: z.string().nullable(),
      reasons: z.array(
        z.object({
          code: z.string(),
          path: z.string(),
          message_key: z.string(),
          params: z.record(z.string(), z.unknown()),
        }),
      ),
    }),
  ),
  counts: z.object({
    changes: z.number().int(),
    non_breaking: z.number().int(),
    warnings: z.number().int(),
    breaking: z.number().int(),
    affected_layouts: z.number().int(),
  }),
});
export type CompatibilityReportOutput = z.infer<typeof CompatibilityReportSchema>;

export const LayoutDefinitionVersionSummarySchema = z.object({
  id: z.string(),
  client_key: z.string(),
  number: z.number().int(),
  definitions_hash: z.string(),
  sdk_name: z.string(),
  sdk_version: z.string(),
  source: z.record(z.string(), z.unknown()),
  applied_with_breaking: z.boolean(),
  is_active: z.boolean(),
  report: CompatibilityReportSchema,
  created_at: z.iso.datetime(),
  created_by: z.object({ type: z.string().nullable(), id: z.string().nullable() }),
});
export type LayoutDefinitionVersionSummary = z.infer<typeof LayoutDefinitionVersionSummarySchema>;

export const LayoutDefinitionVersionSchema = LayoutDefinitionVersionSummarySchema.extend({
  definitions: z.record(z.string(), z.unknown()),
});

export const storefrontClientList = registry.define({
  name: 'storefront_client.list',
  surface: 'admin',
  kind: 'list',
  title: 'List storefront clients',
  summary:
    'Lists the rendering clients (storefronts, apps) of the environment with their active definition version. Sort by `key`, `name`, `created_at`.',
  input: listInput(),
  output: listOutput(StorefrontClientSchema),
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/storefront-client' },
});

export const storefrontClientGet = registry.define({
  name: 'storefront_client.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a storefront client',
  summary: 'One storefront client by id (`sfc_…`) or key.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/storefront-client/{id}' },
});

export const storefrontClientCreate = registry.define({
  name: 'storefront_client.create',
  surface: 'admin',
  kind: 'create',
  title: 'Register a storefront client',
  summary:
    'Registers a rendering client (a Next.js site, a mobile app) that pushes layout definitions from CI. `channel_ids` limits the channels it serves; empty means all.',
  input: z.object({
    key: Key,
    name: z.string().min(1).max(128),
    channel_ids: z.array(ChannelId).max(100).optional(),
    preview_url_template: z.string().max(2048).nullish(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:write'],
  http: { path: '/storefront-client' },
});

export const storefrontClientUpdate = registry.define({
  name: 'storefront_client.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a storefront client',
  summary:
    'Changes the name, served channels or preview URL template of a client. The key never changes. Removing a channel that layouts use needs `confirm`.',
  input: z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(128).optional(),
    channel_ids: z.array(ChannelId).max(100).optional(),
    preview_url_template: z.string().max(2048).nullish(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    confirm: z.boolean().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:write'],
  http: { path: '/storefront-client/{id}' },
});

export const storefrontClientDelete = registry.define({
  name: 'storefront_client.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a storefront client',
  summary:
    'Deletes a client with its definition versions and layouts. Without `confirm: true` the call fails with `CONFIRMATION_REQUIRED` and the number of layouts that would go. Needs step-up in production.',
  input: z.object({ id: z.string().min(1).max(100), confirm: z.boolean().optional() }),
  output: z.object({ id: z.string(), deleted_layouts: z.number().int() }),
  permissions: ['layout_definitions:write'],
  destructive: true,
  http: { path: '/storefront-client/{id}' },
});

export const layoutDefinitionPush = registry.define({
  name: 'layout_definition.push',
  surface: 'admin',
  kind: 'action',
  title: 'Push layout definitions',
  summary:
    'Validates a definition set (blocks, sections, templates; F27 §8.1), compares it with the client’s active version and stores it as the next version. Idempotent: the same set again returns `unchanged: true`. A breaking change that affects layouts is rejected with `LAYOUT_DEFINITIONS_BREAKING` unless `allow_breaking`; `dry_run` returns the report without applying. Definitions come from CI, so this tool is not in the `essentials` toolset.',
  input: z.object({
    client_key: Key,
    definitions: z.record(z.string(), z.unknown()),
    sdk_name: z.string().min(1).max(64),
    sdk_version: z.string().min(1).max(64),
    source: z
      .object({
        git_sha: z.string().max(64).optional(),
        branch: z.string().max(200).optional(),
        ci_run_url: z.string().max(1000).optional(),
      })
      .optional(),
    dry_run: z.boolean().optional(),
    allow_breaking: z.boolean().optional(),
  }),
  output: z.object({
    /** The stored version; null for a dry run (and for a rejected one, which throws). */
    version: z.object({ id: z.string(), number: z.number().int() }).nullable(),
    unchanged: z.boolean(),
    dry_run: z.boolean(),
    report: CompatibilityReportSchema,
  }),
  permissions: ['layout_definitions:write'],
  http: { path: '/layout-definition/push' },
  idempotent: true,
});

export const layoutDefinitionList = registry.define({
  name: 'layout_definition.list',
  surface: 'admin',
  kind: 'list',
  title: 'List definition versions',
  summary:
    'The pushed definition versions of a client, newest first, with their compatibility reports (no definitions; use `layout_definition.get`).',
  input: listInput({ client_key: Key }),
  output: listOutput(LayoutDefinitionVersionSummarySchema),
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/layout-definition' },
});

export const layoutDefinitionGet = registry.define({
  name: 'layout_definition.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a definition version',
  summary: 'One definition version (`ldv_…`) with its full definitions and report.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: LayoutDefinitionVersionSchema,
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/layout-definition/{id}' },
});

// ---- events (§10.1) ----

const EVENT = {
  emitterModule: 'F27',
  subjectType: 'storefront_client',
  requiredPermission: 'layout_definitions:read',
};

const CLIENT_SAMPLE = {
  id: 'sfc_0000000000000000000001',
  key: 'web',
  name: 'Web storefront',
  channel_ids: [],
  preview_url_template: 'https://shop.example.com/api/draft?token={token}&path={path}',
  active_definition_version: null,
  last_pushed_at: null,
  version: 1,
  metadata: {},
  created_at: '2026-12-07T09:00:00.000Z',
  updated_at: '2026-12-07T09:00:00.000Z',
};

export const storefrontClientCreated = eventRegistry.define({
  type: 'storefront_client.created',
  ...EVENT,
  description: 'A storefront client was registered.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const storefrontClientUpdated = eventRegistry.define({
  type: 'storefront_client.updated',
  ...EVENT,
  description: 'A storefront client changed. `changes` carries `{ field: [old, new] }`.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const storefrontClientDeleted = eventRegistry.define({
  type: 'storefront_client.deleted',
  ...EVENT,
  description: 'A storefront client was deleted with its definition versions and layouts.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const layoutDefinitionPushed = eventRegistry.define({
  type: 'layout_definition.pushed',
  ...EVENT,
  description:
    'A definition set was applied as a new version. Dry runs and unchanged pushes do not emit it.',
  data: z.object({
    client_key: z.string(),
    version_number: z.number().int(),
    version_id: z.string(),
    applied_with_breaking: z.boolean(),
    counts: CompatibilityReportSchema.shape.counts,
  }),
  sample: {
    client_key: 'web',
    version_number: 2,
    version_id: 'ldv_0000000000000000000002',
    applied_with_breaking: false,
    counts: { changes: 3, non_breaking: 3, warnings: 0, breaking: 0, affected_layouts: 0 },
  },
});

export const storefrontLayoutAttentionChanged = eventRegistry.define({
  type: 'storefront_layout.attention_changed',
  ...EVENT,
  subjectType: 'storefront_layout',
  requiredPermission: 'layouts:read',
  description:
    'A push or an edit changed whether a layout needs attention (its draft no longer fits the active definitions). The published revision keeps being served.',
  data: z.object({
    layout_id: z.string(),
    state: z.enum(['ok', 'needs_attention']),
    reasons: z.array(
      z.object({
        code: z.string(),
        path: z.string(),
        message_key: z.string(),
        params: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
  sample: {
    layout_id: 'lay_0000000000000000000001',
    state: 'needs_attention' as const,
    reasons: [
      {
        code: 'SECTION_TYPE_REMOVED',
        path: 'zones.top[0]',
        message_key: 'layouts.attention.SECTION_TYPE_REMOVED',
        params: { type: 'hero' },
      },
    ],
  },
});
