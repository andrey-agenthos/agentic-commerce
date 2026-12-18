// F04 §8.3 and §9 operation table: environment API keys. Handlers: apps/api/src/api-keys.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const ApiKeyKindSchema = z.enum(['secret', 'publishable', 'restricted']);
export const ApiKeyStatusSchema = z.enum(['active', 'rolling_expiry', 'expired', 'revoked']);

const Origin = z.string().max(300);
const Cidr = z.string().min(1).max(64);

/** An environment key as the API returns it: never the secret, except `token` of a publishable key. */
export const ApiKeySchema = z.object({
  id: z.string(),
  kind: z.enum(['org_secret', 'secret', 'publishable', 'restricted']),
  mode: z.enum(['live', 'test']).nullable(),
  name: z.string(),
  description: z.string().nullable(),
  /** `sk_live_…` etc. Together with `token_hint` this is all that is shown of a secret. */
  token_prefix: z.string(),
  token_hint: z.string(),
  /** Publishable keys only (BR-F04-03). */
  token: z.string().nullable(),
  permissions: z.array(z.string()).nullable(),
  channel_ids: z.array(z.string()).nullable(),
  default_channel_id: z.string().nullable(),
  allowed_origins: z.array(z.string()).nullable(),
  ip_allowlist: z.array(z.string()).nullable(),
  /** BR-F04-10b: rate of the server bucket (secret and restricted keys); null = the plan rate. */
  server_rate_per_second: z.number().int().nullable(),
  api_version: z.string().nullable(),
  status: ApiKeyStatusSchema,
  expires_at: z.iso.datetime().nullable(),
  last_used_at: z.iso.datetime().nullable(),
  revoked_at: z.iso.datetime().nullable(),
  revoke_reason: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  created_by_id: z.string().nullable(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
});
export type ApiKey = z.infer<typeof ApiKeySchema>;

const Config = {
  description: z.string().max(500).optional(),
  channel_ids: z.array(z.string()).max(100).optional(),
  default_channel_id: z.string().optional(),
  allowed_origins: z.array(Origin).max(50).optional(),
  ip_allowlist: z.array(Cidr).max(50).optional(),
  /** Secret and restricted keys: their server bucket (BR-F04-10b); null goes back to the plan rate. */
  server_rate_per_second: z.number().int().min(1).max(10_000).nullable().optional(),
  api_version: z.string().max(40).optional(),
  expires_at: z.iso.datetime().optional(),
};

export const apiKeyList = registry.define({
  name: 'api_key.list',
  surface: 'admin',
  kind: 'list',
  title: 'List API keys',
  summary: 'Lists the API keys of the environment. Secrets are never returned.',
  input: listInput({
    kind: ApiKeyKindSchema.optional(),
    status: ApiKeyStatusSchema.optional(),
    mode: z.enum(['live', 'test']).optional(),
  }),
  output: listOutput(ApiKeySchema),
  permissions: ['api_keys:read'],
});

export const apiKeyGet = registry.define({
  name: 'api_key.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an API key',
  summary: 'Reads one API key: prefix and last four characters, never the secret.',
  input: z.object({ id: z.string() }),
  output: ApiKeySchema,
  permissions: ['api_keys:read'],
});

export const apiKeyCreate = registry.define({
  name: 'api_key.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an API key',
  summary:
    'Creates a secret, publishable or restricted key. The token is returned once in `secret` (publishable keys: `token`, always readable). Holding api_keys:write is not enough to mint a secret key, and a restricted key cannot hold more than the caller.',
  input: z.object({
    kind: ApiKeyKindSchema,
    name: z.string().min(1).max(100),
    permissions: z.array(z.string()).max(500).optional(),
    ...Config,
  }),
  output: ApiKeySchema.extend({ secret: z.string().nullable() }),
  permissions: ['api_keys:write'],
});

export const apiKeyUpdate = registry.define({
  name: 'api_key.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an API key',
  summary:
    'Changes the configuration of an active key. The kind, mode and token never change. `permissions` applies to restricted keys and cannot exceed the caller.',
  input: z.object({
    id: z.string(),
    expected_version: ExpectedVersionSchema.optional(),
    name: z.string().min(1).max(100).optional(),
    permissions: z.array(z.string()).max(500).optional(),
    ...Config,
  }),
  output: ApiKeySchema,
  permissions: ['api_keys:write'],
  supportsExpectedVersion: true,
});

export const apiKeyRevoke = registry.define({
  name: 'api_key.revoke',
  surface: 'admin',
  kind: 'action',
  title: 'Revoke an API key',
  summary: 'Revokes a key immediately. It stops working at once and cannot be restored.',
  input: z.object({ id: z.string(), reason: z.enum(['manual', 'leaked']).default('manual') }),
  output: ApiKeySchema,
  permissions: ['api_keys:revoke'],
  destructive: true,
});

export const ApiKeyRotationOverlapSchema = z.enum(['0', 'PT1H', 'PT24H', 'P3D', 'P7D']);

export const apiKeyRotate = registry.define({
  name: 'api_key.rotate',
  surface: 'admin',
  kind: 'action',
  title: 'Rotate an API key',
  summary:
    'Creates a replacement key with the same configuration and keeps the old one working for `overlap` (0, PT1H, PT24H default, P3D or P7D); 0 revokes it at once. The new secret is returned once. A key already rolling over cannot be rotated again.',
  input: z.object({ id: z.string(), overlap: ApiKeyRotationOverlapSchema.default('PT24H') }),
  output: z.object({
    new_key: ApiKeySchema.extend({ secret: z.string().nullable() }),
    old_key: ApiKeySchema,
  }),
  permissions: ['api_keys:write'],
});
