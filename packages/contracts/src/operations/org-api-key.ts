// F04 §9.4.2 (F04.4): organization API keys and personal access tokens. Handlers: apps/api/src/api-keys.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { ApiKeyRotationOverlapSchema, ApiKeyStatusSchema } from './api-key.js';
import { registry } from './registry.js';

const Cidr = z.string().min(1).max(64);

/** An organization key as the API returns it: never the secret. Ids are `key_…`, like environment keys. */
export const OrgApiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  token_prefix: z.string(),
  token_hint: z.string(),
  /** Organization permission codes the key holds on the organization surface. */
  permissions: z.array(z.string()),
  /** Environments the key may act in with `X-Environment`; empty = none. */
  environment_ids: z.array(z.string()),
  /** Environment permission codes the key holds inside `environment_ids`. */
  env_permissions: z.array(z.string()),
  ip_allowlist: z.array(z.string()).nullable(),
  status: ApiKeyStatusSchema,
  expires_at: z.iso.datetime().nullable(),
  last_used_at: z.iso.datetime().nullable(),
  revoked_at: z.iso.datetime().nullable(),
  revoke_reason: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  created_by_id: z.string().nullable(),
  version: z.number().int(),
});
export type OrgApiKey = z.infer<typeof OrgApiKeySchema>;

const OrgKeyConfig = {
  description: z.string().max(500).optional(),
  environment_ids: z.array(z.string()).max(100).optional(),
  env_permissions: z.array(z.string()).max(500).optional(),
  ip_allowlist: z.array(Cidr).max(50).optional(),
  expires_at: z.iso.datetime().optional(),
};

export const orgApiKeyList = registry.define({
  name: 'org_api_key.list',
  surface: 'org',
  kind: 'list',
  title: 'List organization API keys',
  summary: 'Lists the organization-level API keys. Secrets are never returned.',
  input: listInput({ status: ApiKeyStatusSchema.optional() }),
  output: listOutput(OrgApiKeySchema),
  permissions: ['org.api_keys:read'],
  http: { method: 'GET', path: '/api-key' },
});

export const orgApiKeyGet = registry.define({
  name: 'org_api_key.get',
  surface: 'org',
  kind: 'get',
  title: 'Get an organization API key',
  summary: 'Reads one organization key: prefix and last four characters, never the secret.',
  input: z.object({ id: z.string() }),
  output: OrgApiKeySchema,
  permissions: ['org.api_keys:read'],
  http: { method: 'GET', path: '/api-key/{id}' },
});

export const orgApiKeyCreate = registry.define({
  name: 'org_api_key.create',
  surface: 'org',
  kind: 'create',
  title: 'Create an organization API key',
  summary:
    'Creates an `osk_` key for the organization surface. It can act inside an environment only when `environment_ids` and `env_permissions` grant it, and then only with `X-Environment`. The caller cannot grant more than they hold. The token is returned once in `secret`.',
  input: z.object({
    name: z.string().min(1).max(100),
    permissions: z.array(z.string()).min(1).max(500),
    ...OrgKeyConfig,
  }),
  output: OrgApiKeySchema.extend({ secret: z.string() }),
  permissions: ['org.api_keys:write'],
  stepUp: true,
  http: { method: 'POST', path: '/api-key' },
});

export const orgApiKeyUpdate = registry.define({
  name: 'org_api_key.update',
  surface: 'org',
  kind: 'update',
  title: 'Update an organization API key',
  summary:
    'Changes the configuration of an active organization key. The token never changes. Permissions cannot exceed the caller.',
  input: z.object({
    id: z.string(),
    expected_version: ExpectedVersionSchema.optional(),
    name: z.string().min(1).max(100).optional(),
    permissions: z.array(z.string()).min(1).max(500).optional(),
    ...OrgKeyConfig,
  }),
  output: OrgApiKeySchema,
  permissions: ['org.api_keys:write'],
  supportsExpectedVersion: true,
  http: { method: 'PATCH', path: '/api-key/{id}' },
});

export const orgApiKeyRotate = registry.define({
  name: 'org_api_key.rotate',
  surface: 'org',
  kind: 'action',
  title: 'Rotate an organization API key',
  summary:
    'Creates a replacement key with the same configuration and keeps the old one working for `overlap` (0, PT1H, PT24H default, P3D or P7D). The new secret is returned once.',
  input: z.object({ id: z.string(), overlap: ApiKeyRotationOverlapSchema.default('PT24H') }),
  output: z.object({
    new_key: OrgApiKeySchema.extend({ secret: z.string() }),
    old_key: OrgApiKeySchema,
  }),
  permissions: ['org.api_keys:write'],
  stepUp: true,
  http: { method: 'POST', path: '/api-key/{id}/rotate' },
});

export const orgApiKeyRevoke = registry.define({
  name: 'org_api_key.revoke',
  surface: 'org',
  kind: 'action',
  title: 'Revoke an organization API key',
  summary: 'Revokes an organization key immediately. It cannot be restored.',
  input: z.object({ id: z.string(), reason: z.enum(['manual', 'leaked']).default('manual') }),
  output: OrgApiKeySchema,
  // The F02 catalog names the code `org.api_keys:delete`; the spec text says `revoke`.
  permissions: ['org.api_keys:delete'],
  destructive: true,
  http: { method: 'POST', path: '/api-key/{id}/revoke' },
});

// ---- Personal access tokens ----

export const PatPurposeSchema = z.enum(['cli', 'mcp', 'ci', 'other']);
export const PatStatusSchema = z.enum(['active', 'expired', 'revoked']);

export const PersonalAccessTokenSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  purpose: PatPurposeSchema,
  token_prefix: z.string(),
  token_hint: z.string(),
  /** Null = every organization the user belongs to. */
  organization_ids: z.array(z.string()).nullable(),
  /** Null = every environment the user's roles reach. */
  environment_ids: z.array(z.string()).nullable(),
  /** Narrowing ceiling; null = everything the user holds. */
  permissions: z.array(z.string()).nullable(),
  read_only: z.boolean(),
  status: PatStatusSchema,
  expires_at: z.iso.datetime(),
  last_used_at: z.iso.datetime().nullable(),
  revoked_at: z.iso.datetime().nullable(),
  revoke_reason: z.string().nullable(),
  created_at: z.iso.datetime(),
});
export type PersonalAccessToken = z.infer<typeof PersonalAccessTokenSchema>;

export const personalAccessTokenList = registry.define({
  name: 'personal_access_token.list',
  surface: 'org',
  kind: 'list',
  title: 'List my personal access tokens',
  summary: 'The signed-in user’s own tokens. Secrets are never returned.',
  input: listInput({ status: PatStatusSchema.optional() }),
  output: listOutput(PersonalAccessTokenSchema),
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/personal-access-token' },
});

export const personalAccessTokenCreate = registry.define({
  name: 'personal_access_token.create',
  surface: 'org',
  kind: 'create',
  title: 'Create a personal access token',
  summary:
    'Creates a `upt_` token for the CLI or an MCP client. It acts as the user, limited to what the user holds when it is used, to the listed organizations and environments and to `permissions`; `read_only` allows reads only. It expires after `expires_in_days` (default 90, at most 365). The token is returned once in `secret`. A user holds at most 25 active tokens.',
  input: z.object({
    name: z.string().min(1).max(100),
    purpose: PatPurposeSchema.default('other'),
    expires_in_days: z.number().int().min(1).max(365).default(90),
    organization_ids: z.array(z.string()).min(1).max(50).optional(),
    environment_ids: z.array(z.string()).min(1).max(200).optional(),
    permissions: z.array(z.string()).min(1).max(500).optional(),
    read_only: z.boolean().default(false),
  }),
  output: PersonalAccessTokenSchema.extend({ secret: z.string() }),
  permissions: [],
  access: 'authenticated',
  stepUp: true,
  http: { method: 'POST', path: '/personal-access-token' },
});

export const personalAccessTokenRevoke = registry.define({
  name: 'personal_access_token.revoke',
  surface: 'org',
  kind: 'action',
  title: 'Revoke a personal access token',
  summary:
    'Revokes a token at once. The owner may revoke their own; a member with org.members:write may revoke a member’s token that is limited to this organization.',
  input: z.object({ id: z.string() }),
  output: PersonalAccessTokenSchema,
  permissions: [],
  access: 'authenticated',
  destructive: true,
  http: { method: 'POST', path: '/personal-access-token/{id}/revoke' },
});

export const personalAccessTokenListForOrg = registry.define({
  name: 'personal_access_token.list_for_org',
  surface: 'org',
  kind: 'list',
  title: 'List the organization’s personal access tokens',
  summary:
    'Metadata of the tokens members hold that can act in this organization (no secrets), so an admin can review and revoke them.',
  input: listInput({ user_id: z.string().optional(), status: PatStatusSchema.optional() }),
  output: listOutput(PersonalAccessTokenSchema),
  permissions: ['org.api_keys:read'],
  http: { method: 'GET', path: '/personal-access-token/by-organization' },
});
