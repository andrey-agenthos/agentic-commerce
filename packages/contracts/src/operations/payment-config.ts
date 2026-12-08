// F16 §9.3 payment configuration (slice F16.1): gateways, channel payment methods, channel payment
// settings, the storefront method list (§8.1) and their events (§10.1). Handlers: apps/api/src/payments.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

/** F16 §5.1.1. */
export const PAYMENT_METHOD_TYPES = [
  'card',
  'apple_pay',
  'google_pay',
  'keks_pay',
  'paycek',
  'paypal',
  'paypal_pay_later',
  'blik',
  'przelewy24',
  'payu_redirect',
  'bank_redirect',
  'ideal',
  'bancontact',
  'sofort',
  'eps',
  'giropay',
  'sepa_debit',
  'klarna',
  'afterpay',
  'twint',
  'mobilepay',
  'swish',
  'vipps',
  'revolut_pay',
  'link',
  'cash_app',
  'gift_card_external',
  'bank_transfer',
  'cash_on_delivery',
  'cash_on_pickup',
  'invoice',
  'other_offline',
] as const;
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];

/** Method types of manual (offline) gateways (§5.1.3, BR-F16-05). */
export const OFFLINE_METHOD_TYPES = [
  'bank_transfer',
  'cash_on_delivery',
  'cash_on_pickup',
  'invoice',
  'other_offline',
] as const satisfies readonly PaymentMethodType[];

export const PAYMENT_FLOW_VALUES = ['authorization', 'charge'] as const;
export const CAPTURE_TRIGGER_VALUES = [
  'manual',
  'on_order_created',
  'on_fulfillment',
  'on_full_fulfillment',
] as const;
export const DELIVERY_KIND_VALUES = ['shipping', 'click_and_collect', 'pickup_point'] as const;
export const SAVE_METHOD_MODE_VALUES = ['off', 'optional', 'always_for_customers'] as const;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** A public id or `ext:` reference. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);
/** A decimal amount as a string with at most four places (01 §5). */
export const MoneyAmount = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Country = z.string().length(2);
const Currency = z.string().length(3);
const MethodType = z.enum(PAYMENT_METHOD_TYPES);

// ---------------------------------------------------------------------------------------------
// Gateways (§5.1)

export const BankAccountSchema = z.object({
  account_holder: z.string().min(1).max(140),
  iban: z.string().min(15).max(42),
  bic: Nullable(z.string().min(8).max(11)),
  bank_name: Nullable(z.string().max(140)),
  currency: Nullable(Currency),
});

/** §5.1.3 `manual_settings`. */
export const ManualSettingsSchema = z.object({
  method_type: z.enum(OFFLINE_METHOD_TYPES),
  instructions_markdown: Nullable(z.string().max(5000)),
  bank_account: Nullable(BankAccountSchema),
  payment_reference_template: Nullable(z.string().min(1).max(64)),
  due_days: Nullable(z.number().int().min(1).max(365)),
  allows_unpaid_completion: z.boolean().optional(),
  auto_cancel_unpaid: z.boolean().optional(),
  reminder_days_before_due: z.array(z.number().int().min(1).max(365)).max(10).optional(),
});
export type ManualSettings = z.infer<typeof ManualSettingsSchema>;

export const PaymentGatewaySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['connector', 'app', 'manual']),
  provider_key: z.string(),
  integration_connection_id: z.string().nullable(),
  app_id: z.string().nullable(),
  app_gateway_id: z.string().nullable(),
  mode: z.enum(['test', 'live']),
  status: z.enum(['active', 'disabled', 'error']),
  status_reason: z.string().nullable(),
  supported_method_types: z.array(z.string()),
  supported_currencies: z.array(z.string()),
  capabilities: Json,
  flow_override: z.enum(PAYMENT_FLOW_VALUES).nullable(),
  capture_trigger_override: z.enum(CAPTURE_TRIGGER_VALUES).nullable(),
  authorization_validity_hours: z.number().int().nullable(),
  config: Json,
  /** Inbound PSP webhook URL; connectors only (F16.4). */
  webhook_url: z.string().nullable(),
  /** The signing secret is write-only (§5.1); this says whether one is stored. */
  has_webhook_signing_secret: z.boolean(),
  manual_settings: Json.nullable(),
  health_status: z.enum(['unknown', 'healthy', 'degraded', 'failing']),
  last_health_check_at: z.iso.datetime().nullable(),
  last_error: Json.nullable(),
  /** Channel payment methods that offer this gateway. */
  channel_method_count: z.number().int(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type PaymentGateway = z.infer<typeof PaymentGatewaySchema>;

const GatewayOverrides = {
  flow_override: Nullable(z.enum(PAYMENT_FLOW_VALUES)),
  capture_trigger_override: Nullable(z.enum(CAPTURE_TRIGGER_VALUES)),
  authorization_validity_hours: Nullable(z.number().int().min(1).max(2160)),
  config: Json.optional(),
  supported_currencies: z.array(Currency).max(200).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

/** What an app declares for its gateway until F04 app manifests carry it (§5.1 `capabilities`). */
const AppDeclared = {
  supported_method_types: z.array(MethodType).min(1).max(40).optional(),
  capabilities: Json.optional(),
};

export const paymentGatewayList = registry.define({
  name: 'payment_gateway.list',
  surface: 'admin',
  kind: 'list',
  title: 'List payment gateways',
  summary:
    'Configured payment providers of the environment (secrets masked), by name. Filter by kind, provider_key, mode and status; deleted gateways are left out.',
  input: listInput(),
  output: listOutput(PaymentGatewaySchema),
  permissions: ['payments:read'],
});

export const paymentGatewayGet = registry.define({
  name: 'payment_gateway.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a payment gateway',
  summary: 'One payment gateway by `pgc_…` id, secrets masked.',
  input: z.object({ id: Reference }),
  output: PaymentGatewaySchema,
  permissions: ['payments:read'],
});

export const paymentGatewayCreate = registry.define({
  name: 'payment_gateway.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a payment gateway',
  summary:
    'Adds a payment provider. `kind = manual` is an offline method (bank transfer, cash on delivery, invoice…) configured by `manual_settings`; `kind = app` is a gateway an app exposes through the payment extension points (`app_id`, `app_gateway_id`). `kind = connector` binds an F24 integration connection of category payment (`integration_connection_id`, e.g. Monri); its mode must match the connection’s credentials (CREDENTIALS_MODE_MISMATCH, CREDENTIALS_INVALID) and the answer carries the PSP `webhook_url`. In a non-production environment `mode` must be test (LIVE_MODE_NOT_ALLOWED).',
  input: z.object({
    name: z.string().min(1).max(100),
    kind: z.enum(['connector', 'app', 'manual']),
    provider_key: z.string().min(1).max(64).optional(),
    integration_connection_id: Nullable(z.string().max(300)),
    app_id: Nullable(z.string().max(300)),
    app_gateway_id: Nullable(z.string().min(1).max(255)),
    mode: z.enum(['test', 'live']).optional(),
    manual_settings: ManualSettingsSchema.optional(),
    ...GatewayOverrides,
    ...AppDeclared,
  }),
  output: PaymentGatewaySchema,
  permissions: ['payments:write'],
});

export const paymentGatewayUpdate = registry.define({
  name: 'payment_gateway.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a payment gateway',
  summary:
    'Changes the name, mode, overrides, config or manual settings of a gateway. Kind and provider never change. `expected_version` guards against concurrent edits (CONFLICT).',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(100).optional(),
    mode: z.enum(['test', 'live']).optional(),
    manual_settings: ManualSettingsSchema.optional(),
    ...GatewayOverrides,
    ...AppDeclared,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: PaymentGatewaySchema,
  permissions: ['payments:write'],
});

export const paymentGatewayDisable = registry.define({
  name: 'payment_gateway.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable a payment gateway',
  summary:
    'Hides the methods of the gateway from shoppers at once (BR-F16-04). Existing transactions stay operable.',
  input: z.object({ id: Reference, reason: Nullable(z.string().max(500)) }),
  output: PaymentGatewaySchema,
  permissions: ['payments:write'],
  idempotent: true,
});

export const paymentGatewayEnable = registry.define({
  name: 'payment_gateway.enable',
  surface: 'admin',
  kind: 'action',
  title: 'Enable a payment gateway',
  summary: 'Offers the methods of a disabled gateway again.',
  input: z.object({ id: Reference, reason: Nullable(z.string().max(500)) }),
  output: PaymentGatewaySchema,
  permissions: ['payments:write'],
  idempotent: true,
});

export const paymentGatewayDelete = registry.define({
  name: 'payment_gateway.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a payment gateway',
  summary:
    'Soft-deletes a gateway and removes its channel methods; transactions keep their reference. Blocked with DEPENDENCY while a transaction of the gateway has an open authorization or a pending amount (BR-F16-04).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['payments:write'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Channel payment methods (§5.2, §5.3)

export const PaymentMethodTranslationSchema = z.object({
  locale: z.string(),
  display_name: z.string().nullable(),
  description: z.string().nullable(),
  instructions: Json.nullable(),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  /** The default-locale text changed after this translation was made (01 §12). */
  is_outdated: z.boolean(),
});

export const ChannelPaymentMethodSchema = z.object({
  id: z.string(),
  channel_id: z.string(),
  gateway_id: z.string(),
  gateway: z.object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(['connector', 'app', 'manual']),
    mode: z.enum(['test', 'live']),
    status: z.enum(['active', 'disabled', 'error']),
  }),
  method_type: z.string(),
  display_name: z.string(),
  description: z.string().nullable(),
  instructions: Json.nullable(),
  icon_asset_id: z.string().nullable(),
  is_enabled: z.boolean(),
  sort: z.number().int(),
  is_default: z.boolean(),
  countries: z.array(z.string()),
  excluded_countries: z.array(z.string()),
  min_amount: z.string().nullable(),
  max_amount: z.string().nullable(),
  customer_group_ids: z.array(z.string()),
  excluded_customer_group_ids: z.array(z.string()),
  allow_guest: z.boolean(),
  requires_shipping_country_match: z.boolean(),
  delivery_kinds: z.array(z.enum(DELIVERY_KIND_VALUES)),
  requires_billing_address: z.boolean(),
  allows_unpaid_completion: z.boolean(),
  flow_override: z.enum(PAYMENT_FLOW_VALUES).nullable(),
  express_enabled: z.boolean(),
  save_method_mode: z.enum(SAVE_METHOD_MODE_VALUES),
  max_attempts_per_checkout: z.number().int(),
  translations: z.array(PaymentMethodTranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ChannelPaymentMethod = z.infer<typeof ChannelPaymentMethodSchema>;

const MethodRuleFields = {
  display_name: z.string().min(1).max(100),
  description: Nullable(z.string().max(500)),
  instructions: Nullable(Json),
  icon_asset_id: Nullable(z.string().max(300)),
  is_enabled: z.boolean().optional(),
  is_default: z.boolean().optional(),
  countries: z.array(Country).max(250).optional(),
  excluded_countries: z.array(Country).max(250).optional(),
  min_amount: Nullable(MoneyAmount),
  max_amount: Nullable(MoneyAmount),
  customer_group_ids: z.array(z.string().max(300)).max(100).optional(),
  excluded_customer_group_ids: z.array(z.string().max(300)).max(100).optional(),
  allow_guest: z.boolean().optional(),
  requires_shipping_country_match: z.boolean().optional(),
  delivery_kinds: z.array(z.enum(DELIVERY_KIND_VALUES)).max(3).optional(),
  requires_billing_address: z.boolean().optional(),
  allows_unpaid_completion: z.boolean().optional(),
  flow_override: Nullable(z.enum(PAYMENT_FLOW_VALUES)),
  express_enabled: z.boolean().optional(),
  save_method_mode: z.enum(SAVE_METHOD_MODE_VALUES).optional(),
  max_attempts_per_checkout: z.number().int().min(1).max(20).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const channelPaymentMethodList = registry.define({
  name: 'channel_payment_method.list',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'GET', path: '/channel/{channel_id}/payment-methods' },
  title: 'List the payment methods of a channel',
  summary: 'The payment methods offered in a channel, in shopper order (`sort`).',
  input: z.object({ channel_id: Reference }),
  output: z.object({ items: z.array(ChannelPaymentMethodSchema) }),
  permissions: ['payments:read'],
});

export const channelPaymentMethodGet = registry.define({
  name: 'channel_payment_method.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a channel payment method',
  summary: 'One channel payment method by `cpy_…` id, with its translations.',
  input: z.object({ id: Reference }),
  output: ChannelPaymentMethodSchema,
  permissions: ['payments:read'],
});

export const channelPaymentMethodCreate = registry.define({
  name: 'channel_payment_method.create',
  surface: 'admin',
  kind: 'create',
  title: 'Offer a payment method in a channel',
  summary:
    'Offers a method type of a gateway in a channel with availability rules (countries, amount range, customer groups, guests, delivery kinds). The gateway must be active, support the method type and the channel currency, and the countries must be channel countries (BR-F16-03, INVALID). One method per channel is the default.',
  input: z.object({
    channel_id: Reference,
    gateway_id: Reference,
    method_type: MethodType,
    sort: z.number().int().min(0).max(100000).optional(),
    ...MethodRuleFields,
  }),
  output: ChannelPaymentMethodSchema,
  permissions: ['payments:write'],
});

export const channelPaymentMethodUpdate = registry.define({
  name: 'channel_payment_method.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a channel payment method',
  summary:
    'Changes the texts and availability rules of a channel payment method (same checks as create). `expected_version` guards against concurrent edits.',
  input: z.object({
    id: Reference,
    ...MethodRuleFields,
    display_name: MethodRuleFields.display_name.optional(),
    sort: z.number().int().min(0).max(100000).optional(),
    expected_version: z.number().int().min(1).optional(),
  }),
  output: ChannelPaymentMethodSchema,
  permissions: ['payments:write'],
});

export const channelPaymentMethodReorder = registry.define({
  name: 'channel_payment_method.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the payment methods of a channel',
  summary: '`method_ids` is the full list of the channel’s methods in the new order.',
  input: z.object({ channel_id: Reference, method_ids: z.array(Reference).min(1).max(200) }),
  output: z.object({ items: z.array(ChannelPaymentMethodSchema) }),
  permissions: ['payments:write'],
  idempotent: true,
});

export const channelPaymentMethodDelete = registry.define({
  name: 'channel_payment_method.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Remove a payment method from a channel',
  summary:
    'Stops offering the method in the channel. Transactions keep their own copy of the method.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['payments:write'],
});

export const channelPaymentMethodTranslate = registry.define({
  name: 'channel_payment_method.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a channel payment method',
  summary: 'Sets the shopper-facing name, description and instructions of a method in one locale.',
  input: z.object({
    id: Reference,
    locale: Locale,
    display_name: Nullable(z.string().min(1).max(100)),
    description: Nullable(z.string().max(500)),
    instructions: Nullable(Json),
    translated_by: z.enum(['human', 'machine']).optional(),
    status: z.enum(['draft', 'published']).optional(),
  }),
  output: ChannelPaymentMethodSchema,
  permissions: ['translations:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Available methods (§8.1)

/** One method a shopper can choose (§8.1 return shape). */
export const AvailablePaymentMethodSchema = z.object({
  id: z.string(),
  gateway: z.object({ id: z.string(), name: z.string(), kind: z.string() }),
  method_type: z.string(),
  display_name: z.string(),
  description: z.string().nullable(),
  instructions: Json.nullable(),
  icon_asset_id: z.string().nullable(),
  is_default: z.boolean(),
  is_test: z.boolean(),
  express_enabled: z.boolean(),
  save_method_mode: z.enum(SAVE_METHOD_MODE_VALUES),
  requires_billing_address: z.boolean(),
  allows_unpaid_completion: z.boolean(),
  /** Saved methods of the signed-in customer (F16.8); empty until then. */
  saved_methods: z.array(Json),
  /** Dynamic options from app gateways (bank lists, F16.3 chain); null when none. */
  options: Json.nullable(),
});
export type AvailablePaymentMethod = z.infer<typeof AvailablePaymentMethodSchema>;

export const paymentMethodsList = registry.define({
  name: 'payment.methods_list',
  surface: 'storefront',
  kind: 'read_action',
  http: { method: 'GET', path: '/payment/methods' },
  title: 'List the payment methods of a checkout or order',
  summary:
    'The payment methods the shopper can choose for a checkout (`checkout_id`) or an unpaid order (`order_id`), filtered by channel rules, country, amount due, customer groups, guest access, delivery kind and failed attempts (§8.1), in shopper order.',
  input: z.object({
    checkout_id: z.string().min(1).max(300).optional(),
    order_id: z.string().min(1).max(300).optional(),
    locale: Locale.optional(),
  }),
  output: z.object({ items: z.array(AvailablePaymentMethodSchema) }),
  permissions: [],
  mcp: { exclude: true },
});

export const channelPaymentMethodSimulate = registry.define({
  name: 'channel_payment_method.simulate',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'POST', path: '/channel-payment-method/simulate' },
  title: 'Preview the payment methods a shopper sees',
  summary:
    'Runs the method availability rules (§8.1) for a channel and a made-up shopper: country, amount due, customer groups, guest or signed in, delivery kind. Used by the live preview of the channel payments screen (§12.2).',
  input: z.object({
    channel_id: Reference,
    amount: MoneyAmount,
    billing_country: Country.optional(),
    shipping_country: Country.optional(),
    is_guest: z.boolean().optional(),
    customer_group_ids: z.array(z.string().max(300)).max(100).optional(),
    delivery_kind: z.enum(DELIVERY_KIND_VALUES).optional(),
    locale: Locale.optional(),
  }),
  output: z.object({ items: z.array(AvailablePaymentMethodSchema) }),
  permissions: ['payments:read'],
});

// ---------------------------------------------------------------------------------------------
// Channel payment settings (§5.4)

export const ChannelPaymentSettingsSchema = z.object({
  channel_id: z.string(),
  default_flow: z.enum(PAYMENT_FLOW_VALUES),
  capture_trigger: z.enum(CAPTURE_TRIGGER_VALUES),
  capture_delay_minutes: z.number().int(),
  partial_capture_on_partial_fulfillment: z.boolean(),
  capture_shipping_with: z.enum(['first_fulfillment', 'last_fulfillment']),
  authorization_expiry_warning_hours: z.number().int(),
  auto_capture_before_expiry: z.boolean(),
  release_funds_for_unfinished_checkouts: z.boolean(),
  checkout_ttl_before_releasing_funds_hours: z.number().int(),
  release_funds_cutoff_at: z.iso.datetime().nullable(),
  void_on_order_cancel: z.boolean(),
  refund_on_order_cancel: z.enum(['manual', 'automatic']),
  auto_refund_overcharge: z.boolean(),
  allow_mark_as_paid: z.boolean(),
  require_proof_for_mark_as_paid: z.boolean(),
  max_payment_attempts_per_checkout: z.number().int(),
  fraud_check: z.enum(['off', 'before_authorization', 'after_authorization']),
  fraud_connection_id: z.string().nullable(),
  risk_hold_threshold: z.string().nullable(),
  risk_block_threshold: z.string().nullable(),
  dispute_alert_days: z.array(z.number().int()),
  allow_test_gateways_in_production: z.boolean(),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type ChannelPaymentSettings = z.infer<typeof ChannelPaymentSettingsSchema>;

const Threshold = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/);

export const ChannelPaymentSettingsFields = {
  default_flow: z.enum(PAYMENT_FLOW_VALUES).optional(),
  capture_trigger: z.enum(CAPTURE_TRIGGER_VALUES).optional(),
  capture_delay_minutes: z.number().int().min(0).max(10080).optional(),
  partial_capture_on_partial_fulfillment: z.boolean().optional(),
  capture_shipping_with: z.enum(['first_fulfillment', 'last_fulfillment']).optional(),
  authorization_expiry_warning_hours: z.number().int().min(1).max(168).optional(),
  auto_capture_before_expiry: z.boolean().optional(),
  release_funds_for_unfinished_checkouts: z.boolean().optional(),
  checkout_ttl_before_releasing_funds_hours: z.number().int().min(1).max(720).optional(),
  release_funds_cutoff_at: Nullable(z.iso.datetime()),
  void_on_order_cancel: z.boolean().optional(),
  refund_on_order_cancel: z.enum(['manual', 'automatic']).optional(),
  auto_refund_overcharge: z.boolean().optional(),
  allow_mark_as_paid: z.boolean().optional(),
  require_proof_for_mark_as_paid: z.boolean().optional(),
  max_payment_attempts_per_checkout: z.number().int().min(1).max(50).optional(),
  fraud_check: z.enum(['off', 'before_authorization', 'after_authorization']).optional(),
  fraud_connection_id: Nullable(z.string().max(300)),
  risk_hold_threshold: Nullable(Threshold),
  risk_block_threshold: Nullable(Threshold),
  dispute_alert_days: z.array(z.number().int().min(1).max(30)).max(10).optional(),
  allow_test_gateways_in_production: z.boolean().optional(),
};

export const channelPaymentSettingsGet = registry.define({
  name: 'channel_payment_settings.get',
  surface: 'admin',
  kind: 'get',
  http: { method: 'GET', path: '/channel/{channel_id}/payment-settings' },
  title: 'Get the payment settings of a channel',
  summary:
    'Flow strategy, capture triggers, funds release, mark-as-paid, fraud and dispute settings of a channel.',
  input: z.object({ channel_id: Reference }),
  output: ChannelPaymentSettingsSchema,
  permissions: ['payments:read'],
});

export const channelPaymentSettingsUpdate = registry.define({
  name: 'channel_payment_settings.update',
  surface: 'admin',
  kind: 'update',
  http: { method: 'PATCH', path: '/channel/{channel_id}/payment-settings' },
  title: 'Update the payment settings of a channel',
  summary:
    'Changes the payment settings of a channel. The block threshold must be above the hold threshold; a fraud check needs an active fraud connection (DEPENDENCY); test gateways in production can only be allowed in the production environment.',
  input: z.object({
    channel_id: Reference,
    ...ChannelPaymentSettingsFields,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: ChannelPaymentSettingsSchema,
  permissions: ['payments:write'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const PaymentGatewayEventSchema = PaymentGatewaySchema.omit({ private_metadata: true });

const SAMPLE_GATEWAY = {
  id: 'pgc_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Bank transfer',
  kind: 'manual' as const,
  provider_key: 'manual',
  integration_connection_id: null,
  app_id: null,
  app_gateway_id: null,
  mode: 'live' as const,
  status: 'active' as const,
  status_reason: null,
  supported_method_types: ['bank_transfer'],
  supported_currencies: [],
  capabilities: { authorize: false, charge: true, refund: true },
  flow_override: null,
  capture_trigger_override: null,
  authorization_validity_hours: null,
  config: {},
  webhook_url: null,
  has_webhook_signing_secret: false,
  manual_settings: { method_type: 'bank_transfer', due_days: 7 },
  health_status: 'unknown' as const,
  last_health_check_at: null,
  last_error: null,
  channel_method_count: 0,
  metadata: {},
  version: 1,
  created_at: '2026-12-07T10:00:00.000Z',
  updated_at: '2026-12-07T10:00:00.000Z',
};

const EVENT = { emitterModule: 'F16', requiredPermission: 'payments:read' } as const;

export const paymentGatewayCreated = eventRegistry.define({
  type: 'payment.gateway.created',
  ...EVENT,
  subjectType: 'payment_gateway_config',
  description: 'A payment gateway was configured (secrets masked).',
  data: PaymentGatewayEventSchema,
  sample: SAMPLE_GATEWAY,
});
export const paymentGatewayUpdated = eventRegistry.define({
  type: 'payment.gateway.updated',
  ...EVENT,
  subjectType: 'payment_gateway_config',
  description:
    'A payment gateway changed, was disabled or enabled; `changes` lists the fields (secrets masked).',
  data: PaymentGatewayEventSchema,
  sample: SAMPLE_GATEWAY,
});
export const paymentGatewayDeleted = eventRegistry.define({
  type: 'payment.gateway.deleted',
  ...EVENT,
  subjectType: 'payment_gateway_config',
  description: 'A payment gateway was deleted; its transactions keep the reference.',
  data: z.object({ id: z.string(), name: z.string(), kind: z.string(), provider_key: z.string() }),
  sample: {
    id: 'pgc_2KqX7mQ2nWc9RtYb1KzLpE',
    name: 'Bank transfer',
    kind: 'manual',
    provider_key: 'manual',
  },
});
export const paymentWebhookVerificationFailed = eventRegistry.define({
  type: 'payment.webhook.verification_failed',
  ...EVENT,
  subjectType: 'payment_gateway_config',
  description:
    'A PSP webhook for a gateway failed its signature check (at most one event per gateway and minute).',
  data: z.object({ gateway_id: z.string(), ip: z.string().nullable(), count: z.number().int() }),
  sample: { gateway_id: 'pgc_2KqX7mQ2nWc9RtYb1KzLpE', ip: '203.0.113.7', count: 1 },
});
export const channelPaymentMethodUpdated = eventRegistry.define({
  type: 'channel_payment_method.updated',
  ...EVENT,
  subjectType: 'channel_payment_method',
  channelScoped: true,
  description:
    'A payment method of a channel was added, changed, reordered, translated or removed (`action`).',
  data: z.object({
    channel_id: z.string(),
    method_id: z.string(),
    action: z.enum(['created', 'updated', 'reordered', 'deleted']),
    gateway_id: z.string(),
    method_type: z.string(),
    changes: z.array(z.string()),
  }),
  sample: {
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    method_id: 'cpy_2KqX7mQ2nWc9RtYb1KzLpE',
    action: 'created',
    gateway_id: 'pgc_2KqX7mQ2nWc9RtYb1KzLpE',
    method_type: 'bank_transfer',
    changes: [],
  },
});
export const channelPaymentSettingsUpdated = eventRegistry.define({
  type: 'channel_payment_settings.updated',
  ...EVENT,
  subjectType: 'channel_payment_settings',
  channelScoped: true,
  description: 'The payment settings of a channel changed; `changes` lists the fields.',
  data: z.object({ channel_id: z.string(), changes: z.array(z.string()) }),
  sample: { channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE', changes: ['default_flow'] },
});
