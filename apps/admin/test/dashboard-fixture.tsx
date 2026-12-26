import {
  STORE_NAVIGATION,
  evaluatePermissionExpression,
  type DashboardContext,
  type Navigation,
  type NavItem,
  type NavNodeDefinition,
  type NavSection,
  type SwitchTargets,
} from '@commerce/contracts';
import { QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { Providers } from '../src/app/providers';
import { createAppRouter } from '../src/app/router';

export const ORG_PERMISSIONS = [
  'org.members:read',
  'org.members:write',
  'org.members:invite',
  'org.members:remove',
  'org.roles:read',
  'org.roles:write',
  'org.settings:read',
  'org.settings:manage_security',
  'org.ownership:transfer',
];

export const TARGETS: SwitchTargets = {
  organizations: [{ id: 'org_1', name: 'Demo', slug: 'demo' }],
  stores: [
    {
      id: 'sto_1',
      organization_id: 'org_1',
      name: 'Shop',
      slug: 'webshop',
      logo_url: null,
      logo_dark_url: null,
    },
  ],
  environments: [
    {
      id: 'env_prod',
      store_id: 'sto_1',
      name: 'Production',
      slug: 'production',
      type: 'production',
      region: 'eu',
      status: 'active',
    },
    {
      id: 'env_stg',
      store_id: 'sto_1',
      name: 'Staging',
      slug: 'staging',
      type: 'staging',
      region: 'eu',
      status: 'active',
    },
  ],
};

export const ORGANIZATION = {
  id: 'org_1',
  name: 'Demo',
  slug: 'demo',
  logo_url: null,
  primary_email: 'owner@example.test',
  primary_email_verified: true,
  pending_primary_email: null,
  default_region_code: 'eu-central',
  home_region_code: 'eu-central',
  default_ui_language: 'en',
  website_url: null,
  company_size: null,
  industry: null,
  status: 'active',
  status_reason: '',
  status_changed_at: '2026-01-01T00:00:00.000Z',
  security: {
    mfa_required: false,
    mfa_grace_period_days: 0,
    mfa_allowed_methods: [],
    session_idle_timeout_minutes: null,
    session_absolute_lifetime_hours: null,
    ip_allowlist: [],
    allowed_email_domains: [],
    support_access_enabled: false,
  },
  scheduled_deletion_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 1,
  metadata: {},
};

const CHANNELS: Record<string, DashboardContext['channels']> = {
  env_prod: [
    {
      id: 'chn_pl_prod',
      name: 'Poland',
      slug: 'pl',
      code: 'PL',
      currency: 'PLN',
      color: '#000',
      status: 'active',
    },
  ],
  env_stg: [
    {
      id: 'chn_pl_stg',
      name: 'Poland',
      slug: 'pl',
      code: 'PL',
      currency: 'PLN',
      color: '#000',
      status: 'active',
    },
  ],
};

export function contextFor(environmentId: string, permissions: string[]): DashboardContext {
  const environment = TARGETS.environments.find((item) => item.id === environmentId);
  if (!environment) throw new Error(`unknown environment ${environmentId}`);
  return {
    organization: { id: 'org_1', name: 'Demo', slug: 'demo' },
    store: { id: 'sto_1', name: 'Shop', slug: 'webshop' },
    environment: {
      id: environment.id,
      name: environment.name,
      slug: environment.slug,
      type: environment.type,
      region: 'eu',
      status: 'active',
      banner: environment.type === 'production' ? null : { data_may_be_reset: false },
    },
    user: {
      id: 'usr_1',
      name: 'Ana',
      avatar: null,
      dashboard_language: 'en',
      locale: 'en',
      timezone: 'UTC',
    },
    i18n: {
      language: 'en',
      formatting_locale: 'en',
      direction: 'ltr',
      catalog_manifest: {},
      overrides_etag: null,
    },
    permissions,
    channel_scope: { restricted: false, channel_ids: [] },
    channels: CHANNELS[environmentId] ?? [],
    plan: { key: 'growth', entitlements: {} },
    store_settings: {
      store_name: 'Shop',
      timezone: 'UTC',
      logo_url: null,
      logo_dark_url: null,
      weight_unit: 'kg',
      dimension_unit: 'cm',
    },
    content_locales: ['en'],
    default_locale: 'en',
    feature_flags: {},
  };
}

/** What `dashboard.navigation` would answer: the static tree without planned pages, filtered by permission (no badges, no gating). */
export function navigationFor(
  permissions: readonly string[],
  overrides: (section: NavSection) => NavSection = (section) => section,
): Navigation {
  const sections = STORE_NAVIGATION.flatMap((section): NavSection[] => {
    const resolve = (item: NavNodeDefinition): NavItem[] => {
      const children = (item.children ?? []).flatMap(resolve);
      if (item.planned || !evaluatePermissionExpression(item.visibleIf, permissions)) {
        return children;
      }
      const resolved: NavItem = {
        key: item.key,
        label_key: item.labelKey,
        label: null,
        route: item.route,
        icon: null,
        badge: null,
        upsell: false,
        plan_feature: item.planFeature ?? null,
        setup: item.setup ?? false,
        children,
      };
      return [resolved];
    };
    const items = section.items.flatMap(resolve);
    return items.length === 0
      ? []
      : [overrides({ key: section.key, label_key: section.labelKey, items })];
  });
  return { sections };
}

type FakeApiOptions = {
  /** Replace sections of the navigation answer (badges, upsell). */
  navigation?: (section: NavSection) => NavSection;
  permissions?: string[];
  /** Organization permission codes of `organization.get` (`my_permissions`); everything F02 by default. */
  orgPermissions?: string[];
  /** Answer `dashboard.context` with this status instead (an error envelope). */
  contextFailure?: { status: number; code: string; details?: Record<string, unknown> };
  /** Answers other operations; return undefined to fall through to the 404. */
  handle?: (url: string, init?: RequestInit) => Response | undefined;
};

/** The signed-in user of `me.get` (F01.7 account screens). */
export const ME = {
  id: 'usr_1',
  email: 'ana@example.com',
  email_verified: true,
  full_name: 'Ana',
  phone: null,
  avatar_url: null,
  locale: 'en-US',
  dashboard_language: 'en',
  timezone: 'Europe/Sarajevo',
  date_format: 'locale',
  marketing_opt_in: false,
  status: 'active',
  has_password: true,
  login_methods: ['password'],
  password_set_at: null,
  mfa: { enabled: false, default_factor_id: null, recovery_codes_remaining: 0, factors: [] },
  org_requirements: [],
  managed_by_scim: false,
  csrf_token: null,
  must_change_password: false,
  deletion_requested_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  version: 1,
};

const HOME_LAYOUT = {
  layout_key: 'home',
  resolved_from: 'environment_default',
  role: null,
  widgets: [],
  version: 1,
};

/** A fetch that answers the two `dashboard.*` operations and records every request. */
export function fakeApi({
  permissions = ['orders:read'],
  contextFailure,
  handle,
  navigation,
  orgPermissions = ORG_PERMISSIONS,
}: FakeApiOptions = {}) {
  const urls: string[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    const json = (status: number, body: unknown) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
    const first = handle?.(url, init);
    if (first) return Promise.resolve(first);
    // Home without cards; its own tests answer this themselves.
    if (url.startsWith('/env/api/dashboard-layout')) return json(200, HOME_LAYOUT);
    if (url === '/org/api/me') return json(200, ME);
    if (url === '/org/api/me/sessions') return json(200, { items: [] });
    if (url.startsWith('/org/api/me/security-events'))
      return json(200, { items: [], next_cursor: null });
    if (url === '/org/api/organization/demo' || url === '/org/api/organization/org_1') {
      return json(200, { ...ORGANIZATION, my_permissions: orgPermissions, owner_count: 1 });
    }
    if (url.startsWith('/org/api/dashboard/switch-targets')) return json(200, TARGETS);
    if (url.startsWith('/org/api/permission')) {
      return json(200, {
        items: ['orders:read', 'orders:refund', 'products:read'].map((code, sort) => ({
          code,
          resource: code.split(':')[0],
          action: code.split(':')[1],
          scope: 'environment',
          module: 'F18',
          group_key: code.startsWith('orders') ? 'orders' : 'catalog',
          name: `Name of ${code}`,
          description: '',
          implies: code === 'orders:refund' ? ['orders:read'] : [],
          is_sensitive: code === 'orders:refund',
          is_channel_scoped: false,
          requires_entitlement: null,
          is_grantable_to_users: true,
          available: true,
          sort,
        })),
      });
    }
    if (url.startsWith('/org/api/role')) {
      const role = (id: string, name: string, codes: string[], superAccess = false) => ({
        id,
        level: 'store',
        key: null,
        is_system: !superAccess,
        name,
        description: null,
        color: null,
        has_super_access: superAccess,
        system_version: 1,
        assignment_count: 2,
        permission_codes: codes,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        version: 1,
      });
      return json(200, {
        items: [
          role('rol_1', 'Order manager', ['orders:refund']),
          role('rol_2', 'Owner', [], true),
        ],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      });
    }
    if (url.startsWith('/org/api/organization') && init?.method === 'POST') {
      return json(201, { ...ORGANIZATION, name: 'Fresh', slug: 'fresh' });
    }
    if (url.startsWith('/org/api/organization')) {
      return json(200, {
        items: [
          {
            organization: ORGANIZATION,
            membership_status: 'active',
            org_role: null,
            stores_count: 1,
          },
        ],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      });
    }
    if (url.startsWith('/env/api/dashboard/navigation')) {
      return json(200, navigationFor(permissions, navigation));
    }
    if (url.startsWith('/env/api/dashboard/context')) {
      if (contextFailure) {
        const { status, code, details } = contextFailure;
        return json(status, {
          errors: [
            { code, message: code, message_key: `errors.${code}`, ...(details ? { details } : {}) },
          ],
          request_id: 'req_test',
          documentation_url: 'https://docs.test',
        });
      }
      const environmentId = new Headers(init?.headers).get('X-Environment') ?? '';
      return json(200, contextFor(environmentId, permissions));
    }
    // The taxes screen (F12) opens on these two lists; the shell tests only need it to render.
    if (url.startsWith('/env/api/tax-class/list')) return json(200, { items: [] });
    if (url.startsWith('/env/api/tax-rate/list')) return json(200, { items: [] });
    return json(404, {
      errors: [{ code: 'NOT_FOUND', message: 'x', message_key: 'x' }],
      request_id: 'r',
      documentation_url: 'd',
    });
  };
  return { fetchFn, urls };
}

export function renderDashboard(initialPath: string, api: FakeApiOptions = {}) {
  const fake = fakeApi(api);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter({
    queryClient,
    api: { baseUrl: '', fetch: fake.fetchFn },
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const view = render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...view, router, urls: fake.urls };
}
