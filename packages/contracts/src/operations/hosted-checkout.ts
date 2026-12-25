// F30 §9 hosted checkout (slices F30.1, F30.2, F30.4 server side, MVP part). Handlers:
// apps/api/src/hosted-checkout. Previews and wallets come with the later F30 slices.
import { defineMessage } from '@commerce/messages';
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

export const HOSTED_CHECKOUT_FONTS = [
  'system_sans',
  'system_serif',
  'inter',
  'work_sans',
  'lora',
  'source_serif',
  'barlow',
] as const;
export const HOSTED_CHECKOUT_COLOR_KEYS = [
  'background',
  'surface',
  'text',
  'muted_text',
  'accent',
  'accent_text',
  'header',
  'header_text',
  'error',
] as const;
export const HOSTED_CHECKOUT_CONFIRMATION_MODES = ['hosted_page', 'redirect'] as const;
export const HOSTED_CHECKOUT_RECOVERY_TARGETS = ['auto', 'storefront', 'hosted_checkout'] as const;

const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const Colors = z.partialRecord(z.enum(HOSTED_CHECKOUT_COLOR_KEYS), Hex);
const HttpsUrl = z.url({ protocol: /^https$/ }).max(2048);
const ExpectedVersion = z.number().int().min(1).optional();

export const HostedCheckoutChannelSettingsSchema = z.object({
  channel_id: z.string(),
  channel_slug: z.string(),
  enabled: z.boolean(),
  domain_id: z.string().nullable(),
  /** The checkout host the channel is served on now (§8.1), as an origin. */
  host: z.string(),
  store_url: z.string().nullable(),
  cart_url: z.string().nullable(),
  confirmation_mode: z.enum(HOSTED_CHECKOUT_CONFIRMATION_MODES),
  success_url_template: z.string().nullable(),
  allowed_return_origins: z.array(z.string()),
  recovery_target: z.enum(HOSTED_CHECKOUT_RECOVERY_TARGETS),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type HostedCheckoutChannelSettings = z.infer<typeof HostedCheckoutChannelSettingsSchema>;

export const HostedCheckoutThemeSchema = z.object({
  colors: z.record(z.enum(HOSTED_CHECKOUT_COLOR_KEYS), z.string()),
  font: z.enum(HOSTED_CHECKOUT_FONTS),
  corner_style: z.enum(['sharp', 'rounded', 'pill']),
  header_alignment: z.enum(['left', 'center']),
  logo_asset_id: z.string().nullable(),
  logo_height_px: z.number().int(),
  icon_asset_id: z.string().nullable(),
});

export const HostedCheckoutSettingsSchema = z.object({
  status: z.enum(['disabled', 'enabled']),
  enabled_at: z.iso.datetime().nullable(),
  /** The managed publishable key of the hosted checkout (C-26 b); `api_key.get` shows its token. */
  publishable_key_id: z.string().nullable(),
  logo_asset_id: z.string().nullable(),
  logo_height_px: z.number().int(),
  icon_asset_id: z.string().nullable(),
  colors: Colors,
  font: z.enum(HOSTED_CHECKOUT_FONTS),
  corner_style: z.enum(['sharp', 'rounded', 'pill']),
  header_alignment: z.enum(['left', 'center']),
  notice: z.string().nullable(),
  summary_on_mobile: z.enum(['collapsed', 'expanded']),
  show_express_checkout: z.boolean(),
  cart_permalinks_enabled: z.boolean(),
  permalink_max_lines: z.number().int(),
  order_page_enabled: z.boolean(),
  order_page_ttl_days: z.number().int(),
  /** §5.2: the notice per locale; the base `notice` applies to a locale without one. */
  translations: z.array(z.object({ locale: z.string(), notice: z.string().nullable() })),
  /** The resolved theme (§8.8) and its contrast warnings. */
  theme: HostedCheckoutThemeSchema,
  warnings: z.array(z.object({ code: z.string(), detail: z.string() })),
  channels: z.array(HostedCheckoutChannelSettingsSchema),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type HostedCheckoutSettings = z.infer<typeof HostedCheckoutSettingsSchema>;

export const hostedCheckoutSettingsGet = registry.define({
  name: 'hosted_checkout_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the hosted checkout settings',
  summary:
    'Hosted checkout status, branding, link settings, the resolved theme with contrast warnings and every channel with its checkout host.',
  input: z.object({}),
  output: HostedCheckoutSettingsSchema,
  permissions: ['checkouts:read'],
  http: { method: 'GET', path: '/hosted-checkout/settings' },
});

export const hostedCheckoutSettingsUpdate = registry.define({
  name: 'hosted_checkout_settings.update',
  surface: 'admin',
  kind: 'action',
  title: 'Update the hosted checkout settings',
  summary:
    'Changes branding (colors pass the §8.8 contrast rules, CONTRAST_TOO_LOW), the notice and the link settings. Colors not given inherit the store branding.',
  input: z.object({
    expected_version: ExpectedVersion,
    logo_asset_id: z.string().min(1).max(100).nullable().optional(),
    logo_height_px: z.number().int().min(20).max(64).optional(),
    icon_asset_id: z.string().min(1).max(100).nullable().optional(),
    colors: Colors.optional(),
    font: z.enum(HOSTED_CHECKOUT_FONTS).optional(),
    corner_style: z.enum(['sharp', 'rounded', 'pill']).optional(),
    header_alignment: z.enum(['left', 'center']).optional(),
    notice: z.string().max(280).nullable().optional(),
    summary_on_mobile: z.enum(['collapsed', 'expanded']).optional(),
    show_express_checkout: z.boolean().optional(),
    cart_permalinks_enabled: z.boolean().optional(),
    permalink_max_lines: z.number().int().min(1).max(50).optional(),
    order_page_enabled: z.boolean().optional(),
    order_page_ttl_days: z.number().int().min(1).max(365).optional(),
  }),
  output: HostedCheckoutSettingsSchema,
  permissions: ['checkouts:configure'],
  http: { method: 'PATCH', path: '/hosted-checkout/settings' },
});

export const hostedCheckoutSettingsTranslationUpdate = registry.define({
  name: 'hosted_checkout_settings.translation_update',
  surface: 'admin',
  kind: 'action',
  title: 'Translate the hosted checkout notice',
  summary:
    'Sets the notice of one locale of the environment (§5.2, at most 280 characters); null removes the translation, so the base notice applies again. LOCALE_NOT_ENABLED when the environment does not use the locale.',
  input: z.object({
    locale: z.string().min(2).max(35),
    notice: z.string().max(280).nullable(),
  }),
  output: z.object({
    locale: z.string(),
    notice: z.string().nullable(),
    updated_at: z.iso.datetime(),
  }),
  permissions: ['checkouts:configure'],
  http: { method: 'PUT', path: '/hosted-checkout/settings/translations/{locale}' },
});

export const hostedCheckoutChannelSettingsList = registry.define({
  name: 'hosted_checkout_channel_settings.list',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the hosted checkout channel settings',
  summary: 'Per channel: switch, host, store and cart URLs, confirmation mode and allowed origins.',
  input: z.object({}),
  output: z.object({ items: z.array(HostedCheckoutChannelSettingsSchema) }),
  permissions: ['checkouts:read'],
  http: { method: 'GET', path: '/hosted-checkout/channels' },
});

export const hostedCheckoutChannelSettingsUpdate = registry.define({
  name: 'hosted_checkout_channel_settings.update',
  surface: 'admin',
  kind: 'action',
  title: 'Update the hosted checkout settings of a channel',
  summary:
    'Turns the channel on or off and sets its store and cart URLs, confirmation mode (`redirect` needs a success URL template on an allowed origin) and extra allowed return origins.',
  input: z.object({
    channel_id: z.string().min(1).max(100),
    expected_version: ExpectedVersion,
    enabled: z.boolean().optional(),
    store_url: HttpsUrl.nullable().optional(),
    cart_url: HttpsUrl.nullable().optional(),
    confirmation_mode: z.enum(HOSTED_CHECKOUT_CONFIRMATION_MODES).optional(),
    success_url_template: z.string().min(1).max(2048).nullable().optional(),
    allowed_return_origins: z.array(z.string().min(1).max(300)).max(20).optional(),
    recovery_target: z.enum(HOSTED_CHECKOUT_RECOVERY_TARGETS).optional(),
  }),
  output: HostedCheckoutChannelSettingsSchema,
  permissions: ['checkouts:configure'],
  http: { method: 'POST', path: '/hosted-checkout/channels/{channel_id}' },
});

export const HostedCheckoutReadinessCheckSchema = z.object({
  key: z.string(),
  severity: z.enum(['blocking', 'warning']),
  passed: z.boolean(),
  detail: z.string().nullable(),
});

export const hostedCheckoutReadiness = registry.define({
  name: 'hosted_checkout.readiness',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check whether hosted checkout can be enabled',
  summary:
    'The §8.11 checks: blocking ones must pass before `hosted_checkout.enable`, warnings do not block.',
  input: z.object({}),
  output: z.object({ ready: z.boolean(), checks: z.array(HostedCheckoutReadinessCheckSchema) }),
  permissions: ['checkouts:read'],
  http: { method: 'GET', path: '/hosted-checkout/readiness' },
});

export const hostedCheckoutEnable = registry.define({
  name: 'hosted_checkout.enable',
  surface: 'admin',
  kind: 'action',
  title: 'Enable hosted checkout',
  summary:
    'Runs readiness (HOSTED_CHECKOUT_NOT_READY with the missing checks), creates the managed publishable key on first enable and turns hosted checkout on.',
  input: z.object({}),
  output: HostedCheckoutSettingsSchema,
  permissions: ['checkouts:configure'],
  http: { method: 'POST', path: '/hosted-checkout/enable' },
});

export const hostedCheckoutDisable = registry.define({
  name: 'hosted_checkout.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable hosted checkout',
  summary:
    'Turns hosted checkout off. Checkouts are not touched; in-flight payments still complete (BR-F30-05).',
  input: z.object({ reason: z.string().max(500).optional() }),
  output: HostedCheckoutSettingsSchema,
  permissions: ['checkouts:configure'],
  destructive: true,
  http: { method: 'POST', path: '/hosted-checkout/disable' },
});

export const HostedCheckoutPermalinkItemSchema = z
  .object({
    variant_id: z.string().min(1).max(100).optional(),
    sku: z.string().min(1).max(64).optional(),
    quantity: z.number().int().min(1).max(999),
  })
  .refine((item) => (item.variant_id === undefined) !== (item.sku === undefined), {
    error: 'variant_id or sku is required',
  });

/** The label of the §8.7 button snippet; the merchant edits the HTML as they like. */
export const PERMALINK_BUTTON_LABEL = defineMessage({
  key: 'hosted_checkout.permalink.button',
  source: 'Buy now',
  description: 'Text of the HTML button snippet a cart permalink comes with.',
  ui_element: 'button',
  max_length: 40,
});

export const hostedCheckoutPermalinkBuild = registry.define({
  name: 'hosted_checkout.permalink_build',
  surface: 'admin',
  kind: 'read_action',
  title: 'Build a cart permalink',
  summary:
    'A cart permalink of §8.7 and an HTML button snippet for a channel: SKUs are resolved to variant ids, so the link keeps working when a SKU changes. Nothing is created until a shopper opens it. Warnings name unknown SKUs and variants not purchasable in the channel. Errors: PERMALINKS_DISABLED, TOO_MANY_LINES, NOT_FOUND (channel).',
  input: z.object({
    channel_id: z.string().min(1).max(100),
    items: z.array(HostedCheckoutPermalinkItemSchema).min(1).max(100),
    code: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({
    url: z.string(),
    html_snippet: z.string(),
    warnings: z.array(z.object({ code: z.string(), ref: z.string() })),
  }),
  permissions: ['checkouts:read'],
  http: { method: 'POST', path: '/hosted-checkout/permalink' },
});

export const hostedCheckoutUrlCreateAdmin = registry.define({
  name: 'hosted_checkout.url_create_admin',
  surface: 'admin',
  kind: 'action',
  title: 'Create a hosted checkout link for a shopper',
  summary:
    'For support staff: a hosted checkout URL (§8.2) of an existing checkout to send to the shopper, valid 10 minutes and usable once. It carries no customer session: a checkout that belongs to a customer asks them to sign in. Errors as `hosted_checkout.url_create`.',
  input: z.object({
    checkout_id: z.string().min(1).max(100),
    return_to: z.string().min(1).max(2048).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({ url: z.string(), expires_at: z.iso.datetime() }),
  permissions: ['checkouts:recover'],
  http: { method: 'POST', path: '/hosted-checkout/support-url' },
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.2)

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

export const HostedCheckoutPublicConfigSchema = z.object({
  channel: z.string(),
  theme: HostedCheckoutThemeSchema,
  notice: z.string().nullable(),
  store_url: z.string().nullable(),
  cart_url: z.string().nullable(),
  confirmation_mode: z.enum(HOSTED_CHECKOUT_CONFIRMATION_MODES),
  /** With `redirect`: the merchant's thank-you URL template (§8.6), on an allowed origin. */
  success_url_template: z.string().nullable(),
  summary_on_mobile: z.enum(['collapsed', 'expanded']),
  order_page_enabled: z.boolean(),
  /** §8.7 cart permalinks of this environment and their line limit. */
  cart_permalinks_enabled: z.boolean(),
  permalink_max_lines: z.number().int(),
  /** BR-F30-12: non-production checkouts show a test banner. */
  test_mode: z.boolean(),
});

export const hostedCheckoutConfigGet = registry.define({
  name: 'hosted_checkout.config_get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the hosted checkout configuration',
  summary:
    'Public configuration of the hosted checkout page for a channel: resolved theme, notice, store and cart URLs, confirmation mode. HOSTED_CHECKOUT_DISABLED when the environment or channel is off.',
  input: z.object({
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: HostedCheckoutPublicConfigSchema,
  http: { method: 'GET', path: '/hosted-checkout/config' },
  channelScoped: true,
  ...STOREFRONT,
});

export const hostedCheckoutUrlCreate = registry.define({
  name: 'hosted_checkout.url_create',
  surface: 'storefront',
  kind: 'action',
  title: 'Create a hosted checkout URL',
  summary:
    'A handoff URL to the hosted checkout for this checkout (§8.2): the checkout host, `/c/{checkout_id}` and a signed, single-use token valid 10 minutes in the fragment. Carries the visitor, session and consent context, the locale and an allowed `return_to`. Authorized like `checkout.get`.',
  input: z.object({
    checkout_id: z.string().min(1).max(100),
    return_to: z.string().min(1).max(2048).optional(),
    locale: z.string().min(2).max(35).optional(),
    /** The shopper's analytics context (F19 `X-Visitor-Id`, `X-Session-Id`, `X-Consent`). */
    visitor_id: z.string().min(1).max(100).optional(),
    session_id: z.string().min(1).max(100).optional(),
    consent: z.string().min(1).max(200).optional(),
  }),
  output: z.object({ url: z.string(), expires_at: z.iso.datetime() }),
  http: { method: 'POST', path: '/hosted-checkout/url' },
  ...STOREFRONT,
});

export const hostedCheckoutHandoffRedeem = registry.define({
  name: 'hosted_checkout.handoff_redeem',
  surface: 'storefront',
  kind: 'action',
  title: 'Redeem a hosted checkout handoff',
  summary:
    'Used by the hosted checkout page with its managed key only (HOSTED_CHECKOUT_KEY_REQUIRED): verifies the token once (HANDOFF_ALREADY_USED on replay) and returns the checkout, the carried context and, for a customer-owned checkout, a customer token when token exchange is available.',
  input: z.object({ token: z.string().min(1).max(4096) }),
  output: z.object({
    checkout_id: z.string(),
    customer_token: z.string().nullable(),
    context: z.object({
      visitor_id: z.string().nullable(),
      session_id: z.string().nullable(),
      consent: z.string().nullable(),
      return_to: z.string().nullable(),
      locale: z.string().nullable(),
    }),
  }),
  http: { method: 'POST', path: '/hosted-checkout/handoff' },
  ...STOREFRONT,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const changed = z.object({
  scope: z.enum(['environment', 'channel']),
  channel_id: z.string().nullable(),
  changed_fields: z.array(z.string()),
});
export const hostedCheckoutEnabled = eventRegistry.define({
  type: 'hosted_checkout.enabled',
  emitterModule: 'F30',
  subjectType: 'environment',
  description: 'Hosted checkout was enabled for the environment.',
  data: z.object({ environment_id: z.string() }),
  sample: { environment_id: 'env_2KqX7mQ2nWc9RtYb1KzLpE' },
  requiredPermission: 'checkouts:read',
});
export const hostedCheckoutDisabled = eventRegistry.define({
  type: 'hosted_checkout.disabled',
  emitterModule: 'F30',
  subjectType: 'environment',
  description: 'Hosted checkout was disabled for the environment.',
  data: z.object({ environment_id: z.string(), reason: z.string().nullable() }),
  sample: { environment_id: 'env_2KqX7mQ2nWc9RtYb1KzLpE', reason: null },
  requiredPermission: 'checkouts:read',
});
export const hostedCheckoutSettingsUpdated = eventRegistry.define({
  type: 'hosted_checkout.settings_updated',
  emitterModule: 'F30',
  subjectType: 'environment',
  description: 'Hosted checkout settings or the settings of one channel changed.',
  data: changed,
  sample: { scope: 'environment', channel_id: null, changed_fields: ['colors'] },
  requiredPermission: 'checkouts:read',
});
