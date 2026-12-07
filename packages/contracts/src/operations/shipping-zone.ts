// F17 §9.2 shipping zones (slice F17.1) and their events (§10.1). Handlers: apps/api/src/shipping.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_ZONE_COUNTRIES = 250;
export const MAX_ZONE_SUBDIVISIONS = 200;
export const MAX_ZONE_POSTAL_PATTERNS = 500;
export const MAX_ZONES_PER_ENVIRONMENT = 500;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `shz_…` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Ids = z.array(z.string().min(1).max(300)).max(200);

export const ZoneCountryInput = z.object({
  country: z.string().length(2),
  subdivision_codes: z.array(z.string().min(1).max(20)).max(MAX_ZONE_SUBDIVISIONS).optional(),
  postal_include: z.array(z.string().min(1).max(200)).max(MAX_ZONE_POSTAL_PATTERNS).optional(),
  postal_exclude: z.array(z.string().min(1).max(200)).max(MAX_ZONE_POSTAL_PATTERNS).optional(),
});

export const ZoneCountrySchema = z.object({
  country: z.string(),
  subdivision_codes: z.array(z.string()),
  postal_include: z.array(z.string()),
  postal_exclude: z.array(z.string()),
  /** 1 whole country, 2 regions, 3 postal codes (F17 §3). */
  specificity: z.number().int().min(1).max(3),
});

export const ZONE_WARNING_CODES = ['ZONE_COUNTRIES_NOT_IN_CHANNEL', 'NO_WAREHOUSE'] as const;

export const ZoneWarningSchema = z.object({
  code: z.enum(ZONE_WARNING_CODES),
  channel_id: z.string().optional(),
});

export const ShippingZoneSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  is_default: z.boolean(),
  is_active: z.boolean(),
  external_reference: z.string().nullable(),
  countries: z.array(ZoneCountrySchema),
  warehouse_ids: z.array(z.string()),
  channel_ids: z.array(z.string()),
  /** Methods of the zone (F17.2): the count and a summary for the list and detail pages. */
  method_count: z.number().int(),
  methods: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      fulfillment_type: z.string(),
      rate_type: z.string(),
      is_active: z.boolean(),
    }),
  ),
  warnings: z.array(ZoneWarningSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ShippingZone = z.infer<typeof ShippingZoneSchema>;

const ZoneFields = {
  name: z.string().min(1).max(200),
  description: Nullable(z.string().max(1000)),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
  external_reference: Nullable(z.string().max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const shippingZoneList = registry.define({
  name: 'shipping_zone.list',
  surface: 'admin',
  kind: 'list',
  title: 'List shipping zones',
  summary:
    'Shipping zones by name by default. Filter by is_default, is_active, channel_id, warehouse_id and country (zones covering that country); `search` matches the zone name and its country codes; sort by name, created_at or updated_at.',
  input: listInput(),
  output: listOutput(ShippingZoneSchema),
  permissions: ['shipping:read'],
});

export const shippingZoneGet = registry.define({
  name: 'shipping_zone.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a shipping zone',
  summary:
    'One zone by id or `ext:<external_reference>` with countries, warehouses, channels and methods.',
  input: z.object({ id: Reference }),
  output: ShippingZoneSchema,
  permissions: ['shipping:read'],
});

export const shippingZoneCreate = registry.define({
  name: 'shipping_zone.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a shipping zone',
  summary:
    'Creates a zone of up to 250 countries, each optionally narrowed by regions or postal patterns, and assigns it to warehouses and channels. A zone needs a country unless it is the default (rest of world) zone. Two zones of a channel may cover the same country only at different specificity (ZONE_OVERLAP); a channel has one default zone (DEFAULT_ZONE_CONFLICT).',
  input: z.object({
    ...ZoneFields,
    countries: z.array(ZoneCountryInput).max(MAX_ZONE_COUNTRIES).optional(),
    warehouse_ids: Ids.optional(),
    channel_ids: Ids.optional(),
  }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
});

export const shippingZoneUpdate = registry.define({
  name: 'shipping_zone.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a shipping zone',
  summary:
    'Changes fields of a zone. `countries` replaces all country rows; `countries_add` upserts rows and `countries_remove` drops countries. `expected_version` guards against concurrent edits (CONFLICT).',
  input: z.object({
    id: Reference,
    name: ZoneFields.name.optional(),
    description: ZoneFields.description,
    is_default: ZoneFields.is_default,
    is_active: ZoneFields.is_active,
    external_reference: ZoneFields.external_reference,
    metadata: ZoneFields.metadata,
    private_metadata: ZoneFields.private_metadata,
    countries: z.array(ZoneCountryInput).max(MAX_ZONE_COUNTRIES).optional(),
    countries_add: z.array(ZoneCountryInput).max(MAX_ZONE_COUNTRIES).optional(),
    countries_remove: z.array(z.string().length(2)).max(MAX_ZONE_COUNTRIES).optional(),
    expected_version: z.number().int().min(1).optional(),
  }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
});

export const shippingZoneAssignWarehouses = registry.define({
  name: 'shipping_zone.assign_warehouses',
  surface: 'admin',
  kind: 'action',
  title: 'Assign warehouses to a zone',
  summary: 'Adds warehouses that can ship to the zone; already assigned ones are kept.',
  input: z.object({ id: Reference, warehouse_ids: Ids.min(1) }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingZoneUnassignWarehouses = registry.define({
  name: 'shipping_zone.unassign_warehouses',
  surface: 'admin',
  kind: 'action',
  title: 'Unassign warehouses from a zone',
  summary: 'Removes warehouses from the zone.',
  input: z.object({ id: Reference, warehouse_ids: Ids.min(1) }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingZoneAssignChannels = registry.define({
  name: 'shipping_zone.assign_channels',
  surface: 'admin',
  kind: 'action',
  title: 'Assign channels to a zone',
  summary:
    'Offers the zone in channels. Fails with ZONE_OVERLAP or DEFAULT_ZONE_CONFLICT when the channel already has a zone of the same specificity for a country (needs channels:write too). The result lists ZONE_COUNTRIES_NOT_IN_CHANNEL warnings.',
  input: z.object({ id: Reference, channel_ids: Ids.min(1) }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const shippingZoneUnassignChannels = registry.define({
  name: 'shipping_zone.unassign_channels',
  surface: 'admin',
  kind: 'action',
  title: 'Unassign channels from a zone',
  summary: 'Stops offering the zone in the channels (needs channels:write too).',
  input: z.object({ id: Reference, channel_ids: Ids.min(1) }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
  idempotent: true,
});

export const ZoneBlockerSchema = z.object({
  type: z.string(),
  count: z.number().int().optional(),
  ids: z.array(z.string()).optional(),
});

export const shippingZoneDelete = registry.define({
  name: 'shipping_zone.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a shipping zone',
  summary:
    'Deletes the zone and its methods. Blocked with DEPENDENCY while an active checkout has selected a method of the zone; orders keep snapshots.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['shipping:delete'],
});

export const shippingZoneDuplicate = registry.define({
  name: 'shipping_zone.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a shipping zone',
  summary:
    'Copies a zone with its countries, warehouses, methods, listings, tiers and rules under a new name. Channels are not copied.',
  input: z.object({ id: Reference, name: z.string().min(1).max(200) }),
  output: ShippingZoneSchema,
  permissions: ['shipping:write'],
});

export const CoverageCountrySchema = z.object({
  country: z.string(),
  zone_ids: z.array(z.string()),
  zones: z.array(
    z.object({ id: z.string(), name: z.string(), specificity: z.number().int().min(1).max(3) }),
  ),
  default_used: z.boolean(),
  default_zone_id: z.string().nullable(),
  warehouse_count: z.number().int(),
  method_count: z.number().int(),
  warnings: z.array(z.enum(['NOT_COVERED', 'NO_WAREHOUSE', 'SAME_SPECIFICITY_OVERLAP'])),
});

export const shippingZoneCoverageCheck = registry.define({
  name: 'shipping_zone.coverage_check',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'GET', path: '/shipping-zone-coverage/{channel_id}' },
  title: 'Check the shipping coverage of a channel',
  summary:
    'Per country of the channel: the zones covering it, whether the default zone is used, and gaps (NOT_COVERED), zones without warehouses and same-specificity overlaps.',
  input: z.object({ channel_id: z.string().min(1).max(300) }),
  output: z.object({ channel_id: z.string(), countries: z.array(CoverageCountrySchema) }),
  permissions: ['shipping:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const ShippingZoneEventSchema = ShippingZoneSchema.omit({
  private_metadata: true,
  warnings: true,
  methods: true,
});

const SAMPLE_ZONE = {
  id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Poland',
  description: null,
  is_default: false,
  is_active: true,
  external_reference: null,
  countries: [
    {
      country: 'PL',
      subdivision_codes: [],
      postal_include: [],
      postal_exclude: [],
      specificity: 1,
    },
  ],
  warehouse_ids: ['wh_2KqX7mQ2nWc9RtYb1KzLpE'],
  channel_ids: ['chn_2KqX7mQ2nWc9RtYb1KzLpE'],
  method_count: 0,
  metadata: {},
  version: 1,
  created_at: '2026-12-06T10:00:00.000Z',
  updated_at: '2026-12-06T10:00:00.000Z',
};

export const shippingZoneCreated = eventRegistry.define({
  type: 'shipping.zone.created',
  emitterModule: 'F17',
  subjectType: 'shipping_zone',
  description: 'A shipping zone was created or duplicated.',
  data: ShippingZoneEventSchema,
  sample: SAMPLE_ZONE,
  requiredPermission: 'shipping:read',
});
export const shippingZoneUpdated = eventRegistry.define({
  type: 'shipping.zone.updated',
  emitterModule: 'F17',
  subjectType: 'shipping_zone',
  description: 'A shipping zone changed; `changes` lists the fields and the countries diff.',
  data: ShippingZoneEventSchema,
  sample: SAMPLE_ZONE,
  requiredPermission: 'shipping:read',
});
export const shippingZoneDeleted = eventRegistry.define({
  type: 'shipping.zone.deleted',
  emitterModule: 'F17',
  subjectType: 'shipping_zone',
  description: 'A shipping zone and its methods were deleted.',
  data: z.object({ id: z.string(), name: z.string(), external_reference: z.string().nullable() }),
  sample: { id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE', name: 'Poland', external_reference: null },
  requiredPermission: 'shipping:read',
});
export const shippingZoneWarehousesChanged = eventRegistry.define({
  type: 'shipping.zone.warehouses_changed',
  emitterModule: 'F17',
  subjectType: 'shipping_zone',
  description: 'The warehouses that ship to a zone changed.',
  data: z.object({ zone_id: z.string(), warehouse_ids: z.array(z.string()) }),
  sample: { zone_id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE', warehouse_ids: ['wh_2KqX7mQ2nWc9RtYb1KzLpE'] },
  requiredPermission: 'shipping:read',
});
export const shippingZoneChannelsChanged = eventRegistry.define({
  type: 'shipping.zone.channels_changed',
  emitterModule: 'F17',
  subjectType: 'shipping_zone',
  description: 'The channels a zone is offered in changed.',
  data: z.object({ zone_id: z.string(), channel_ids: z.array(z.string()) }),
  sample: { zone_id: 'shz_2KqX7mQ2nWc9RtYb1KzLpE', channel_ids: ['chn_2KqX7mQ2nWc9RtYb1KzLpE'] },
  requiredPermission: 'shipping:read',
});
