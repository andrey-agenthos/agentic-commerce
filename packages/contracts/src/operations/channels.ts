// F05 §9.2 channels, §9.6 Storefront channel/shop (slice F05.3). Handlers: apps/api/src/channels.
// Not in this slice: `channel.delete*` (F05.6), `channel.duplicate` and the settings provider
// overrides of `channel.create` (F05.4), `listing_price_strategy` on `channel.update` (F05.5).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { URL_TEMPLATE_KEYS } from '../url-templates.js';
import { registry } from './registry.js';

export const CHANNEL_TYPES = [
  'online_store',
  'marketplace',
  'pos',
  'b2b',
  'mobile_app',
  'social',
  'other',
] as const;
export const ChannelTypeSchema = z.enum(CHANNEL_TYPES);
export const ChannelStatusSchema = z.enum(['active', 'inactive', 'deleting']);

const Locale = z.string().min(2).max(35);
const Code = z.string().regex(/^[A-Z0-9]{1,10}$/);
const Slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const Color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const Country = z.string().regex(/^[A-Z]{2}$/);
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

/** Keys must be known template keys; each value is checked by the handler (placeholders, URL). */
export const UrlTemplatesSchema = z.partialRecord(z.enum(URL_TEMPLATE_KEYS), z.string().max(2048));

export const ChannelCountrySchema = z.object({ code: z.string(), name: z.string() });

export const ChannelSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  code: z.string(),
  channel_type: ChannelTypeSchema,
  description: z.string().nullable(),
  currency_code: z.string(),
  default_country: z.string(),
  default_locale: z.string(),
  countries: z.array(ChannelCountrySchema),
  locales: z.array(z.string()),
  status: ChannelStatusSchema,
  status_reason: z.string().nullable(),
  first_activated_at: z.iso.datetime().nullable(),
  activated_at: z.iso.datetime().nullable(),
  deactivated_at: z.iso.datetime().nullable(),
  is_default: z.boolean(),
  timezone: z.string().nullable(),
  storefront_base_url: z.string().nullable(),
  url_templates: UrlTemplatesSchema,
  /** The channel's templates over the store defaults (§5.2.1). */
  effective_url_templates: UrlTemplatesSchema,
  allowed_origins: z.array(z.string()),
  owner_app_id: z.string().nullable(),
  color: z.string().nullable(),
  sort_order: z.number().int(),
  external_reference: z.string().nullable(),
  /** True once an order exists in the channel (F18); always false until F18 reports orders. */
  has_orders: z.boolean(),
  /** Ids of the 1:1 settings rows of other modules, by module; filled as their providers land. */
  settings: z.record(z.string(), z.string()),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Channel = z.infer<typeof ChannelSchema>;

const ChannelAssignmentIds = z.array(z.string().min(1).max(100)).max(100);

/** `channel.create` and `channel.duplicate`: the channel, the async listing copy and how `activate` went. */
export const ChannelCreatedSchema = ChannelSchema.extend({
  bulk_operation_id: z.string().nullable(),
  activation: z
    .object({
      activated: z.boolean(),
      error: z.object({ code: z.string(), message: z.string() }).nullable(),
    })
    .nullable(),
});
export type ChannelCreated = z.infer<typeof ChannelCreatedSchema>;

export const ReadinessCheckSchema = z.object({
  key: z.string(),
  level: z.enum(['blocking', 'warning', 'ok']),
  message: z.string(),
  fix_link: z.string().nullable(),
});
export const ReadinessSchema = z.object({
  ready: z.boolean(),
  checks: z.array(ReadinessCheckSchema),
});
export type Readiness = z.infer<typeof ReadinessSchema>;

const ChannelList = listOutput(ChannelSchema);

export const channelList = registry.define({
  name: 'channel.list',
  surface: 'admin',
  kind: 'list',
  title: 'List channels',
  summary:
    'Lists the channels of the environment, in manual order by default. Filter (predicate) on `status`, `channel_type`, `currency_code` and `country` (a country the channel sells to); sort by `sort_order`, `name`, `created_at`; search matches name, slug and code.',
  input: listInput(),
  output: ChannelList,
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel' },
});

export const channelGet = registry.define({
  name: 'channel.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a channel',
  summary: 'One channel by id (`chn_…`) or slug, with its countries, locales and settings ids.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: ChannelSchema,
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel/{id}' },
});

export const channelCreate = registry.define({
  name: 'channel.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a channel',
  summary:
    'Creates an inactive channel with one currency, its countries and locales. The first channel of an environment becomes the default. Slug and code are derived from the name when omitted.',
  input: z.object({
    name: z.string().min(1).max(100),
    slug: Slug.optional(),
    code: Code.optional(),
    channel_type: ChannelTypeSchema.optional(),
    description: Nullable(z.string().max(1000)),
    currency_code: z.string().regex(/^[A-Z]{3}$/),
    countries: z.array(Country).min(1).max(250),
    default_country: Country.optional(),
    /** Defaults to the environment default locale. */
    locales: z.array(Locale).min(1).max(30).optional(),
    default_locale: Locale.optional(),
    timezone: Nullable(z.string().max(64)),
    storefront_base_url: Nullable(z.string().max(2048)),
    url_templates: UrlTemplatesSchema.optional(),
    allowed_origins: z.array(z.string().max(255)).max(20).optional(),
    color: Nullable(Color),
    sort_order: z.number().int().min(0).max(100000).optional(),
    external_reference: Nullable(z.string().min(1).max(128)),
    metadata: z.record(z.string(), z.unknown()).optional(),
    /** Per settings table (`channel_tax_config`…), merged over the module's defaults (§8.2). */
    settings_overrides: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    warehouse_ids: ChannelAssignmentIds.optional(),
    shipping_zone_ids: ChannelAssignmentIds.optional(),
    payment_method_ids: ChannelAssignmentIds.optional(),
    /** Activates after creating; a failing readiness check leaves the channel created and inactive. */
    activate: z.boolean().optional(),
  }),
  output: ChannelCreatedSchema,
  permissions: ['channels:write'],
  http: { path: '/channel' },
});

export const channelDuplicate = registry.define({
  name: 'channel.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a channel',
  summary:
    'Creates an inactive channel from an existing one: markets, locales, URL templates and every module setting the source has. A different currency needs the price strategy of F05.5 and is refused until then.',
  input: z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    slug: Slug.optional(),
    code: Code.optional(),
    copy_listings: z.boolean().optional(),
    currency_code: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  }),
  output: ChannelCreatedSchema,
  permissions: ['channels:write'],
  http: { path: '/channel/{id}/duplicate' },
});

export const channelSettingsDefaults = registry.define({
  name: 'channel.settings_defaults',
  surface: 'admin',
  kind: 'get',
  title: 'Defaults of the channel settings',
  summary:
    'What each registered module would start its per-channel settings with for a channel type and country, and which assignments (warehouses, shipping zones, payment methods) can be made. Used by the create wizard.',
  input: z.object({
    channel_type: ChannelTypeSchema.optional(),
    default_country: Country.optional(),
    currency_code: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  }),
  output: z.object({
    providers: z.array(
      z.object({
        table: z.string(),
        module: z.string(),
        defaults: z.record(z.string(), z.unknown()),
      }),
    ),
    assignments: z.object({
      warehouses: z.boolean(),
      shipping_zones: z.boolean(),
      payment_methods: z.boolean(),
    }),
  }),
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel/settings-defaults' },
});

export const channelUpdate = registry.define({
  name: 'channel.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a channel',
  summary:
    'Changes the writable fields of a channel. The slug is locked after the first activation, the code once a number format uses `{channel_code}`, the currency once the channel has orders. Countries and locales change through `channel.set_countries` and `channel.set_locales`.',
  input: z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(100).optional(),
    slug: Slug.optional(),
    code: Code.optional(),
    channel_type: ChannelTypeSchema.optional(),
    description: Nullable(z.string().max(1000)),
    currency_code: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    default_country: Country.optional(),
    default_locale: Locale.optional(),
    timezone: Nullable(z.string().max(64)),
    storefront_base_url: Nullable(z.string().max(2048)),
    /** Merges by key; a null value removes the channel's override of that template. */
    url_templates: z
      .partialRecord(z.enum(URL_TEMPLATE_KEYS), z.string().max(2048).nullable())
      .optional(),
    allowed_origins: z.array(z.string().max(255)).max(20).optional(),
    color: Nullable(Color),
    sort_order: z.number().int().min(0).max(100000).optional(),
    external_reference: Nullable(z.string().min(1).max(128)),
    metadata: z.record(z.string(), z.unknown()).optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: ChannelSchema,
  permissions: ['channels:write'],
  supportsExpectedVersion: true,
  http: { path: '/channel/{id}' },
});

export const channelSetCountries = registry.define({
  name: 'channel.set_countries',
  surface: 'admin',
  kind: 'action',
  title: 'Set the countries of a channel',
  summary:
    'Replaces the countries a channel sells to, in picker order. The default country must stay in the list.',
  input: z.object({
    id: z.string().min(1).max(100),
    countries: z.array(Country).min(1).max(250),
  }),
  output: ChannelSchema,
  permissions: ['channels:write'],
  idempotent: true,
  http: { method: 'PUT', path: '/channel/{id}/countries' },
});

export const channelSetLocales = registry.define({
  name: 'channel.set_locales',
  surface: 'admin',
  kind: 'action',
  title: 'Set the locales of a channel',
  summary:
    'Replaces the locales a channel offers, in switcher order, and sets its default locale. Every locale must be an active environment locale.',
  input: z.object({
    id: z.string().min(1).max(100),
    locales: z.array(Locale).min(1).max(30),
    default_locale: Locale,
  }),
  output: ChannelSchema,
  permissions: ['channels:write'],
  idempotent: true,
  http: { method: 'PUT', path: '/channel/{id}/locales' },
});

export const channelActivate = registry.define({
  name: 'channel.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate a channel',
  summary:
    'Opens the channel to the storefront. Fails with SETTINGS_INCOMPLETE (production store settings lack legal data) or CHANNEL_NOT_READY (a blocking readiness check fails).',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: ChannelSchema.extend({ readiness: ReadinessSchema }),
  permissions: ['channels:write'],
  http: { path: '/channel/{id}/activate' },
});

export const channelDeactivate = registry.define({
  name: 'channel.deactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Deactivate a channel',
  summary: 'Stops storefront sales in the channel at once. Existing orders stay manageable.',
  input: z.object({
    id: z.string().min(1).max(100),
    reason: z.string().max(500).optional(),
  }),
  output: ChannelSchema,
  permissions: ['channels:write'],
  destructive: true,
  http: { path: '/channel/{id}/deactivate' },
});

export const channelReadiness = registry.define({
  name: 'channel.readiness',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check channel readiness',
  summary: 'The blocking checks that decide whether a channel can be activated, with fix links.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: ReadinessSchema,
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel/{id}/readiness' },
});

const DeleteBlockerSchema = z.object({
  code: z.string(),
  count: z.number().int(),
  message: z.string(),
});
const MigratedCountsSchema = z.object({
  orders: z.number().int(),
  checkouts: z.number().int(),
  transactions: z.number().int(),
});

export const channelDeletePreflight = registry.define({
  name: 'channel.delete_preflight',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check what deleting a channel affects',
  summary:
    'What stands in the way of deleting the channel: orders, active checkouts and payment transactions need a migration target of the same currency (`requires_migration`); the other rows are deleted or detached with the channel. `eligible_targets` are the channels of the same currency.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: z.object({
    blockers: z.array(DeleteBlockerSchema),
    requires_migration: z.boolean(),
    eligible_targets: z.array(z.string()),
  }),
  permissions: ['channels:delete'],
  http: { method: 'GET', path: '/channel/{id}/delete-preflight' },
});

export const channelDelete = registry.define({
  name: 'channel.delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete a channel',
  summary:
    'Deletes the channel. Orders, checkouts and payment transactions move to `migrate_to_channel_id` first (same currency; active checkouts get their prices expired so they recalculate), each order gets a `channel_migrated` timeline entry. Not the default channel; an active channel needs `force_deactivate`; production needs `confirm_slug`. Runs to completion in the request (`status: completed`).',
  input: z.object({
    id: z.string().min(1).max(100),
    migrate_to_channel_id: z.string().min(1).max(100).optional(),
    confirm_slug: z.string().max(100).optional(),
    force_deactivate: z.boolean().default(false),
  }),
  output: z.object({
    id: z.string(),
    bulk_operation_id: z.string().nullable(),
    status: z.literal('completed'),
    migrated_to_channel_id: z.string().nullable(),
    migrated_counts: MigratedCountsSchema,
  }),
  permissions: ['channels:delete'],
  destructive: true,
  http: { path: '/channel/{id}/delete' },
});

export const channelSetDefault = registry.define({
  name: 'channel.set_default',
  surface: 'admin',
  kind: 'action',
  title: 'Set the default channel',
  summary: 'Makes a channel the default of the environment; the previous default is unset.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: ChannelSchema,
  permissions: ['channels:write'],
  idempotent: true,
  http: { path: '/channel/{id}/set-default' },
});

export const channelReorder = registry.define({
  name: 'channel.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder channels',
  summary: 'Sets the manual order of channels: the listed ids take sort positions 0, 1, 2, ….',
  input: z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(200) }),
  output: z.object({ items: z.array(ChannelSchema) }),
  permissions: ['channels:write'],
  idempotent: true,
  http: { method: 'PUT', path: '/channel/order' },
});

export const channelRenderUrl = registry.define({
  name: 'channel.render_url',
  surface: 'admin',
  kind: 'read_action',
  title: 'Render a channel URL',
  summary:
    'Renders one URL template of the channel (its own or the store default) with the given values. Fails with URL_TEMPLATE_MISSING when neither defines it.',
  input: z.object({
    id: z.string().min(1).max(100),
    template_key: z.enum(URL_TEMPLATE_KEYS),
    values: z.record(z.string(), z.string().max(512)).optional(),
    locale: Locale.optional(),
  }),
  output: z.object({ url: z.string() }),
  permissions: ['channels:read'],
  http: { method: 'POST', path: '/channel/{id}/render-url' },
});

// -- Storefront --------------------------------------------------------------------------------

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

export const StorefrontChannelSchema = z.object({
  slug: z.string(),
  name: z.string(),
  currency_code: z.string(),
  currency: z.object({ symbol: z.string(), decimals: z.number().int() }),
  default_country: z.string(),
  countries: z.array(ChannelCountrySchema),
  locales: z.array(z.string()),
  default_locale: z.string(),
  status: ChannelStatusSchema,
  /** From F12 `channel_tax_config`; null until the tax module reports it. */
  display_gross_prices: z.boolean().nullable(),
});

export const storefrontChannelGet = registry.define({
  name: 'storefront_channel.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a channel',
  summary:
    'The channel a storefront builds on: currency, countries, locales and status. An inactive channel is returned with `status: inactive`. URL templates are not exposed.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: StorefrontChannelSchema,
  http: { path: '/channel/{id}' },
  ...STOREFRONT,
});

export const storefrontChannelList = registry.define({
  name: 'storefront_channel.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List channels',
  summary: 'The active channels of the environment.',
  input: z.object({}),
  output: z.object({ items: z.array(StorefrontChannelSchema) }),
  http: { path: '/channel' },
  ...STOREFRONT,
});

export const StorefrontShopSchema = z.object({
  store_name: z.string(),
  description: z.string().nullable(),
  header_text: z.string().nullable(),
  support_email: z.string().nullable(),
  support_phone: z.string().nullable(),
  support_url: z.string().nullable(),
  support_hours: z.string().nullable(),
  /** The legal links as configured: a page, a URL or an asset each. */
  legal_links: z.record(z.string(), z.unknown()),
  social_links: z.record(z.string(), z.unknown()),
  logo_asset_id: z.string().nullable(),
  logo_dark_asset_id: z.string().nullable(),
  icon_asset_id: z.string().nullable(),
  brand_colors: z.record(z.string(), z.unknown()),
  default_country: z.string(),
  weight_unit: z.string(),
  dimension_unit: z.string(),
  /** The legal identity shown in the imprint. */
  legal_name: z.string().nullable(),
  vat_id: z.string().nullable(),
  locales: z.array(z.string()),
  resolved_locale: z.string(),
  storefront_api_enabled: z.boolean(),
  maintenance_message: z.string().nullable(),
});

export const storefrontShopGet = registry.define({
  name: 'storefront_shop.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get the shop',
  summary:
    'Public store information for a channel: name, support contacts, legal links, branding, units and the channel locales. Answers even when the Storefront API is switched off, so a storefront can show the maintenance message.',
  input: z.object({ channel: z.string().min(1).max(100), locale: Locale.optional() }),
  output: StorefrontShopSchema,
  http: { path: '/shop' },
  ...STOREFRONT,
});

// -- Events (F05 §10.1) ------------------------------------------------------------------------

const CHANNEL_SAMPLE = {
  id: 'chn_5f2KxQ7nWc9RtYb1KzLpEa',
  name: 'PL – PLN',
  slug: 'pl',
  code: 'PL',
  channel_type: 'online_store' as const,
  description: null,
  currency_code: 'PLN',
  default_country: 'PL',
  default_locale: 'pl-PL',
  countries: [{ code: 'PL', name: 'Poland' }],
  locales: ['pl-PL', 'en'],
  status: 'inactive' as const,
  status_reason: null,
  first_activated_at: null,
  activated_at: null,
  deactivated_at: null,
  is_default: true,
  timezone: null,
  storefront_base_url: 'https://sklep.example.pl',
  url_templates: { product: '{base_url}/p/{product_slug}' },
  effective_url_templates: { product: '{base_url}/p/{product_slug}' },
  allowed_origins: [],
  owner_app_id: null,
  color: '#DC2626',
  sort_order: 0,
  external_reference: null,
  has_orders: false,
  settings: {},
  version: 1,
  metadata: {},
  created_at: '2026-12-02T09:12:44.000Z',
  updated_at: '2026-12-02T09:12:44.000Z',
};

const EVENT = { emitterModule: 'F05', subjectType: 'channel', requiredPermission: 'channels:read' };

export const channelCreated = eventRegistry.define({
  type: 'channel.created',
  ...EVENT,
  description: 'A channel was created.',
  data: ChannelSchema,
  sample: CHANNEL_SAMPLE,
});

export const channelUpdated = eventRegistry.define({
  type: 'channel.updated',
  ...EVENT,
  description:
    'A channel changed: fields, countries, locales, default flag or order. `changes` carries `{ field: [old, new] }`; countries and locales are arrays.',
  data: ChannelSchema,
  sample: CHANNEL_SAMPLE,
});

export const channelDeleted = eventRegistry.define({
  type: 'channel.deleted',
  ...EVENT,
  description:
    'A channel was deleted; its orders, checkouts and transactions moved to `migrated_to_channel_id`. Modules drop what they still hold for it.',
  data: z.object({
    id: z.string(),
    slug: z.string(),
    migrated_to_channel_id: z.string().nullable(),
    migrated_counts: MigratedCountsSchema,
  }),
  sample: {
    id: CHANNEL_SAMPLE.id,
    slug: 'outlet',
    migrated_to_channel_id: null,
    migrated_counts: { orders: 0, checkouts: 0, transactions: 0 },
  },
});

export const channelStatusChanged = eventRegistry.define({
  type: 'channel.status_changed',
  ...EVENT,
  description: 'A channel was activated or deactivated. Connectors bound to it pause or resume.',
  data: ChannelSchema.extend({
    from: ChannelStatusSchema,
    to: ChannelStatusSchema,
    reason: z.string().nullable(),
  }),
  sample: {
    ...CHANNEL_SAMPLE,
    status: 'active' as const,
    from: 'inactive',
    to: 'active',
    reason: null,
  },
});

const LocaleEventData = z.object({ channel_id: z.string(), locale: z.string() });
export const channelLocaleAdded = eventRegistry.define({
  type: 'channel.locale_added',
  ...EVENT,
  description: 'A locale was added to a channel (also sent as `channel.updated`).',
  data: LocaleEventData,
  sample: { channel_id: CHANNEL_SAMPLE.id, locale: 'en' },
});
export const channelLocaleRemoved = eventRegistry.define({
  type: 'channel.locale_removed',
  ...EVENT,
  description: 'A locale was removed from a channel (also sent as `channel.updated`).',
  data: LocaleEventData,
  sample: { channel_id: CHANNEL_SAMPLE.id, locale: 'en' },
});
