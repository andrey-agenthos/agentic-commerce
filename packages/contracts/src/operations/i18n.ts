// F26 §9.1 UI localization: the dashboard's view of the locale registry. The platform-console
// operations (builds, publishing, coverage) are not registered: they are platform-staff only
// and the registry has no platform surface yet (F26.6 adds them with the console).
import { z } from 'zod';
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
