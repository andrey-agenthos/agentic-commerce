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
