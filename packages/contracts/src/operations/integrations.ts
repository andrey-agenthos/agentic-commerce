// F24 §9.1 (slices F24.1, F24.2, F24.4): catalog, connections and credentials, logs.
// Handlers: apps/api/src/integrations.
import { z } from 'zod';
import {
  AdapterErrorSchema,
  CONNECTION_MODES,
  CONNECTION_STATUSES,
  DISABLED_REASONS,
  HEALTH_STATUSES,
  INTEGRATION_AUTH_TYPES,
  INTEGRATION_LOG_KINDS,
  INTEGRATION_LOG_LEVELS,
  INTEGRATION_PRIORITIES,
  INTEGRATION_PROVIDER_TYPES,
  INTEGRATION_RELEASE_STAGES,
  INTEGRATION_TEST_MODE_STRATEGIES,
  IntegrationCategorySchema,
  InboundWebhookDefinitionSchema,
  MappingTypeDefinitionSchema,
  StreamDefinitionSchema,
} from '../integrations.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const JsonObject = z.record(z.string(), z.unknown());
const Timestamp = z.iso.datetime();

// ---------------------------------------------------------------------------------------------
// Definitions (F24.1)

export const IntegrationDefinitionSummarySchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  vendor: z.string(),
  category: IntegrationCategorySchema,
  secondary_categories: z.array(IntegrationCategorySchema),
  provider_type: z.enum(INTEGRATION_PROVIDER_TYPES),
  short_description: z.string(),
  logo_url: z.string(),
  regions: z.array(z.string()),
  supported_countries: z.array(z.string()).nullable(),
  supported_currencies: z.array(z.string()).nullable(),
  capabilities: z.array(z.string()),
  auth_type: z.enum(INTEGRATION_AUTH_TYPES),
  supports_test_mode: z.boolean(),
  allow_multiple_connections: z.boolean(),
  is_channel_scoped: z.boolean(),
  required_entitlement: z.string().nullable(),
  release_stage: z.enum(INTEGRATION_RELEASE_STAGES),
  catalog_priority: z.enum(INTEGRATION_PRIORITIES).nullable(),
  definition_version: z.string(),
  /** Non-deleted connections of this definition in the environment. */
  installed_count: z.number().int(),
  /** The plan includes `required_entitlement` (always true while F03 is not built). */
  entitled: z.boolean(),
});
export type IntegrationDefinitionSummary = z.infer<typeof IntegrationDefinitionSummarySchema>;

export const IntegrationDefinitionSchema = IntegrationDefinitionSummarySchema.extend({
  description: z.string(),
  website_url: z.string().nullable(),
  docs_url: z.string().nullable(),
  support_url: z.string().nullable(),
  pricing_url: z.string().nullable(),
  app_identifier: z.string().nullable(),
  auth_config: JsonObject,
  credentials_schema: JsonObject,
  settings_schema: JsonObject,
  streams: z.array(StreamDefinitionSchema),
  mapping_types: z.array(MappingTypeDefinitionSchema),
  inbound_webhook: InboundWebhookDefinitionSchema.nullable(),
  health_check: z.object({ interval_seconds: z.number().int(), method: z.string() }),
  rate_limit: z
    .object({ requests_per_second: z.number(), burst: z.number().int(), per: z.string() })
    .nullable(),
  test_mode_strategy: z.enum(INTEGRATION_TEST_MODE_STRATEGIES),
});
export type IntegrationDefinition = z.infer<typeof IntegrationDefinitionSchema>;

export const integrationDefinitionList = registry.define({
  name: 'integration_definition.list',
  surface: 'admin',
  kind: 'list',
  title: 'List the integration catalog',
  summary:
    'Connectors of the catalog, filtered by category, region, capability, provider type and release stage.',
  input: listInput({
    category: IntegrationCategorySchema.optional(),
    region: z.string().min(2).max(10).optional(),
    capability: z.string().min(1).max(100).optional(),
    provider_type: z.enum(INTEGRATION_PROVIDER_TYPES).optional(),
    release_stage: z.enum(INTEGRATION_RELEASE_STAGES).optional(),
    include_unlisted: z.coerce.boolean().optional(),
  }),
  output: listOutput(IntegrationDefinitionSummarySchema),
  permissions: ['integrations:read'],
  http: { method: 'GET', path: '/integration-definition' },
});

export const integrationDefinitionGet = registry.define({
  name: 'integration_definition.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an integration definition',
  summary: 'One catalog entry with its schemas, streams, mapping types and capabilities.',
  input: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/) }),
  output: IntegrationDefinitionSchema,
  permissions: ['integrations:read'],
  http: { method: 'GET', path: '/integration-definition/{key}' },
});

// ---------------------------------------------------------------------------------------------
// Connections (F24.2)

const ConnectionRef = z.object({
  module: z.string(),
  type: z.string(),
  id: z.string(),
  name: z.string(),
});

export const IntegrationConnectionSchema = z.object({
  id: z.string(),
  definition_key: z.string(),
  definition_version: z.string(),
  name: z.string(),
  category: IntegrationCategorySchema,
  status: z.enum(CONNECTION_STATUSES),
  status_reason: z.string().nullable(),
  mode: z.enum(CONNECTION_MODES),
  channel_ids: z.array(z.string()).nullable(),
  app_id: z.string().nullable(),
  /** Never the secret: the last 4 characters of secret fields, non-secret fields in full. */
  credentials_hint: JsonObject,
  credentials_updated_at: Timestamp.nullable(),
  credentials_expire_at: Timestamp.nullable(),
  external_account: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  settings: JsonObject,
  enabled_capabilities: z.array(z.string()).nullable(),
  health: z.object({
    status: z.enum(HEALTH_STATUSES),
    message: z.string().nullable(),
    checked_at: Timestamp.nullable(),
  }),
  last_success_at: Timestamp.nullable(),
  last_error: z
    .object({
      code: z.string(),
      message: z.string(),
      method: z.string().nullable(),
      at: Timestamp,
      provider_code: z.string().nullable(),
    })
    .nullable(),
  disabled_reason: z.enum(DISABLED_REASONS).nullable(),
  connected_at: Timestamp.nullable(),
  alert_muted_until: Timestamp.nullable(),
  debug_logging_until: Timestamp.nullable(),
  /** Host-module rows that use the connection (BR-F24-07); empty until the host modules register. */
  used_by: z.array(ConnectionRef),
  deleted_at: Timestamp.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type IntegrationConnection = z.infer<typeof IntegrationConnectionSchema>;

export const TestResultSchema = z.object({
  ok: z.boolean(),
  account: z.object({ id: z.string(), name: z.string() }).nullable(),
  warnings: z.array(z.string()),
  latency_ms: z.number().int(),
  error: AdapterErrorSchema.nullable(),
});
export type IntegrationTestResult = z.infer<typeof TestResultSchema>;

const ConnectionWithTest = IntegrationConnectionSchema.extend({
  test_result: TestResultSchema.nullable(),
});

const CertificateInput = z.object({
  format: z.enum(['pem', 'pkcs12']),
  data_base64: z.string().min(1).max(2_000_000),
  passphrase: z.string().max(500).optional(),
});

const ConnectionId = z.string().min(1).max(100);

export const integrationConnectionList = registry.define({
  name: 'integration_connection.list',
  surface: 'admin',
  kind: 'list',
  title: 'List integration connections',
  summary: 'Connections of the environment with status, health and the last error.',
  input: listInput({
    category: IntegrationCategorySchema.optional(),
    definition_key: z.string().max(64).optional(),
    status: z.enum(CONNECTION_STATUSES).optional(),
    health_status: z.enum(HEALTH_STATUSES).optional(),
    channel_id: z.string().max(100).optional(),
    include_deleted: z.coerce.boolean().optional(),
  }),
  output: listOutput(IntegrationConnectionSchema),
  permissions: ['integrations:read'],
  http: { method: 'GET', path: '/integration-connection' },
});

export const integrationConnectionGet = registry.define({
  name: 'integration_connection.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an integration connection',
  summary: 'One connection: hints only, never a secret.',
  input: z.object({ id: ConnectionId }),
  output: IntegrationConnectionSchema,
  permissions: ['integrations:read'],
  http: { method: 'GET', path: '/integration-connection/{id}' },
});

export const integrationConnectionCreate = registry.define({
  name: 'integration_connection.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an integration connection',
  summary:
    'Creates a draft connection. With `credentials` the provider is tested at once and the connection becomes `active` or stays `draft` with the adapter error in `test_result`.',
  input: z.object({
    definition_key: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
    name: z.string().min(1).max(100),
    mode: z.enum(CONNECTION_MODES).optional(),
    channel_ids: z.array(z.string().max(100)).max(100).nullable().optional(),
    settings: JsonObject.optional(),
    credentials: z.record(z.string(), z.unknown()).optional(),
    certificate: CertificateInput.optional(),
    app_id: z.string().max(100).optional(),
  }),
  output: ConnectionWithTest,
  permissions: ['integrations:write'],
  externalEffects: true,
  http: { method: 'POST', path: '/integration-connection' },
});

export const integrationConnectionUpdate = registry.define({
  name: 'integration_connection.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an integration connection',
  summary: 'Renames the connection or changes settings, channels, capabilities or the alert mute.',
  input: z.object({
    id: ConnectionId,
    expected_version: ExpectedVersionSchema.optional(),
    name: z.string().min(1).max(100).optional(),
    settings: JsonObject.optional(),
    channel_ids: z.array(z.string().max(100)).max(100).nullable().optional(),
    enabled_capabilities: z.array(z.string().max(100)).nullable().optional(),
    alert_muted_until: Timestamp.nullable().optional(),
  }),
  output: IntegrationConnectionSchema,
  permissions: ['integrations:write'],
  supportsExpectedVersion: true,
  http: { path: '/integration-connection/{id}' },
});

export const integrationConnectionSetCredentials = registry.define({
  name: 'integration_connection.set_credentials',
  surface: 'admin',
  kind: 'action',
  title: 'Set the credentials of a connection',
  summary:
    'Replaces the credential fields given (the others keep their value), stores them in the secret store and tests the connection.',
  input: z.object({
    id: ConnectionId,
    expected_version: ExpectedVersionSchema.optional(),
    credentials: z.record(z.string(), z.unknown()).optional(),
    certificate: CertificateInput.optional(),
  }),
  output: ConnectionWithTest,
  permissions: ['integrations:manage_credentials'],
  externalEffects: true,
  supportsExpectedVersion: true,
  mcp: {
    exclude: true,
    notes: 'Secrets must not pass through agents (F24 §9.4); use connect_link.',
  },
  http: { method: 'POST', path: '/integration-connection/{id}/set-credentials' },
});

export const integrationConnectionTest = registry.define({
  name: 'integration_connection.test',
  surface: 'admin',
  kind: 'action',
  title: 'Test an integration connection',
  summary: 'Runs `test_connection` against the provider and reports the account.',
  input: z.object({ id: ConnectionId }),
  output: TestResultSchema,
  permissions: ['integrations:write'],
  externalEffects: true,
  idempotent: true,
  http: { method: 'POST', path: '/integration-connection/{id}/test' },
});

const reason = z.string().max(500).optional();

export const integrationConnectionEnable = registry.define({
  name: 'integration_connection.enable',
  surface: 'admin',
  kind: 'action',
  title: 'Enable an integration connection',
  summary: 'Re-validates a disabled connection and makes it active again.',
  input: z.object({ id: ConnectionId, reason }),
  output: ConnectionWithTest,
  permissions: ['integrations:write'],
  externalEffects: true,
  http: { method: 'POST', path: '/integration-connection/{id}/enable' },
});

export const integrationConnectionDisable = registry.define({
  name: 'integration_connection.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable an integration connection',
  summary: 'Stops host modules from using the connection. Settings and mappings stay.',
  input: z.object({ id: ConnectionId, reason }),
  output: IntegrationConnectionSchema,
  permissions: ['integrations:write'],
  http: { method: 'POST', path: '/integration-connection/{id}/disable' },
});

export const integrationConnectionRetry = registry.define({
  name: 'integration_connection.retry',
  surface: 'admin',
  kind: 'action',
  title: 'Retry a suspended integration connection',
  summary: 'Re-runs the connection test of a suspended connection and reactivates it on success.',
  input: z.object({ id: ConnectionId }),
  output: ConnectionWithTest,
  permissions: ['integrations:write'],
  externalEffects: true,
  http: { method: 'POST', path: '/integration-connection/{id}/retry' },
});

export const integrationConnectionDelete = registry.define({
  name: 'integration_connection.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an integration connection',
  summary:
    'Soft-deletes the connection and destroys its secrets at once. Blocked with `DEPENDENCY` while host modules use it, unless `force` is set.',
  input: z.object({ id: ConnectionId, force: z.coerce.boolean().optional() }),
  output: z.object({ id: z.string(), disabled_references: z.array(ConnectionRef) }),
  permissions: ['integrations:delete'],
  destructive: true,
  http: { path: '/integration-connection/{id}' },
});

export const integrationConnectionRestore = registry.define({
  name: 'integration_connection.restore',
  surface: 'admin',
  kind: 'action',
  title: 'Restore a deleted integration connection',
  summary:
    'Brings a connection deleted within the last 30 days back as a draft. It needs new credentials.',
  input: z.object({ id: ConnectionId }),
  output: IntegrationConnectionSchema,
  permissions: ['integrations:write'],
  http: { method: 'POST', path: '/integration-connection/{id}/restore' },
});

export const integrationConnectionConnectLink = registry.define({
  name: 'integration_connection.connect_link',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the dashboard link to connect an integration',
  summary:
    'A dashboard deep link to the connect wizard of a definition or the credentials tab of a connection. Agents use it instead of passing credentials.',
  input: z
    .object({
      definition_key: z
        .string()
        .regex(/^[a-z][a-z0-9_]{1,63}$/)
        .optional(),
      id: ConnectionId.optional(),
    })
    .refine((value) => (value.definition_key === undefined) !== (value.id === undefined), {
      error: 'Give either definition_key or id.',
    }),
  output: z.object({ url: z.string() }),
  permissions: ['integrations:read'],
  http: { method: 'POST', path: '/integration-connection/connect-link' },
});

export const integrationConnectionHealthCheck = registry.define({
  name: 'integration_connection.health_check',
  surface: 'admin',
  kind: 'action',
  title: 'Run a health check now',
  summary: 'Calls the provider health check and recomputes the connection health.',
  input: z.object({ id: ConnectionId }),
  output: z.object({
    health_status: z.enum(HEALTH_STATUSES),
    message: z.string().nullable(),
    latency_ms: z.number().int(),
  }),
  permissions: ['integrations:write'],
  externalEffects: true,
  http: { method: 'POST', path: '/integration-connection/{id}/health-check' },
});

export const integrationConnectionSetDebugLogging = registry.define({
  name: 'integration_connection.set_debug_logging',
  surface: 'admin',
  kind: 'action',
  title: 'Log every call of a connection',
  summary: 'Logs successful read calls in full until the given time (at most 24 hours ahead).',
  input: z.object({ id: ConnectionId, until: Timestamp.nullable() }),
  output: IntegrationConnectionSchema,
  permissions: ['integrations:write'],
  http: { method: 'POST', path: '/integration-connection/{id}/debug-logging' },
});

// ---------------------------------------------------------------------------------------------
// Logs (F24.4)

export const IntegrationLogSchema = z.object({
  id: z.string(),
  connection_id: z.string(),
  sync_job_id: z.string().nullable(),
  kind: z.enum(INTEGRATION_LOG_KINDS),
  level: z.enum(INTEGRATION_LOG_LEVELS),
  method: z.string().nullable(),
  direction: z.enum(['outbound', 'inbound', 'internal']),
  http_method: z.string().nullable(),
  url: z.string().nullable(),
  status_code: z.number().int().nullable(),
  duration_ms: z.number().int().nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  provider_error_code: z.string().nullable(),
  retryable: z.boolean().nullable(),
  entity_type: z.string().nullable(),
  entity_id: z.string().nullable(),
  external_id: z.string().nullable(),
  correlation_id: z.string().nullable(),
  created_at: Timestamp,
});
export const IntegrationLogDetailSchema = IntegrationLogSchema.extend({
  request: JsonObject.nullable(),
  response: JsonObject.nullable(),
});

export const integrationLogList = registry.define({
  name: 'integration_log.list',
  surface: 'admin',
  kind: 'list',
  title: 'List integration logs',
  summary: 'Redacted call, health and credential-test logs of a connection, newest first.',
  input: listInput({
    connection_id: ConnectionId,
    kind: z.enum(INTEGRATION_LOG_KINDS).optional(),
    level: z.enum(INTEGRATION_LOG_LEVELS).optional(),
    method: z.string().max(100).optional(),
    correlation_id: z.string().max(200).optional(),
    from: Timestamp.optional(),
    to: Timestamp.optional(),
  }),
  output: listOutput(IntegrationLogSchema),
  permissions: ['integrations:read_logs'],
  http: { method: 'GET', path: '/integration-log' },
});

export const integrationLogGet = registry.define({
  name: 'integration_log.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an integration log entry',
  summary:
    'One log entry with its redacted request and response. Personal data is masked unless the caller may read payloads.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: IntegrationLogDetailSchema,
  permissions: ['integrations:read_logs'],
  http: { method: 'GET', path: '/integration-log/{id}' },
});
