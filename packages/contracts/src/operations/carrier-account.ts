// F17 §9.4 carrier accounts (slice F17.7): the binding of a carrier to an F24 integration
// connection (or an app for `custom_app`), its services, label defaults and health, plus the
// events of §10.1. Handlers: apps/api/src/shipping/carriers.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const CARRIER_MODES = ['test', 'live'] as const;
export const CARRIER_LABEL_FORMATS = ['pdf', 'zpl', 'png'] as const;
export const CARRIER_LABEL_SIZES = ['a4', 'a6', '4x6'] as const;
export const CARRIER_SENDER_SOURCES = ['warehouse', 'custom'] as const;
export const CARRIER_HEALTH = ['unknown', 'ok', 'degraded', 'failing'] as const;
export const CARRIER_SERVICE_FULFILLMENT = ['ship_to_address', 'pickup_point'] as const;
export const MAX_CARRIER_ACCOUNTS = 50;
export const MAX_CARRIER_SERVICES = 100;
/** The key of carriers implemented by an app through the `carrier.*` sync extension points. */
export const CUSTOM_APP_CARRIER = 'custom_app';

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Reference = z.string().min(1).max(300);

const ParcelLimits = z.object({
  length_mm: z.number().nonnegative().optional(),
  width_mm: z.number().nonnegative().optional(),
  height_mm: z.number().nonnegative().optional(),
  weight_grams: z.number().nonnegative().optional(),
});

/** §5.12.1 one service of a carrier account. */
export const CarrierServiceSchema = z.object({
  code: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  fulfillment_type: z.enum(CARRIER_SERVICE_FULFILLMENT),
  supports_cod: z.boolean(),
  supports_insurance: z.boolean(),
  supports_return: z.boolean(),
  max_parcel: ParcelLimits.nullable().optional(),
  package_sizes: z
    .array(
      z.object({
        code: z.string(),
        length_mm: z.number(),
        width_mm: z.number(),
        height_mm: z.number(),
      }),
    )
    .optional(),
  default_package_id: z.string().nullable().optional(),
});
export type CarrierService = z.infer<typeof CarrierServiceSchema>;

/** §5.12 `capabilities`, reported by the adapter's describe (read-only). */
export const CarrierCapabilitiesSchema = z.object({
  rates: z.boolean(),
  labels: z.boolean(),
  multi_parcel: z.boolean(),
  void: z.boolean(),
  return_labels: z.boolean(),
  tracking_webhook: z.boolean(),
  tracking_poll: z.boolean(),
  pickup_points: z.boolean(),
  pickup_points_sync: z.boolean(),
  cod: z.boolean(),
  insurance: z.boolean(),
  label_formats: z.array(z.string()),
});
export type CarrierCapabilities = z.infer<typeof CarrierCapabilitiesSchema>;

/** Address value object (01 §5.1) of a custom sender. */
export const CarrierSenderAddress = z.object({
  company_name: Nullable(z.string().max(256)),
  first_name: Nullable(z.string().max(256)),
  last_name: Nullable(z.string().max(256)),
  street_address_1: z.string().min(1).max(256),
  street_address_2: Nullable(z.string().max(256)),
  city: z.string().min(1).max(256),
  postal_code: Nullable(z.string().max(20)),
  country: z.string().length(2),
  country_area: Nullable(z.string().max(128)),
  phone: Nullable(z.string().max(32)),
  email: Nullable(z.string().max(254)),
});

export const CarrierAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  carrier: z.string(),
  integration_connection_id: z.string().nullable(),
  app_id: z.string().nullable(),
  mode: z.enum(CARRIER_MODES),
  account_number: z.string().nullable(),
  is_active: z.boolean(),
  services: z.array(CarrierServiceSchema),
  capabilities: CarrierCapabilitiesSchema,
  default_label_format: z.enum(CARRIER_LABEL_FORMATS),
  default_label_size: z.enum(CARRIER_LABEL_SIZES),
  sender_address_source: z.enum(CARRIER_SENDER_SOURCES),
  custom_sender_address: Json.nullable(),
  dim_divisor: z.number().int(),
  tracking_poll_interval_minutes: z.number().int(),
  rate_cache_ttl_seconds: z.number().int(),
  health_status: z.enum(CARRIER_HEALTH),
  last_health_check_at: z.string().nullable(),
  last_error: z.string().nullable(),
  /** Shipping methods that use the account (§12.5 "Methods using"). */
  method_count: z.number().int(),
  /** The pickup point network the account searches and syncs (F17.9); null without pickup points. */
  pickup_point_provider: z.string().nullable(),
  metadata: Json,
  private_metadata: Json.optional(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CarrierAccount = z.infer<typeof CarrierAccountSchema>;

/** A service toggle of `carrier_account.update`: code of a described service, enabled, default package. */
export const CarrierServiceInput = z.object({
  code: z.string().min(1).max(100),
  enabled: z.boolean().optional(),
  default_package_id: Nullable(z.string().min(1).max(300)),
});

const SettingsInput = {
  account_number: Nullable(z.string().max(64)),
  is_active: z.boolean().optional(),
  default_label_format: z.enum(CARRIER_LABEL_FORMATS).optional(),
  default_label_size: z.enum(CARRIER_LABEL_SIZES).optional(),
  sender_address_source: z.enum(CARRIER_SENDER_SOURCES).optional(),
  custom_sender_address: Nullable(CarrierSenderAddress),
  dim_divisor: z.number().int().min(1000).max(10000).optional(),
  tracking_poll_interval_minutes: z.number().int().min(15).max(1440).optional(),
  rate_cache_ttl_seconds: z.number().int().min(0).max(86400).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const carrierAccountList = registry.define({
  name: 'carrier_account.list',
  surface: 'admin',
  kind: 'list',
  title: 'List carrier accounts',
  summary:
    'Carrier accounts by name. Filter by carrier, is_active, health_status and mode; `search` matches the name and the carrier key. Credentials are never returned (they live in the F24 connection).',
  input: listInput(),
  output: listOutput(CarrierAccountSchema),
  permissions: ['shipping:read'],
});

export const carrierAccountGet = registry.define({
  name: 'carrier_account.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a carrier account',
  summary: 'One carrier account with its services, capabilities and health.',
  input: z.object({ id: Reference }),
  output: CarrierAccountSchema,
  permissions: ['shipping:read'],
});

export const carrierAccountCreate = registry.define({
  name: 'carrier_account.create',
  surface: 'admin',
  kind: 'create',
  title: 'Connect a carrier account',
  summary:
    'Binds a carrier to an active F24 shipping connection (`integration_connection_id`; create the connection with its credentials first through `integration_connection.create`) or, for `carrier = custom_app`, to an app. The carrier is the connection’s definition key. The adapter is described (capabilities, services) and its credentials validated: CARRIER_AUTH_FAILED when they are refused, CARRIER_UNAVAILABLE when it does not answer. A non-production environment is always `test`.',
  input: z.object({
    name: z.string().min(1).max(100),
    carrier: z
      .string()
      .regex(/^[a-z0-9_]{2,40}$/)
      .optional(),
    integration_connection_id: Nullable(z.string().min(1).max(300)),
    app_id: Nullable(z.string().min(1).max(300)),
    mode: z.enum(CARRIER_MODES).optional(),
    ...SettingsInput,
  }),
  output: CarrierAccountSchema,
  permissions: ['shipping:carriers'],
});

export const carrierAccountUpdate = registry.define({
  name: 'carrier_account.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a carrier account',
  summary:
    'Changes the name, account number, label defaults, sender address, dimensional divisor, tracking interval and the services (`services` patches described services by code: enabled, default package; an unknown code is CARRIER_SERVICE_UNKNOWN). `refresh: true` describes the adapter again and merges new services.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(100).optional(),
    services: z.array(CarrierServiceInput).max(MAX_CARRIER_SERVICES).optional(),
    refresh: z.boolean().optional(),
    ...SettingsInput,
  }),
  output: CarrierAccountSchema,
  permissions: ['shipping:carriers'],
});

export const carrierAccountTest = registry.define({
  name: 'carrier_account.test',
  surface: 'admin',
  kind: 'action',
  title: 'Test a carrier account',
  summary:
    'Validates the credentials through the adapter and lists its services. Updates the health (`ok` or `failing`) and emits `carrier_account.health_changed` when it changes.',
  input: z.object({ id: Reference }),
  output: z.object({
    ok: z.boolean(),
    latency_ms: z.number().int(),
    error: z.object({ code: z.string(), message: z.string() }).nullable(),
    health_status: z.enum(CARRIER_HEALTH),
    services: z.array(CarrierServiceSchema),
  }),
  permissions: ['shipping:carriers'],
});

export const carrierAccountDelete = registry.define({
  name: 'carrier_account.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a carrier account',
  summary:
    'Deletes the account. Blocked with DEPENDENCY (`details.methods`) while shipping methods use it: detach them first. The F24 connection is kept.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['shipping:carriers'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const CarrierAccountEventSchema = CarrierAccountSchema.omit({
  private_metadata: true,
  method_count: true,
  pickup_point_provider: true,
});

const SAMPLE_ACCOUNT = {
  id: 'cra_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'InPost – main account',
  carrier: 'inpost',
  integration_connection_id: 'con_2KqX7mQ2nWc9RtYb1KzLpE',
  app_id: null,
  mode: 'test' as const,
  account_number: null,
  is_active: true,
  services: [
    {
      code: 'inpost_locker_standard',
      name: 'Paczkomat 24/7',
      enabled: true,
      fulfillment_type: 'pickup_point' as const,
      supports_cod: true,
      supports_insurance: true,
      supports_return: true,
    },
  ],
  capabilities: {
    rates: false,
    labels: true,
    multi_parcel: false,
    void: true,
    return_labels: true,
    tracking_webhook: true,
    tracking_poll: false,
    pickup_points: true,
    pickup_points_sync: true,
    cod: true,
    insurance: false,
    label_formats: ['pdf'],
  },
  default_label_format: 'pdf' as const,
  default_label_size: 'a6' as const,
  sender_address_source: 'warehouse' as const,
  custom_sender_address: null,
  dim_divisor: 5000,
  tracking_poll_interval_minutes: 120,
  rate_cache_ttl_seconds: 600,
  health_status: 'ok' as const,
  last_health_check_at: '2026-12-06T10:00:00.000Z',
  last_error: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-06T10:00:00.000Z',
  updated_at: '2026-12-06T10:00:00.000Z',
};

export const carrierAccountCreated = eventRegistry.define({
  type: 'carrier_account.created',
  emitterModule: 'F17',
  subjectType: 'carrier_account',
  description: 'A carrier account was connected (no secrets).',
  data: CarrierAccountEventSchema,
  sample: SAMPLE_ACCOUNT,
  requiredPermission: 'shipping:read',
});
export const carrierAccountUpdated = eventRegistry.define({
  type: 'carrier_account.updated',
  emitterModule: 'F17',
  subjectType: 'carrier_account',
  description: 'A carrier account changed; `changes` lists the fields.',
  data: CarrierAccountEventSchema,
  sample: SAMPLE_ACCOUNT,
  requiredPermission: 'shipping:read',
});
export const carrierAccountDeleted = eventRegistry.define({
  type: 'carrier_account.deleted',
  emitterModule: 'F17',
  subjectType: 'carrier_account',
  description: 'A carrier account was deleted.',
  data: z.object({ id: z.string(), name: z.string(), carrier: z.string() }),
  sample: { id: 'cra_2KqX7mQ2nWc9RtYb1KzLpE', name: 'InPost – main account', carrier: 'inpost' },
  requiredPermission: 'shipping:read',
});
export const carrierAccountHealthChanged = eventRegistry.define({
  type: 'carrier_account.health_changed',
  emitterModule: 'F17',
  subjectType: 'carrier_account',
  description:
    'The health of a carrier account changed (§7.4): validation, the circuit breaker or a revalidation.',
  data: z.object({
    id: z.string(),
    from: z.enum(CARRIER_HEALTH),
    to: z.enum(CARRIER_HEALTH),
    last_error: z.string().nullable(),
  }),
  sample: { id: 'cra_2KqX7mQ2nWc9RtYb1KzLpE', from: 'ok', to: 'degraded', last_error: null },
  requiredPermission: 'shipping:read',
});
