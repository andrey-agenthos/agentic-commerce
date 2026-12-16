// F19 customer data foundations (slice F19.1): automation settings (§5.1, §9.8), profile attribute
// definitions (§5.5), the event schema registry (§5.6) and the person profile (§5.3, §9.2).
// Handlers: apps/api/src/automations.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_ATTRIBUTE_DEFINITIONS = 200;
export const MAX_EVENT_DEFINITIONS = 1000;
export const MAX_ENUM_OPTIONS = 200;
export const MAX_ALLOWLIST_ENTRIES = 200;
export const MAX_TEMPLATE_VARIABLES = 50;

/** BR-F19-05: attribute keys that would collide with built-in profile fields. */
export const RESERVED_ATTRIBUTE_KEYS = [
  'id',
  'email',
  'phone',
  'first_name',
  'last_name',
  'locale',
  'timezone',
  'created_at',
  'birth_date',
  'groups',
  'traits',
  'attributes',
  'loyalty',
  'tags_system',
] as const;

export const ATTRIBUTE_DATA_TYPE_VALUES = [
  'string',
  'number',
  'boolean',
  'date',
  'datetime',
  'enum',
  'string_list',
  'json',
] as const;
export type AttributeDataTypeValue = (typeof ATTRIBUTE_DATA_TYPE_VALUES)[number];
export const ATTRIBUTE_DEFINITION_STATUS_VALUES = ['active', 'inferred', 'archived'] as const;
export const EVENT_DEFINITION_KIND_VALUES = [
  'behavioural',
  'page',
  'domain_projection',
  'custom',
] as const;
export const EVENT_DEFINITION_STATUS_VALUES = ['active', 'inferred', 'blocked'] as const;
export const EVENT_ENFORCEMENT_VALUES = ['none', 'warn', 'reject'] as const;
export const EVENT_SOURCE_VALUES = ['storefront', 'server', 'journey', 'import'] as const;
export const EVENT_PROPERTY_TYPE_VALUES = [
  'string',
  'number',
  'boolean',
  'datetime',
  'money',
  'id',
  'enum',
  'string_list',
  'object',
] as const;

const Timestamp = z.iso.datetime();
const JsonObject = z.record(z.string(), z.unknown());
const AttributeKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const CustomerRef = z.string().min(1).max(300);

// ---------------------------------------------------------------------------------------------
// §5.1 automation settings

const ChannelKey = z.enum(['email', 'sms', 'push', 'whatsapp', 'viber']);
const HourMinute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const QuietHoursWindowSchema = z.object({
  enabled: z.boolean(),
  start: HourMinute.optional(),
  end: HourMinute.optional(),
  days: z.array(z.number().int().min(1).max(7)).max(7).optional(),
});
export const QuietHoursSchema = z.partialRecord(ChannelKey, QuietHoursWindowSchema);
export const SandboxAllowlistSchema = z.object({
  emails: z.array(z.email().max(254)).max(200),
  domains: z
    .array(
      z
        .string()
        .max(253)
        .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/),
    )
    .max(200),
  phones: z.array(z.string().regex(/^\+[1-9]\d{6,14}$/)).max(200),
});
export const PreferenceCenterSchema = z.object({
  mode: z.enum(['hosted', 'headless']),
  headless_url: z.url().max(2048).nullable(),
  show_global_unsubscribe: z.boolean(),
  logo_asset_id: z.string().max(40).nullable(),
  accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
});
const DoubleOptInRule = z.object({
  mode: z.enum(['always', 'never', 'countries']),
  countries: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .max(250)
    .optional(),
});
export const DoubleOptInSchema = z.partialRecord(
  z.enum(['email', 'sms', 'whatsapp', 'viber']),
  DoubleOptInRule,
);
export const AutoCaptureSchema = z.object({
  enabled: z.boolean(),
  events: z.record(z.string(), z.enum(['server', 'client', 'both'])),
});
export const TrackingHealthThresholdsSchema = z.object({
  order_session_link_pct: z.number().min(0).max(100),
  min_daily_sessions: z.number().int().min(0),
  schema_mismatch_pct: z.number().min(0).max(100),
});
export const SunsetPolicySchema = z.object({
  enabled: z.boolean(),
  action: z.enum(['exclude_marketing', 'unsubscribe']),
});
export const ProfileTraitSettingsSchema = z.object({
  rfm_window_days: z.number().int().min(30).max(1095),
  favorite_window_days: z.number().int().min(30).max(1095),
  engaged_days: z.number().int().min(7).max(365),
});
export const ChannelLocalePolicySchema = z.record(
  z.string(),
  z.object({ mode: z.enum(['recipient', 'always']), locale: z.string().max(35).optional() }),
);
const TemplateVariableValue = z.union([
  z.string().max(1000),
  z.record(z.string().max(35), z.string().max(1000)),
]);
export const TemplateVariablesSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  TemplateVariableValue,
);
const UtmDefaults = z.record(z.string().regex(/^utm_[a-z]+$/), z.string().max(500));

export const AutomationSettingsSchema = z.object({
  tracking_consent_mode: z.enum(['required', 'implied', 'disabled']),
  event_retention_days: z.number().int(),
  message_body_retention_days: z.number().int(),
  auto_register_events: z.boolean(),
  auto_register_attributes: z.boolean(),
  bot_filtering_enabled: z.boolean(),
  auto_capture: AutoCaptureSchema,
  tracking_health_thresholds: TrackingHealthThresholdsSchema,
  attribution_click_window_hours: z.number().int(),
  attribution_open_window_hours: z.number().int(),
  attribution_event: z.enum(['order_created', 'order_paid']),
  attribution_include_transactional: z.boolean(),
  /** IANA timezone; null = the store timezone. */
  default_timezone_fallback: z.string().nullable(),
  quiet_hours: QuietHoursSchema,
  send_time_default_hour: z.number().int(),
  sandbox_allowlist: SandboxAllowlistSchema,
  is_marketing_paused: z.boolean(),
  link_tracking_default: z.boolean(),
  open_tracking_default: z.boolean(),
  utm_defaults: UtmDefaults,
  preference_center: PreferenceCenterSchema,
  one_click_unsubscribe_scope: z.enum(['topic', 'all_marketing']),
  double_opt_in: DoubleOptInSchema,
  sunset_policy: SunsetPolicySchema,
  profile_trait_settings: ProfileTraitSettingsSchema,
  /** Null = the store's default currency. */
  reporting_currency: z.string().nullable(),
  channel_locale_policy: ChannelLocalePolicySchema,
  template_variables: TemplateVariablesSchema,
  version: z.number().int(),
  updated_at: Timestamp,
});
export type AutomationSettings = z.infer<typeof AutomationSettingsSchema>;

/** The settings fields that also need `automations:write` (§9.8). */
export const TRACKING_SETTINGS_FIELDS = [
  'tracking_consent_mode',
  'event_retention_days',
  'auto_register_events',
  'auto_register_attributes',
  'bot_filtering_enabled',
  'auto_capture',
  'tracking_health_thresholds',
] as const;

export const automationSettingsGet = registry.define({
  name: 'automation_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get automation settings',
  summary:
    'The tracking, messaging and attribution settings of the environment (F19 §5.1), created with the defaults on first read.',
  input: z.object({}),
  output: AutomationSettingsSchema,
  permissions: ['messages:read'],
  http: { path: '/automation-settings' },
});

export const automationSettingsUpdate = registry.define({
  name: 'automation_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update automation settings',
  summary:
    'Changes the settings given; objects replace the stored object. Tracking and retention fields (`tracking_consent_mode`, `event_retention_days`, `auto_register_*`, `bot_filtering_enabled`, `auto_capture`, `tracking_health_thresholds`) also need `automations:write`.',
  input: z.object({
    tracking_consent_mode: z.enum(['required', 'implied', 'disabled']).optional(),
    event_retention_days: z.number().int().min(90).max(760).optional(),
    message_body_retention_days: z.number().int().min(7).max(90).optional(),
    auto_register_events: z.boolean().optional(),
    auto_register_attributes: z.boolean().optional(),
    bot_filtering_enabled: z.boolean().optional(),
    auto_capture: AutoCaptureSchema.optional(),
    tracking_health_thresholds: TrackingHealthThresholdsSchema.optional(),
    attribution_click_window_hours: z.number().int().min(1).max(720).optional(),
    attribution_open_window_hours: z.number().int().min(0).max(168).optional(),
    attribution_event: z.enum(['order_created', 'order_paid']).optional(),
    attribution_include_transactional: z.boolean().optional(),
    default_timezone_fallback: z.string().max(64).nullable().optional(),
    quiet_hours: QuietHoursSchema.optional(),
    send_time_default_hour: z.number().int().min(0).max(23).optional(),
    sandbox_allowlist: SandboxAllowlistSchema.optional(),
    is_marketing_paused: z.boolean().optional(),
    link_tracking_default: z.boolean().optional(),
    open_tracking_default: z.boolean().optional(),
    utm_defaults: UtmDefaults.optional(),
    preference_center: PreferenceCenterSchema.optional(),
    one_click_unsubscribe_scope: z.enum(['topic', 'all_marketing']).optional(),
    double_opt_in: DoubleOptInSchema.optional(),
    sunset_policy: SunsetPolicySchema.optional(),
    profile_trait_settings: ProfileTraitSettingsSchema.optional(),
    reporting_currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional(),
    channel_locale_policy: ChannelLocalePolicySchema.optional(),
    template_variables: TemplateVariablesSchema.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: AutomationSettingsSchema,
  permissions: ['messages:configure'],
  http: { path: '/automation-settings' },
  supportsExpectedVersion: true,
});

// ---------------------------------------------------------------------------------------------
// §5.5 customer attribute definitions

const EnumOption = z.object({
  value: z.string().min(1).max(100),
  label: z.string().min(1).max(120),
});

export const AttributeDefinitionSchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  data_type: z.enum(ATTRIBUTE_DATA_TYPE_VALUES),
  enum_options: z.array(EnumOption).nullable(),
  is_pii: z.boolean(),
  is_writable_from_storefront: z.boolean(),
  is_writable_by_customer: z.boolean(),
  status: z.enum(ATTRIBUTE_DEFINITION_STATUS_VALUES),
  default_value: z.unknown().nullable(),
  usage_count: z.number().int(),
  /** BR-F19-06: once a profile holds a value or anything references it, `data_type` is fixed. */
  is_type_locked: z.boolean(),
  sort: z.number().int(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type AttributeDefinition = z.infer<typeof AttributeDefinitionSchema>;

const attributeWritable = {
  label: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  data_type: z.enum(ATTRIBUTE_DATA_TYPE_VALUES),
  enum_options: z.array(EnumOption).max(MAX_ENUM_OPTIONS).nullable().optional(),
  is_pii: z.boolean().optional(),
  is_writable_from_storefront: z.boolean().optional(),
  is_writable_by_customer: z.boolean().optional(),
  default_value: z.unknown().optional(),
  sort: z.number().int().min(0).max(1_000_000).optional(),
};

export const attributeDefinitionList = registry.define({
  name: 'attribute_definition.list',
  surface: 'admin',
  kind: 'list',
  title: 'List profile attribute definitions',
  summary:
    'Custom profile attributes (F19 §5.5) by sort order. `status` and `data_type` narrow the list; `search` matches key and label.',
  input: listInput({
    status: z.enum(ATTRIBUTE_DEFINITION_STATUS_VALUES).optional(),
    data_type: z.enum(ATTRIBUTE_DATA_TYPE_VALUES).optional(),
  }),
  output: listOutput(AttributeDefinitionSchema),
  permissions: ['automations:read'],
});

export const attributeDefinitionGet = registry.define({
  name: 'attribute_definition.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a profile attribute definition',
  summary: 'One custom profile attribute by key.',
  input: z.object({ key: AttributeKey }),
  output: AttributeDefinitionSchema,
  permissions: ['automations:read'],
  http: { path: '/attribute-definition/{key}' },
});

export const attributeDefinitionCreate = registry.define({
  name: 'attribute_definition.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a profile attribute definition',
  summary:
    'A typed custom profile attribute usable in segments, conditions, templates (`customer.attributes.<key>`) and identify traits. Keys are `^[a-z][a-z0-9_]{0,63}$` and must not be reserved (BR-F19-05). At most 200 non-archived definitions.',
  input: z.object({ key: AttributeKey, ...attributeWritable }),
  output: AttributeDefinitionSchema,
  permissions: ['automations:write'],
});

export const attributeDefinitionUpdate = registry.define({
  name: 'attribute_definition.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a profile attribute definition',
  summary:
    'Changes label, description, enum options, flags, default value, sort or status (`active` approves an inferred attribute or restores an archived one). `data_type` cannot change once a profile holds a value (BR-F19-06).',
  input: z.object({
    key: AttributeKey,
    ...attributeWritable,
    label: attributeWritable.label.optional(),
    data_type: attributeWritable.data_type.optional(),
    status: z.enum(['active', 'archived']).optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: AttributeDefinitionSchema,
  permissions: ['automations:write'],
  http: { path: '/attribute-definition/{key}' },
  supportsExpectedVersion: true,
});

export const attributeDefinitionArchive = registry.define({
  name: 'attribute_definition.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive a profile attribute definition',
  summary:
    'Archived attributes keep the stored values but are no longer offered in builders, accepted in identify traits or written by journeys.',
  input: z.object({ key: AttributeKey }),
  output: AttributeDefinitionSchema,
  permissions: ['automations:write'],
  http: { path: '/attribute-definition/{key}/archive' },
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// §5.6 event definitions (evd)

export const EventPropertySchema = z.object({
  type: z.enum(EVENT_PROPERTY_TYPE_VALUES),
  required: z.boolean().optional(),
  description: z.string().max(500).optional(),
  /** `id` properties: the public id prefix (`prd`). */
  id_prefix: z
    .string()
    .regex(/^[a-z]{2,5}$/)
    .optional(),
  /** `enum` properties. */
  values: z.array(z.string().min(1).max(100)).min(1).max(200).optional(),
  /** `number` properties. */
  min: z.number().optional(),
  max: z.number().optional(),
  /** `string` properties. */
  max_length: z.number().int().min(1).max(32_768).optional(),
  /** BR-F19-16: stripped from events on GDPR erasure. */
  is_pii: z.boolean().optional(),
});
export const PropertiesSchemaSchema = z.object({
  properties: z
    .record(z.string().regex(/^[a-z_][a-z0-9_]{0,63}$/), EventPropertySchema)
    .refine((value) => Object.keys(value).length <= 100, { error: 'at most 100 properties' }),
  additional_properties: z.boolean(),
});
export type PropertiesSchema = z.infer<typeof PropertiesSchemaSchema>;

export const EventDefinitionSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(EVENT_DEFINITION_KIND_VALUES),
  display_name: z.string(),
  description: z.string().nullable(),
  status: z.enum(EVENT_DEFINITION_STATUS_VALUES),
  is_system: z.boolean(),
  properties_schema: PropertiesSchemaSchema,
  enforcement: z.enum(EVENT_ENFORCEMENT_VALUES),
  allowed_sources: z.array(z.enum(EVENT_SOURCE_VALUES)),
  first_seen_at: Timestamp.nullable(),
  last_seen_at: Timestamp.nullable(),
  volume_30d: z.number().int(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type TrackedEventDefinition = z.infer<typeof EventDefinitionSchema>;

const EventDefinitionRef = z.string().min(1).max(100);
const eventWritable = {
  display_name: z.string().min(1).max(120),
  description: z.string().max(1000).nullable().optional(),
  properties_schema: PropertiesSchemaSchema.optional(),
  enforcement: z.enum(EVENT_ENFORCEMENT_VALUES).optional(),
  allowed_sources: z.array(z.enum(EVENT_SOURCE_VALUES)).min(1).max(4).optional(),
};

export const eventDefinitionList = registry.define({
  name: 'event_definition.list',
  surface: 'admin',
  kind: 'list',
  title: 'List event definitions',
  summary:
    'The event schema registry (F19 §5.6): standard behavioural events, projected domain events and custom events. `kind` and `status` narrow the list; `search` matches name and display name.',
  input: listInput({
    kind: z.enum(EVENT_DEFINITION_KIND_VALUES).optional(),
    status: z.enum(EVENT_DEFINITION_STATUS_VALUES).optional(),
  }),
  output: listOutput(EventDefinitionSchema),
  permissions: ['automations:read'],
});

export const eventDefinitionGet = registry.define({
  name: 'event_definition.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an event definition',
  summary: 'One event definition by id (`evd_…`) or name (`name:quiz_completed`).',
  input: z.object({ id: EventDefinitionRef }),
  output: EventDefinitionSchema,
  permissions: ['automations:read'],
});

export const eventDefinitionCreate = registry.define({
  name: 'event_definition.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an event definition',
  summary:
    'Registers a custom event name (`^[a-z][a-z0-9_]{0,63}$`; names with a dot are reserved, TRACK_RESERVED_NAME) and its property schema, so builders offer property pickers and ingestion validates it (`enforcement`). At most 1 000 definitions.',
  input: z.object({ name: z.string().min(1).max(64), ...eventWritable }),
  output: EventDefinitionSchema,
  permissions: ['automations:write'],
});

export const eventDefinitionUpdate = registry.define({
  name: 'event_definition.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an event definition',
  summary:
    'Changes display name, description, property schema, enforcement or allowed sources. An inferred definition becomes active (`status: active`). The property schema of a system definition is fixed.',
  input: z.object({
    id: EventDefinitionRef,
    ...eventWritable,
    display_name: eventWritable.display_name.optional(),
    status: z.literal('active').optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: EventDefinitionSchema,
  permissions: ['automations:write'],
  supportsExpectedVersion: true,
});

export const eventDefinitionBlock = registry.define({
  name: 'event_definition.block',
  surface: 'admin',
  kind: 'action',
  title: 'Block an event',
  summary: 'Events with a blocked name are dropped at ingestion (TRACK_EVENT_BLOCKED).',
  input: z.object({ id: EventDefinitionRef }),
  output: EventDefinitionSchema,
  permissions: ['automations:write'],
  idempotent: true,
});

export const eventDefinitionUnblock = registry.define({
  name: 'event_definition.unblock',
  surface: 'admin',
  kind: 'action',
  title: 'Unblock an event',
  summary: 'A blocked event name is accepted again.',
  input: z.object({ id: EventDefinitionRef }),
  output: EventDefinitionSchema,
  permissions: ['automations:write'],
  idempotent: true,
});

export const eventDefinitionValidate = registry.define({
  name: 'event_definition.validate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate event properties',
  summary:
    'Checks a sample payload against the event schema the way ingestion does (§8.2.1): `missing` required properties, `mismatched` types and `unknown` properties when additional properties are not allowed. With `enforcement = reject` an invalid payload would be rejected with TRACK_SCHEMA_MISMATCH.',
  input: z.object({ id: EventDefinitionRef, properties: JsonObject }),
  output: z.object({
    valid: z.boolean(),
    outcome: z.enum(['accepted', 'warning', 'rejected']),
    missing: z.array(z.string()),
    mismatched: z.array(z.object({ property: z.string(), expected: z.string() })),
    unknown: z.array(z.string()),
  }),
  permissions: ['automations:read'],
  http: { method: 'POST', path: '/event-definition/{id}/validate' },
});

// ---------------------------------------------------------------------------------------------
// §5.3 person profile (§9.2)

export const ProfileSchema = z.object({
  attributes: JsonObject,
  traits: JsonObject,
  timezone: z.string().nullable(),
  timezone_source: z.enum(['explicit', 'device', 'address', 'ip', 'fallback']).nullable(),
  locale: z.string().nullable(),
  first_seen_at: Timestamp.nullable(),
  last_seen_at: Timestamp.nullable(),
  last_order_at: Timestamp.nullable(),
  orders_count: z.number().int(),
  ltv_reporting_amount: z.string(),
  aov_reporting_amount: z.string().nullable(),
  rfm_segment: z.string().nullable(),
  rfm_score: z.string().nullable(),
  predicted_next_order_at: Timestamp.nullable(),
  engagement_status: z.enum(['new', 'engaged', 'at_risk', 'unengaged', 'sunset']),
  last_email_open_at: Timestamp.nullable(),
  last_email_click_at: Timestamp.nullable(),
  best_send_hour: z.number().int().nullable(),
  is_test_profile: z.boolean(),
  traits_computed_at: Timestamp.nullable(),
  version: z.number().int(),
  updated_at: Timestamp.nullable(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const PersonSchema = z.object({
  customer_id: z.string(),
  customer: z.object({
    email: z.string().nullable(),
    phone: z.string().nullable(),
    first_name: z.string().nullable(),
    last_name: z.string().nullable(),
    locale: z.string().nullable(),
    is_guest_profile: z.boolean(),
    status: z.string(),
    created_at: Timestamp,
  }),
  profile: ProfileSchema,
});
export type Person = z.infer<typeof PersonSchema>;

export const personGet = registry.define({
  name: 'person.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a person',
  summary:
    'A customer with their F19 profile: custom attributes, computed traits, timezone, locale and engagement (F19 §5.3). Accepts `cus_…`, `email:<address>` or `ext:<reference>`. PII attributes are masked without `customers:read`.',
  input: z.object({ id: CustomerRef }),
  output: PersonSchema,
  permissions: ['customers:read'],
});

export const personUpdateAttributes = registry.define({
  name: 'person.update_attributes',
  surface: 'admin',
  kind: 'update',
  title: "Update a person's attributes",
  summary:
    'Sets (`set`) and removes (`unset`) custom profile attributes. Values are checked against their definition (ATTRIBUTE_TYPE_MISMATCH); archived or unknown keys are INVALID; computed traits are read-only (BR-F19-07). Emits `profile.updated`.',
  input: z.object({
    id: CustomerRef,
    set: JsonObject.optional(),
    unset: z.array(z.string().max(64)).max(200).optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: PersonSchema,
  permissions: ['customers:write'],
  http: { method: 'POST', path: '/person/{id}/attributes' },
  supportsExpectedVersion: true,
});

export const personSetTestProfile = registry.define({
  name: 'person.set_test_profile',
  surface: 'admin',
  kind: 'action',
  title: 'Mark a person as a test profile',
  summary:
    'Test profiles may receive test enrollments and simulations and are left out of analytics.',
  input: z.object({ id: CustomerRef, is_test_profile: z.boolean() }),
  output: PersonSchema,
  permissions: ['automations:write'],
  idempotent: true,
});

/** F19 §10.1 `profile.updated`. PII attributes are left out of `changes`. */
export const profileUpdated = eventRegistry.define({
  type: 'profile.updated',
  emitterModule: 'F19',
  subjectType: 'customer',
  description:
    'A custom attribute or tracked trait of a profile changed; `changes` keys are `custom.<key>` and `trait.<key>`.',
  data: z.object({
    customer_id: z.string(),
    changes: z.record(z.string(), z.tuple([z.unknown(), z.unknown()])),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    changes: { 'custom.skin_type': ['oily', 'dry'] },
  },
  requiredPermission: 'customers:read',
});
