// F26 §9.1 UI localization: the dashboard's view of the locale registry. The platform-console
// operations (builds, publishing, coverage) are not registered: they are platform-staff only
// and the registry has no platform surface yet (F26.6 adds them with the console).
import { defineMessage } from '@commerce/messages';
import { z } from 'zod';
import { DeferredParamsSchema } from '../deferred-message.js';
import { registry } from './registry.js';

export const UI_I18N_SURFACES = [
  'dashboard',
  'emails',
  'api_messages',
  'storefront_messages',
  'platform_console',
] as const;
export const UiI18nSurfaceSchema = z.enum(UI_I18N_SURFACES);

export const UiLocaleSchema = z.object({
  code: z.string(),
  native_name: z.string(),
  english_name: z.string(),
  direction: z.enum(['ltr', 'rtl']),
  status: z.enum(['alpha', 'beta', 'ga', 'deprecated']),
  /** Shown with a "Beta" badge in pickers. */
  is_beta: z.boolean(),
  /** Completeness of the dashboard namespaces, 0..1 (F26 §8.6). */
  completeness_dashboard: z.number(),
  is_pseudo: z.boolean(),
});
export type UiLocale = z.infer<typeof UiLocaleSchema>;

export const uiI18nLocales = registry.define({
  name: 'ui_i18n.locales',
  surface: 'admin',
  kind: 'read_action',
  title: 'List UI languages',
  summary: 'Lists the UI languages the caller can choose for a surface (default dashboard).',
  input: z.object({ surface: UiI18nSurfaceSchema.default('dashboard') }),
  output: z.object({ items: z.array(UiLocaleSchema) }),
  http: { method: 'GET', path: '/ui-i18n/locales' },
  access: 'authenticated',
  permissions: [],
});

/** Messages of the two domain errors of `ui_i18n.render` (they are not standard codes). */
export const renderErrorMessages = {
  MESSAGE_KEY_UNKNOWN: defineMessage({
    key: 'errors.MESSAGE_KEY_UNKNOWN',
    source: 'There is no message with this key.',
    description: 'Error returned when a message key sent to be rendered is not in the catalog.',
    ui_element: 'message',
  }),
  PLACEHOLDER_MISMATCH: defineMessage({
    key: 'errors.PLACEHOLDER_MISMATCH',
    source: 'The parameters do not match the message placeholders.',
    description:
      'Error returned when the parameters of a message to render lack a value the text needs.',
    ui_element: 'message',
  }),
} as const;

export const uiI18nRender = registry.define({
  name: 'ui_i18n.render',
  surface: 'admin',
  kind: 'read_action',
  title: 'Render a message',
  summary:
    'Renders a stored message key with typed parameters in a UI language, for apps and integrations that receive deferred messages (F26 BR-F26-22).',
  input: z.object({
    message_key: z.string().min(3).max(160),
    params: DeferredParamsSchema.default({}),
    /** A UI language the caller may use; defaults to the language negotiated for the request. */
    locale: z.string().max(35).optional(),
  }),
  output: z.object({ text: z.string(), locale: z.string() }),
  http: { method: 'POST', path: '/ui-i18n/render' },
  access: 'authenticated',
  permissions: [],
});

export const UiI18nBootstrapOutputSchema = z.object({
  ui_language: z.string(),
  /** BCP 47 tag the dashboard formats numbers, money, dates and lists with (BR-F26-12). */
  formatting_locale: z.string(),
  /** IANA zone; `null` means the dashboard uses the user's or store's own. */
  timezone: z.string().nullable(),
  /** `latn` forces Latin digits; `null` follows the locale. */
  numbering_system: z.string().nullable(),
  direction: z.enum(['ltr', 'rtl']),
  /** The platform version whose catalogs `manifest_url` serves; `null` while no catalog is published. */
  platform_version: z.string().nullable(),
  manifest_url: z.string().nullable(),
  /** Terminology overrides of the caller's organization (F26.7). */
  overrides: z.object({ etag: z.string(), url: z.string() }).nullable(),
  fallback_chain: z.array(z.string()),
});
export type UiI18nBootstrap = z.infer<typeof UiI18nBootstrapOutputSchema>;

export const uiI18nBootstrap = registry.define({
  name: 'ui_i18n.bootstrap',
  surface: 'admin',
  kind: 'read_action',
  title: 'Bootstrap the dashboard language',
  summary:
    'Resolves the UI language of the dashboard and returns where its message catalogs are published (F26 §9.1). A requested locale must be usable; without one the Accept-Language header decides.',
  input: z.object({ locale: z.string().max(35).optional() }),
  output: UiI18nBootstrapOutputSchema,
  http: { method: 'POST', path: '/ui-i18n/bootstrap' },
  access: 'authenticated',
  permissions: [],
});

/**
 * F26 §9.2: the namespaces a storefront client may load: its own texts, the hosted checkout's
 * (F30 §8.9) and the shared error messages, to show error codes and checkout problems in the
 * shopper's language.
 */
export const STOREFRONT_MESSAGE_NAMESPACES = ['storefront', 'hosted_checkout', 'errors'] as const;

export const StorefrontMessagesOutputSchema = z.object({
  /** The requested locale when it is usable for storefront messages, else `en`. */
  locale_resolved: z.string(),
  namespace: z.enum(STOREFRONT_MESSAGE_NAMESPACES),
  /** ICU texts of the published catalog, fallback chain already applied; empty while none is published. */
  messages: z.record(z.string(), z.string()),
  plural_rules: z.object({ cardinal: z.array(z.string()), ordinal: z.array(z.string()) }),
});
export type StorefrontMessages = z.infer<typeof StorefrontMessagesOutputSchema>;

export const storefrontMessagesGet = registry.define({
  name: 'storefront_messages.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get storefront messages',
  summary:
    'The UI texts of a storefront namespace in a locale, so headless storefronts and the hosted checkout render the platform texts client-side (F26 §9.2). An unknown or unusable locale resolves to `en`. Cacheable for 5 minutes.',
  input: z.object({
    locale: z.string().min(2).max(35),
    namespace: z.enum(STOREFRONT_MESSAGE_NAMESPACES).default('storefront'),
    keys: z.array(z.string().min(1).max(200)).max(500).optional(),
  }),
  output: StorefrontMessagesOutputSchema,
  http: { method: 'POST', path: '/storefront-messages/get' },
  permissions: [],
  mcp: { exclude: true },
});
