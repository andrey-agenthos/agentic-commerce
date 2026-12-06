// F10 §9.2 warehouses (slice F10.1) and their events (§10.1). Handlers: apps/api/src/warehouses.
// Channel assignment, stock and the rest of F10 add their operations in later slices.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_WAREHOUSE_BULK = 100;
export const MAX_WAREHOUSE_HOLIDAYS = 400;
export const MAX_OPENING_EXCEPTIONS = 366;
export const MAX_INTERVALS_PER_DAY = 4;
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const WAREHOUSE_CC_OPTIONS = ['disabled', 'local_stock', 'all_warehouses'] as const;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `wh_…`, `slug:<slug>` or `ext:<external_reference>` (BR-F10-07). */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

export const WarehouseAddressSchema = z.object({
  street_address_1: z.string().min(1).max(256),
  street_address_2: z.string().max(256).nullable().optional(),
  city: z.string().min(1).max(256),
  city_area: z.string().max(128).nullable().optional(),
  postal_code: z.string().max(20).nullable().optional(),
  country: z.string().length(2),
  country_area: z.string().max(128).nullable().optional(),
});

export const WarehouseTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  pickup_instructions: z.string().nullable(),
  opening_hours_note: z.string().nullable(),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  is_outdated: z.boolean(),
});

export const WarehouseSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  address: Json,
  country: z.string().nullable(),
  country_area: z.string().nullable(),
  postal_code: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  is_active: z.boolean(),
  is_private: z.boolean(),
  is_shipping_enabled: z.boolean(),
  click_and_collect_option: z.enum(WAREHOUSE_CC_OPTIONS),
  pickup_instructions: z.string().nullable(),
  pickup_ready_minutes: z.number().int().nullable(),
  pickup_hold_days: z.number().int().nullable(),
  opening_hours: Json,
  timezone: z.string(),
  fulfillment_cutoff_time: z.string().nullable(),
  processing_days: z.number().int(),
  business_days: z.array(z.number().int()),
  holidays: z.array(Json),
  external_reference: z.string().nullable(),
  translations: z.array(WarehouseTranslationSchema),
  /** The channels the warehouse serves with its priority there (F10.2). */
  channels: z.array(z.object({ id: z.string(), sort: z.number().int() })),
  /** BR-F10-07a; stays empty until F17 shipping zones exist. */
  readiness: z.object({ warnings: z.array(Json) }),
  /** Σ over the stock rows of the warehouse (F10.3). */
  stock_summary: z.object({
    sku_count: z.number().int(),
    units_on_hand: z.number().int(),
    units_allocated: z.number().int(),
  }),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  deleted_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Warehouse = z.infer<typeof WarehouseSchema>;

const WritableFields = {
  name: z.string().min(1).max(250),
  slug: z.string().min(1).max(255),
  description: Nullable(z.string().max(2000)),
  address: WarehouseAddressSchema,
  latitude: Nullable(z.number().min(-90).max(90)),
  longitude: Nullable(z.number().min(-180).max(180)),
  email: Nullable(z.string().max(254)),
  phone: Nullable(z.string().max(40)),
  is_active: z.boolean(),
  is_private: z.boolean(),
  is_shipping_enabled: z.boolean(),
  click_and_collect_option: z.enum(WAREHOUSE_CC_OPTIONS),
  pickup_instructions: Nullable(z.string().max(2000)),
  pickup_ready_minutes: Nullable(z.number().int().min(0).max(20_160)),
  pickup_hold_days: Nullable(z.number().int().min(1).max(60)),
  opening_hours: Json,
  timezone: z.string().min(1).max(64),
  fulfillment_cutoff_time: Nullable(z.string().max(8)),
  processing_days: z.number().int().min(0).max(30),
  business_days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  holidays: z.array(Json).max(MAX_WAREHOUSE_HOLIDAYS),
  external_reference: Nullable(z.string().max(255)),
  metadata: Json,
  private_metadata: Json,
};
const { name: NameField, address: AddressField, ...RequiredShape } = WritableFields;
/** Every other writable field is optional on create (defaults apply) and on update (kept). */
const OptionalWritable = Object.fromEntries(
  Object.entries(RequiredShape).map(([key, schema]) => [key, schema.optional()]),
) as { [K in keyof typeof RequiredShape]: z.ZodOptional<(typeof RequiredShape)[K]> };

const TranslateFields = {
  name: Nullable(z.string().max(250)),
  pickup_instructions: Nullable(z.string().max(2000)),
  opening_hours_note: Nullable(z.string().max(500)),
  translated_by: z.enum(['human', 'machine']).optional(),
  status: z.enum(['draft', 'published']).optional(),
};

export const warehouseList = registry.define({
  name: 'warehouse.list',
  surface: 'admin',
  kind: 'list',
  title: 'List warehouses',
  summary:
    'Warehouses by name by default. Filter by is_active, is_private, is_shipping_enabled, click_and_collect_option, country, channel_id (warehouses assigned to a channel) and has_stock_of_variant_id (warehouses holding on-hand stock of a variant); `search` matches name, slug, city and external reference; sort by name, created_at or updated_at.',
  input: listInput(),
  output: listOutput(WarehouseSchema),
  permissions: ['warehouses:read'],
});

export const warehouseGet = registry.define({
  name: 'warehouse.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a warehouse',
  summary: 'One warehouse by id, `slug:<slug>` or `ext:<external_reference>`.',
  input: z.object({ id: Reference }),
  output: WarehouseSchema,
  permissions: ['warehouses:read'],
});

export const warehouseCreate = registry.define({
  name: 'warehouse.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a warehouse',
  summary:
    'Creates a stock location. The slug comes from the name when omitted. Name, slug and external reference are unique per environment. A click & collect warehouse needs regular opening hours (PICKUP_HOURS_REQUIRED) and a private warehouse cannot offer click & collect.',
  input: z.object({
    name: NameField,
    address: AddressField,
    ...OptionalWritable,
    /** Channels to serve, appended last in each channel's order (F10.2). */
    channel_ids: z.array(z.string().min(1).max(300)).max(200).optional(),
    translations: z
      .array(z.object({ locale: Locale, ...TranslateFields }))
      .max(50)
      .optional(),
  }),
  output: WarehouseSchema,
  permissions: ['warehouses:write'],
});

export const warehouseUpdate = registry.define({
  name: 'warehouse.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a warehouse',
  summary:
    'Changes fields of a warehouse. `expected_version` guards against concurrent edits (CONFLICT). Use warehouse.set_active to deactivate.',
  input: z.object({
    id: Reference,
    name: NameField.optional(),
    address: AddressField.optional(),
    ...OptionalWritable,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: WarehouseSchema,
  permissions: ['warehouses:write'],
});

export const warehouseSetActive = registry.define({
  name: 'warehouse.set_active',
  surface: 'admin',
  kind: 'action',
  title: 'Activate or deactivate a warehouse',
  summary:
    'An inactive warehouse is excluded from availability, reservations, allocation and pickup lists; existing allocations stay.',
  input: z.object({ id: Reference, is_active: z.boolean() }),
  output: WarehouseSchema,
  permissions: ['warehouses:write'],
  idempotent: true,
});

export const WarehouseBlockerSchema = z.object({
  type: z.string(),
  count: z.number().int().optional(),
  ids: z.array(z.string()).optional(),
});

export const warehouseDelete = registry.define({
  name: 'warehouse.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a warehouse',
  summary:
    'Soft-deletes a warehouse. Fails with DEPENDENCY and `details.blockers` while it holds stock or is part of an open transfer, stocktake or fulfillment.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['warehouses:delete'],
  destructive: true,
});

export const warehouseBulkDelete = registry.define({
  name: 'warehouse.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete warehouses in bulk',
  summary: 'Soft-deletes up to 100 warehouses. Each result carries its own error and blockers.',
  input: z.object({ ids: z.array(Reference).min(1).max(MAX_WAREHOUSE_BULK) }),
  output: z.object({
    results: z.array(
      z.object({
        id: z.string(),
        deleted: z.boolean(),
        error: z
          .object({
            code: z.string(),
            blockers: z.array(WarehouseBlockerSchema).optional(),
          })
          .optional(),
      }),
    ),
  }),
  permissions: ['warehouses:delete'],
  destructive: true,
  bulk: true,
});

export const warehouseTranslate = registry.define({
  name: 'warehouse.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a warehouse',
  summary:
    'Sets the shopper-facing name, pickup instructions and opening hours note for one enabled locale; omitted fields stay, null clears.',
  input: z.object({ id: Reference, locale: Locale, ...TranslateFields }),
  output: WarehouseSchema,
  permissions: ['translations:write'],
  idempotent: true,
});

export const warehouseApplyHolidayTemplate = registry.define({
  name: 'warehouse.apply_holiday_template',
  surface: 'admin',
  kind: 'action',
  title: 'Apply a holiday template',
  summary:
    'Adds the public holidays of a country for a year as fixed-date non-shipping days; dates already listed are kept. Templates exist for BA, HR, RS and DE.',
  input: z.object({
    id: Reference,
    country: z.string().length(2),
    year: z.number().int().min(2020).max(2100),
  }),
  output: WarehouseSchema,
  permissions: ['warehouses:write'],
  idempotent: true,
});

export const warehouseGeocode = registry.define({
  name: 'warehouse.geocode',
  surface: 'admin',
  kind: 'action',
  title: 'Geocode a warehouse address',
  summary:
    'Looks up latitude and longitude of the address with the connected geocoder (F24). Fails with INTEGRATION_UNAVAILABLE while none is connected.',
  input: z.object({ id: Reference }),
  output: z.object({
    latitude: z.number(),
    longitude: z.number(),
    precision: z.enum(['rooftop', 'street', 'postal_code', 'city']),
  }),
  permissions: ['warehouses:write'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const WarehouseEventSchema = WarehouseSchema.omit({
  private_metadata: true,
  readiness: true,
  stock_summary: true,
  channels: true,
});

const SAMPLE_WAREHOUSE = {
  id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Banja Luka main warehouse',
  slug: 'banja-luka-main-warehouse',
  description: null,
  address: {
    street_address_1: 'Kralja Petra I 12',
    city: 'Banja Luka',
    postal_code: '78000',
    country: 'BA',
  },
  country: 'BA',
  country_area: null,
  postal_code: '78000',
  latitude: null,
  longitude: null,
  email: null,
  phone: null,
  is_active: true,
  is_private: false,
  is_shipping_enabled: true,
  click_and_collect_option: 'disabled' as const,
  pickup_instructions: null,
  pickup_ready_minutes: 120,
  pickup_hold_days: 7,
  opening_hours: {},
  timezone: 'Europe/Sarajevo',
  fulfillment_cutoff_time: null,
  processing_days: 1,
  business_days: [1, 2, 3, 4, 5],
  holidays: [],
  external_reference: null,
  translations: [],
  metadata: {},
  version: 1,
  deleted_at: null,
  created_at: '2026-12-06T10:00:00.000Z',
  updated_at: '2026-12-06T10:00:00.000Z',
};

export const warehouseCreated = eventRegistry.define({
  type: 'warehouse.created',
  emitterModule: 'F10',
  subjectType: 'warehouse',
  description: 'A warehouse was created.',
  data: WarehouseEventSchema,
  sample: SAMPLE_WAREHOUSE,
  requiredPermission: 'warehouses:read',
});
export const warehouseUpdated = eventRegistry.define({
  type: 'warehouse.updated',
  emitterModule: 'F10',
  subjectType: 'warehouse',
  description:
    'A warehouse changed (fields, activation, holidays, coordinates or translation); `changes` lists the fields.',
  data: WarehouseEventSchema,
  sample: SAMPLE_WAREHOUSE,
  requiredPermission: 'warehouses:read',
});
export const warehouseDeleted = eventRegistry.define({
  type: 'warehouse.deleted',
  emitterModule: 'F10',
  subjectType: 'warehouse',
  description: 'A warehouse was soft-deleted.',
  data: z.object({
    id: z.string(),
    name: z.string(),
    external_reference: z.string().nullable(),
  }),
  sample: {
    id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
    name: 'Banja Luka main warehouse',
    external_reference: null,
  },
  requiredPermission: 'warehouses:read',
});
