import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { z } from 'zod';
import { ApiError } from './errors.js';

// F24 §3, §5.1, §5.2, §9.6.1: the integration vocabulary shared by the catalog, the connection
// operations, the seed files and the adapter runtime. Capability registries follow §9.6.

export const INTEGRATION_CATEGORIES = [
  'payment',
  'shipping',
  'tax',
  'fiscalization',
  'email',
  'sms',
  'push',
  'whatsapp',
  'viber',
  'erp',
  'oms',
  'wms',
  'accounting',
  'invoicing',
  'marketplace',
  'product_feed',
  'analytics',
  'data_warehouse',
  'session_replay',
  'fraud',
  'address_validation',
  'search',
  'cms',
  'helpdesk',
  'pim',
  'dam',
  'exchange_rates',
  'machine_translation',
  'chat',
] as const;
export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];
export const IntegrationCategorySchema = z.enum(INTEGRATION_CATEGORIES);

export const INTEGRATION_AUTH_TYPES = [
  'none',
  'api_key',
  'basic',
  'oauth2',
  'certificate',
] as const;
export type IntegrationAuthType = (typeof INTEGRATION_AUTH_TYPES)[number];

export const INTEGRATION_PROVIDER_TYPES = ['builtin', 'app'] as const;
export const INTEGRATION_RELEASE_STAGES = ['alpha', 'beta', 'ga', 'deprecated'] as const;
export const INTEGRATION_PRIORITIES = ['P0', 'P1', 'P2'] as const;
export const INTEGRATION_TEST_MODE_STRATEGIES = [
  'sandbox_credentials',
  'same_credentials_flag',
  'none',
] as const;

export const CONNECTION_STATUSES = [
  'draft',
  'pending_authorization',
  'validating',
  'active',
  'reauthorization_required',
  'suspended',
  'disabled',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const CONNECTION_MODES = ['test', 'live'] as const;
export type ConnectionMode = (typeof CONNECTION_MODES)[number];

export const HEALTH_STATUSES = ['unknown', 'healthy', 'degraded', 'error'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export const DISABLED_REASONS = [
  'manual',
  'plan_limit',
  'auth_failures',
  'app_uninstalled',
  'definition_deprecated',
  'environment_clone',
] as const;
export type DisabledReason = (typeof DISABLED_REASONS)[number];

export const INTEGRATION_LOG_KINDS = [
  'api_call',
  'inbound_webhook',
  'health_check',
  'oauth_refresh',
  'credential_test',
  'record_error',
  'conflict',
  'info',
  'alert',
] as const;
export type IntegrationLogKind = (typeof INTEGRATION_LOG_KINDS)[number];
export const INTEGRATION_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type IntegrationLogLevel = (typeof INTEGRATION_LOG_LEVELS)[number];

// ---------------------------------------------------------------------------------------------
// Capability registry (§9.6): a definition's `capabilities` must come from its category's list.

const CAPABILITIES: Record<IntegrationCategory, readonly string[]> = {
  payment: [
    'payments.authorize',
    'payments.charge',
    'payments.capture',
    'payments.capture_partial',
    'payments.capture_multiple',
    'payments.refund',
    'payments.refund_partial',
    'payments.cancel',
    'payments.tokenize',
    'payments.stored_methods',
    'payments.webhooks',
    'payments.disputes',
    'payments.3ds',
    'payments.redirect',
    'payments.wallets',
    'payments.bnpl',
    'payments.blik',
    'payments.bank_transfer',
    'payments.payouts_report',
  ],
  shipping: [
    'rates.quote',
    'labels.purchase',
    'labels.multi_parcel',
    'labels.void',
    'labels.return',
    'labels.batch',
    'pickup_points.search',
    'pickup_points.get',
    'pickup_points.sync',
    'pickups.schedule',
    'tracking.poll',
    'tracking.webhook',
    'cod',
    'insurance',
    'customs',
    'address.validate',
    'manifest.close',
  ],
  tax: [
    'tax.calculate',
    'tax.commit',
    'tax.void',
    'tax.refund',
    'tax.exemptions',
    'tax.vat_validation',
    'tax.codes',
    'tax.reporting',
  ],
  fiscalization: ['fiscal.sale', 'fiscal.refund', 'fiscal.verify'],
  email: [
    'email.send',
    'email.batch',
    'email.attachments',
    'email.tracking',
    'email.webhooks',
    'email.domains',
    'email.suppressions_sync',
    'email.ip_pools',
  ],
  sms: [
    'sms.send',
    'sms.unicode',
    'sms.alphanumeric_sender',
    'sms.delivery_reports',
    'sms.inbound',
    'sms.number_lookup',
  ],
  push: ['push.ios', 'push.android', 'push.web', 'push.topics', 'push.rich_media'],
  whatsapp: [
    'whatsapp.templates',
    'whatsapp.session_messages',
    'whatsapp.media',
    'whatsapp.inbound',
  ],
  viber: [
    'viber.send',
    'viber.rich_media',
    'viber.delivery_reports',
    'viber.block_events',
    'viber.sms_failover',
  ],
  erp: [
    'products.import',
    'prices.import',
    'stock_levels.import',
    'customers.import',
    'customers.export',
    'orders.export',
    'order_status.import',
    'fulfillments.import',
    'returns.export',
    'returns.import',
    'invoices.import',
  ],
  oms: [
    'products.import',
    'prices.import',
    'stock_levels.import',
    'orders.export',
    'order_status.import',
    'fulfillments.import',
    'returns.export',
    'returns.import',
  ],
  wms: [
    'stock_levels.import',
    'fulfillment_requests.export',
    'inbound_shipments.export',
    'fulfillments.import',
  ],
  accounting: [
    'accounting.sales_documents',
    'accounting.payments',
    'accounting.refunds',
    'accounting.contacts',
    'accounting.payouts',
    'accounting.chart_of_accounts',
  ],
  invoicing: [
    'invoice.issue',
    'invoice.correction',
    'invoice.proforma',
    'invoice.receipt',
    'invoice.pdf',
    'invoice.email',
    'invoice.ksef',
    'invoice.oss',
    'invoice.multi_currency',
  ],
  marketplace: [
    'offers.publish',
    'offers.update_stock',
    'offers.update_price',
    'offers.end',
    'orders.import',
    'orders.fulfillment_push',
    'orders.cancel_sync',
    'returns.import',
    'categories.parameters',
    'messages.import',
  ],
  product_feed: ['feed.hosted_file', 'feed.api_push', 'feed.item_statuses', 'feed.sftp'],
  analytics: ['events.send', 'events.validate'],
  data_warehouse: ['events.export'],
  session_replay: ['sessions.identify'],
  fraud: [
    'fraud.screen_checkout',
    'fraud.screen_order',
    'fraud.guarantee',
    'fraud.feedback',
    'fraud.async_decision',
  ],
  address_validation: [
    'address.validate',
    'address.autocomplete',
    'address.geocode',
    'address.reverse_geocode',
  ],
  search: ['search.index', 'search.query', 'search.synonyms', 'search.facets'],
  cms: ['cms.entries_pull', 'cms.references_push', 'cms.webhooks'],
  helpdesk: ['helpdesk.customers_sync', 'helpdesk.tickets', 'helpdesk.sidebar'],
  pim: ['pim.attributes', 'pim.families', 'pim.categories', 'pim.products', 'pim.media'],
  dam: ['dam.search', 'dam.import', 'dam.webhooks'],
  exchange_rates: ['rates.get'],
  machine_translation: ['translate.text', 'translate.glossary'],
  chat: ['chat.post_message'],
};

/** The capability keys a definition of `category` may declare (§9.6). */
export function capabilitiesOf(category: IntegrationCategory): readonly string[] {
  return CAPABILITIES[category];
}

/** The categories that need the `integrations.erp` entitlement (BR-F24-09). */
export const ERP_ENTITLEMENT_CATEGORIES: readonly IntegrationCategory[] = [
  'erp',
  'oms',
  'wms',
  'pim',
  'accounting',
];

// ---------------------------------------------------------------------------------------------
// Adapter contract: the common methods (§9.6.1), the error taxonomy (§8.8, §9.6.1).

export const COMMON_ADAPTER_METHODS = [
  'test_connection',
  'health_check',
  'get_capabilities',
  'list_values',
  'register_webhooks',
  'unregister_webhooks',
  'verify_webhook',
  'verify_webhook_challenge',
  'parse_webhook',
] as const;
export type CommonAdapterMethod = (typeof COMMON_ADAPTER_METHODS)[number];

/** Default timeouts of the common methods in ms (§8.1, §8.2, §8.4). */
export const COMMON_METHOD_TIMEOUTS_MS: Record<CommonAdapterMethod, number> = {
  test_connection: 15_000,
  health_check: 10_000,
  get_capabilities: 10_000,
  list_values: 10_000,
  register_webhooks: 15_000,
  unregister_webhooks: 15_000,
  verify_webhook: 2_000,
  verify_webhook_challenge: 2_000,
  parse_webhook: 5_000,
};

export const ADAPTER_ERROR_CODES = [
  'AUTH_FAILED',
  'AUTH_EXPIRED',
  'FORBIDDEN',
  'MODE_MISMATCH',
  'NOT_FOUND',
  'INVALID_REQUEST',
  'CONFLICT',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'UNAVAILABLE',
  'TIMEOUT',
  'UNSUPPORTED',
  'UNMAPPED_VALUE',
  'FIELD_MAPPING_FAILED',
  'PROVIDER_ERROR',
] as const;
export type StandardAdapterErrorCode = (typeof ADAPTER_ERROR_CODES)[number];

/** `{error: {…}}` an adapter returns instead of an output (§9.6.1). Category codes extend the standard ones. */
export const AdapterErrorSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string().max(1000),
  retryable: z.boolean(),
  retry_after_s: z.number().int().min(0).optional(),
  provider_code: z.string().max(128).optional(),
  field: z.string().max(200).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type AdapterError = z.infer<typeof AdapterErrorSchema>;

export const TestConnectionOutputSchema = z.object({
  ok: z.literal(true),
  account: z.object({
    id: z.string().max(255),
    name: z.string().max(255),
    country: z.string().optional(),
    currency: z.string().optional(),
    environment: z.enum(['sandbox', 'production']).optional(),
  }),
  warnings: z.array(z.string()).default([]),
});
export type TestConnectionOutput = z.infer<typeof TestConnectionOutputSchema>;

/**
 * Error classes of §8.8, used by the runtime to decide between retry, a job-level failure and a
 * record error, and by health computation (business errors are not provider health signals).
 */
export const BUSINESS_ADAPTER_ERRORS: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'INVALID_REQUEST',
  'NOT_FOUND',
  'CONFLICT',
  'UNMAPPED_VALUE',
  'FIELD_MAPPING_FAILED',
  'UNSUPPORTED',
  'DECLINED',
]);
export const TRANSIENT_ADAPTER_ERRORS: ReadonlySet<string> = new Set(['UNAVAILABLE', 'TIMEOUT']);
export const AUTH_ADAPTER_ERRORS: ReadonlySet<string> = new Set(['AUTH_FAILED', 'FORBIDDEN']);

// ---------------------------------------------------------------------------------------------
// Definition shape (§5.1) as the seed files and the API describe it.

const Https = z.string().regex(/^https:\/\//);
const Region = z.string().regex(/^(GLOBAL|EU|[A-Z]{2})$/);

export const StreamDefinitionSchema = z.object({
  key: z.string().min(1).max(100),
  direction: z.enum(['import', 'export']),
  entity_type: z.string().min(1).max(100),
  triggers: z.array(z.enum(['schedule', 'event', 'manual', 'webhook'])).min(1),
  default_schedule: z.object({ interval_minutes: z.number().int().min(1) }).optional(),
  min_interval_minutes: z.number().int().min(1).optional(),
  modes: z.array(z.enum(['incremental', 'full'])).optional(),
  default_conflict_policy: z
    .enum(['external_wins', 'platform_wins', 'newest_wins', 'manual_review'])
    .optional(),
  owned_fields_default: z.record(z.string(), z.enum(['external', 'platform', 'shared'])).optional(),
  record_schema: z.string().optional(),
  host_operation: z.string().optional(),
});

export const MappingTypeDefinitionSchema = z.object({
  type: z.string().min(1).max(60),
  internal_entity_type: z.string().min(1).max(100),
  external_entity_type: z.string().min(1).max(100),
  internal_values_source: z.string().optional(),
  external_values_source: z.string().optional(),
  required: z.boolean().default(false),
  direction: z.enum(['both', 'import', 'export']).default('both'),
  default_rules: z.array(z.object({ internal: z.string(), external: z.string() })).optional(),
});

export const InboundWebhookDefinitionSchema = z.object({
  supported: z.boolean(),
  signature: z
    .enum(['hmac_sha256', 'hmac_sha1', 'rsa', 'basic', 'token_in_url', 'provider_sdk'])
    .optional(),
  events: z.array(z.string()).optional(),
  auto_register: z.boolean().optional(),
});

/** One entry of a seed file (`definitions/*.json`) and the shape `integration_definition.get` returns. */
export const IntegrationDefinitionSeedSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  name: z.string().min(1).max(100),
  vendor: z.string().min(1).max(100),
  category: IntegrationCategorySchema,
  secondary_categories: z.array(IntegrationCategorySchema).default([]),
  provider_type: z.enum(INTEGRATION_PROVIDER_TYPES).default('builtin'),
  app_identifier: z.string().max(200).optional(),
  short_description: z.string().min(1).max(160),
  description: z.string().max(10_000).default(''),
  logo_url: Https.optional(),
  website_url: Https.optional(),
  docs_url: Https.optional(),
  support_url: Https.optional(),
  pricing_url: Https.optional(),
  regions: z.array(Region).min(1).default(['GLOBAL']),
  supported_countries: z.array(z.string().regex(/^[A-Z]{2}$/)).optional(),
  supported_currencies: z.array(z.string().regex(/^[A-Z]{3}$/)).optional(),
  capabilities: z.array(z.string()).default([]),
  auth_type: z.enum(INTEGRATION_AUTH_TYPES),
  auth_config: z.record(z.string(), z.unknown()).default({}),
  credentials_schema: z.record(z.string(), z.unknown()).default({}),
  settings_schema: z.record(z.string(), z.unknown()).default({}),
  streams: z.array(StreamDefinitionSchema).default([]),
  mapping_types: z.array(MappingTypeDefinitionSchema).default([]),
  inbound_webhook: InboundWebhookDefinitionSchema.optional(),
  health_check: z
    .object({
      interval_seconds: z.number().int().min(60).max(86_400),
      method: z.string().default('health_check'),
    })
    .default({ interval_seconds: 900, method: 'health_check' }),
  rate_limit: z
    .object({
      requests_per_second: z.number().positive(),
      burst: z.number().int().min(1),
      per: z.enum(['connection', 'account']).default('connection'),
    })
    .optional(),
  supports_test_mode: z.boolean().default(false),
  test_mode_strategy: z.enum(INTEGRATION_TEST_MODE_STRATEGIES).default('none'),
  allow_multiple_connections: z.boolean().default(true),
  is_channel_scoped: z.boolean().default(false),
  required_entitlement: z.string().optional(),
  release_stage: z.enum(INTEGRATION_RELEASE_STAGES).default('ga'),
  catalog_priority: z.enum(INTEGRATION_PRIORITIES).optional(),
  definition_version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .default('1.0.0'),
  is_listed: z.boolean().default(true),
  sort: z.number().int().default(0),
});
export type IntegrationDefinitionSeed = z.infer<typeof IntegrationDefinitionSeedSchema>;

/** A property of a credentials schema is secret unless it says `"x-secret": false` (§5.1). */
export function secretCredentialFields(schema: Record<string, unknown>): string[] {
  const properties = schema['properties'];
  if (properties === null || typeof properties !== 'object') return [];
  return Object.entries(properties as Record<string, unknown>)
    .filter(([, value]) => (value as { 'x-secret'?: unknown } | null)?.['x-secret'] !== false)
    .map(([name]) => name);
}

// ---------------------------------------------------------------------------------------------
// Domain errors (§9.1) as F26 messages with their HTTP status.

export const INTEGRATION_ERRORS = {
  INTEGRATION_NOT_ACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.INTEGRATION_NOT_ACTIVE',
      source: 'The integration connection is not active.',
      description:
        'Message of the integrations error code INTEGRATION_NOT_ACTIVE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INTEGRATION_REAUTH_REQUIRED: {
    status: 409,
    message: defineMessage({
      key: 'errors.INTEGRATION_REAUTH_REQUIRED',
      source: 'The integration connection must be authorized again.',
      description:
        'Message of the integrations error code INTEGRATION_REAUTH_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CREDENTIALS_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.CREDENTIALS_INVALID',
      source: 'The provider rejected the credentials.',
      description:
        'Message of the integrations error code CREDENTIALS_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CERTIFICATE_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.CERTIFICATE_INVALID',
      source: 'The certificate cannot be read, is expired or is not yet valid.',
      description:
        'Message of the integrations error code CERTIFICATE_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MODE_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.MODE_MISMATCH',
      source: 'The credentials belong to a different mode than the connection.',
      description:
        'Message of the integrations error code MODE_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  UNSUPPORTED_IN_ENVIRONMENT: {
    status: 422,
    message: defineMessage({
      key: 'errors.UNSUPPORTED_IN_ENVIRONMENT',
      source: 'This integration cannot be used in this environment.',
      description:
        'Message of the integrations error code UNSUPPORTED_IN_ENVIRONMENT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ENTITLEMENT_REQUIRED: {
    status: 403,
    message: defineMessage({
      key: 'errors.ENTITLEMENT_REQUIRED',
      source: 'The current plan does not include this integration.',
      description:
        'Message of the integrations error code ENTITLEMENT_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;
export type IntegrationErrorCode = keyof typeof INTEGRATION_ERRORS;

export function integrationError(
  code: IntegrationErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = INTEGRATION_ERRORS[code];
  return new ApiError(
    {
      code,
      message: entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}
