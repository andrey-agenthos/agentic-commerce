// F25 §9.1 navigation and context. Handlers: apps/api/src/dashboard.
import { z } from 'zod';
import { NavigationSchema } from '../navigation/schema.js';
import { registry } from './registry.js';

export const EnvironmentTypeSchema = z.enum(['production', 'staging', 'development', 'sandbox']);
export type EnvironmentType = z.infer<typeof EnvironmentTypeSchema>;

export const EnvironmentStatusSchema = z.enum(['active', 'suspended', 'maintenance', 'restoring']);

const Ref = z.object({ id: z.string(), name: z.string(), slug: z.string() });

export const DashboardEnvironmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  type: EnvironmentTypeSchema,
  region: z.string(),
  status: EnvironmentStatusSchema,
  /** `null` for production (BR-F25-05): the banner is shown for every other type. */
  banner: z.object({ data_may_be_reset: z.boolean() }).nullable(),
});

export const DashboardChannelSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  code: z.string(),
  currency: z.string(),
  color: z.string(),
  status: z.enum(['active', 'inactive']),
});

export const DashboardUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
  dashboard_language: z.string(),
  locale: z.string(),
  timezone: z.string(),
});

/** The F26 `ui_i18n.bootstrap` payload (F26.3 fills the manifest; F25.1 needs language and direction). */
export const UiI18nBootstrapSchema = z.object({
  language: z.string(),
  formatting_locale: z.string(),
  direction: z.enum(['ltr', 'rtl']),
  catalog_manifest: z.record(z.string(), z.string()),
  overrides_etag: z.string().nullable(),
});

export const DashboardContextSchema = z.object({
  organization: Ref,
  store: Ref,
  environment: DashboardEnvironmentSchema,
  user: DashboardUserSchema,
  i18n: UiI18nBootstrapSchema,
  permissions: z.array(z.string()),
  channel_scope: z.object({ restricted: z.boolean(), channel_ids: z.array(z.string()) }),
  channels: z.array(DashboardChannelSchema),
  plan: z.object({ key: z.string(), entitlements: z.record(z.string(), z.unknown()) }),
  store_settings: z.object({
    store_name: z.string(),
    timezone: z.string(),
    logo_url: z.string().nullable(),
    logo_dark_url: z.string().nullable(),
    weight_unit: z.string(),
    dimension_unit: z.string(),
  }),
  content_locales: z.array(z.string()),
  default_locale: z.string(),
  feature_flags: z.record(z.string(), z.boolean()),
});
export type DashboardContext = z.infer<typeof DashboardContextSchema>;

export const dashboardContext = registry.define({
  name: 'dashboard.context',
  surface: 'admin',
  kind: 'get',
  title: 'Get the dashboard context',
  summary:
    'Organization, store, environment, user, permissions, channels and settings the dashboard shell needs for one environment.',
  input: z.object({}),
  output: DashboardContextSchema,
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/dashboard/context' },
});

export const SwitchTargetsSchema = z.object({
  organizations: z.array(Ref),
  stores: z.array(
    Ref.extend({
      organization_id: z.string(),
      /** `logo_url` / `logo_dark_url` per theme (12.19). */
      logo_url: z.string().nullable(),
      logo_dark_url: z.string().nullable(),
    }),
  ),
  environments: z.array(
    z.object({
      id: z.string(),
      store_id: z.string(),
      name: z.string(),
      slug: z.string(),
      type: EnvironmentTypeSchema,
      region: z.string(),
      status: EnvironmentStatusSchema,
    }),
  ),
});
export type SwitchTargets = z.infer<typeof SwitchTargetsSchema>;

export const dashboardSwitchTargets = registry.define({
  name: 'dashboard.switch_targets',
  surface: 'org',
  kind: 'get',
  title: 'List switch targets',
  summary:
    'The organizations, stores and environments the signed-in user can open from the header switchers.',
  input: z.object({}),
  output: SwitchTargetsSchema,
  // The user is not in an organization yet when the dashboard opens: what they can open is what
  // their memberships and role assignments cover (F02.13), not a permission code.
  permissions: [],
  access: 'authenticated',
  http: { method: 'GET', path: '/dashboard/switch-targets' },
});

export const dashboardNavigation = registry.define({
  name: 'dashboard.navigation',
  surface: 'admin',
  kind: 'get',
  title: 'Get the dashboard navigation',
  summary:
    'The left navigation of the store dashboard resolved for the caller: items they may see, badges, plan gating and app items.',
  input: z.object({}),
  output: NavigationSchema,
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/dashboard/navigation' },
  mcp: { exclude: true, notes: 'Dashboard UI state (F25 §9): no value to agents.' },
});
