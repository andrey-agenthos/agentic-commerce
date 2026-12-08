// F04 §9.4.3 and §5.17: developer settings and the manual storefront cache purge (F04.15).
// Handlers: apps/api/src/storefront.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const ORIGIN = z
  .string()
  .max(255)
  .regex(/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i);
const CIDR = z
  .string()
  .max(64)
  .regex(/^[0-9a-f:.]+(\/\d{1,3})?$/i);
const DOMAIN = z
  .string()
  .max(253)
  .regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i);

export const MCP_CONFIRMATION_POLICY_VALUES = [
  'destructive',
  'destructive_and_bulk',
  'all_writes',
] as const;

export const DeveloperSettingsSchema = z.object({
  default_api_version: z.string().nullable(),
  storefront_traffic_enabled: z.boolean(),
  admin_allowed_origins: z.array(z.string()),
  api_ip_allowlist: z.array(z.string()).nullable(),
  request_log_sample_rate: z.number(),
  request_log_debug_until: z.iso.datetime().nullable(),
  mcp_enabled: z.boolean(),
  mcp_default_toolsets: z.array(z.string()),
  mcp_confirmation_policy: z.enum(MCP_CONFIRMATION_POLICY_VALUES),
  mcp_allow_key_auth: z.boolean(),
  mcp_calls_per_minute: z.number().int().nullable(),
  app_install_allowed_domains: z.array(z.string()).nullable(),
  webhook_allow_http: z.boolean(),
  storefront_cache_enabled: z.boolean(),
  storefront_cache_ttl_seconds: z.number().int(),
  storefront_cache_swr_seconds: z.number().int(),
  developer_contact_emails: z.array(z.string()),
  version: z.number().int(),
  updated_at: z.iso.datetime().nullable(),
});
export type DeveloperSettings = z.infer<typeof DeveloperSettingsSchema>;

export const developerSettingsGet = registry.define({
  name: 'developer_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get developer settings',
  summary:
    'Reads the developer settings of the environment: storefront traffic and cache, CORS origins, request logging, MCP policy.',
  input: z.object({}),
  output: DeveloperSettingsSchema,
  permissions: ['developer_settings:read'],
  http: { path: '/developer-settings' },
});

export const developerSettingsUpdate = registry.define({
  name: 'developer_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update developer settings',
  summary:
    'Changes developer settings. `request_log_debug_until` is at most 24 h ahead; `webhook_allow_http` only outside production.',
  input: z.object({
    default_api_version: z.string().max(40).nullish(),
    storefront_traffic_enabled: z.boolean().optional(),
    admin_allowed_origins: z.array(ORIGIN).max(50).optional(),
    api_ip_allowlist: z.array(CIDR).max(100).nullish(),
    request_log_sample_rate: z.number().min(0).max(1).optional(),
    request_log_debug_until: z.iso.datetime().nullish(),
    mcp_enabled: z.boolean().optional(),
    mcp_default_toolsets: z.array(z.string().min(1).max(64)).max(30).optional(),
    mcp_confirmation_policy: z.enum(MCP_CONFIRMATION_POLICY_VALUES).optional(),
    mcp_allow_key_auth: z.boolean().optional(),
    mcp_calls_per_minute: z.number().int().min(1).max(10_000).nullish(),
    app_install_allowed_domains: z.array(DOMAIN).max(50).nullish(),
    webhook_allow_http: z.boolean().optional(),
    storefront_cache_enabled: z.boolean().optional(),
    storefront_cache_ttl_seconds: z.number().int().min(0).max(86_400).optional(),
    storefront_cache_swr_seconds: z.number().int().min(0).max(3_600).optional(),
    developer_contact_emails: z.array(z.email().max(254)).max(10).optional(),
  }),
  output: DeveloperSettingsSchema,
  permissions: ['developer_settings:write'],
  http: { method: 'PATCH', path: '/developer-settings' },
});

export const storefrontCachePurge = registry.define({
  name: 'storefront_cache.purge',
  surface: 'admin',
  kind: 'action',
  title: 'Purge the storefront cache',
  summary:
    'Purges cached Storefront API responses by surrogate tag (`prd_…`, `list:product:chn_…`), or all of the environment with `all: true`.',
  input: z
    .object({
      tags: z.array(z.string().min(1).max(64)).min(1).max(100).optional(),
      all: z.boolean().optional(),
    })
    .refine((value) => (value.all === true) !== (value.tags !== undefined), {
      error: 'Give either tags or all: true.',
      path: ['tags'],
    }),
  output: z.object({ purge_id: z.string(), tags_count: z.number().int() }),
  permissions: ['developer_settings:write'],
  http: { method: 'POST', path: '/storefront-cache/purge' },
  externalEffects: true,
  mcp: { dryRun: false },
});

export const developerSettingsUpdated = eventRegistry.define({
  type: 'developer_settings.updated',
  emitterModule: 'F04',
  subjectType: 'developer_settings',
  description: 'The developer settings of the environment changed.',
  data: DeveloperSettingsSchema,
  sample: {
    default_api_version: null,
    storefront_traffic_enabled: false,
    admin_allowed_origins: [],
    api_ip_allowlist: null,
    request_log_sample_rate: 0.01,
    request_log_debug_until: null,
    mcp_enabled: true,
    mcp_default_toolsets: ['essentials'],
    mcp_confirmation_policy: 'destructive_and_bulk',
    mcp_allow_key_auth: true,
    mcp_calls_per_minute: null,
    app_install_allowed_domains: null,
    webhook_allow_http: false,
    storefront_cache_enabled: true,
    storefront_cache_ttl_seconds: 300,
    storefront_cache_swr_seconds: 60,
    developer_contact_emails: [],
    version: 2,
    updated_at: '2026-12-08T10:00:00Z',
  },
  requiredPermission: 'developer_settings:read',
});
