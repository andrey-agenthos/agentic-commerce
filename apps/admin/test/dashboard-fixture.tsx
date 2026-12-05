import {
  STORE_NAVIGATION,
  evaluatePermissionExpression,
  type DashboardContext,
  type Navigation,
  type NavSection,
  type SwitchTargets,
} from '@commerce/contracts';
import { QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { Providers } from '../src/app/providers';
import { createAppRouter } from '../src/app/router';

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

/** What `dashboard.navigation` would answer: the static tree filtered by permission (no badges, no gating). */
export function navigationFor(
  permissions: readonly string[],
  overrides: (section: NavSection) => NavSection = (section) => section,
): Navigation {
  const sections = STORE_NAVIGATION.flatMap((section): NavSection[] => {
    const items = section.items
      .filter((item) => evaluatePermissionExpression(item.visibleIf, permissions))
      .map((item) => ({
        key: item.key,
        label_key: item.labelKey,
        label: null,
        route: item.route,
        icon: null,
        badge: null,
        upsell: false,
        plan_feature: item.planFeature ?? null,
        children: [],
      }));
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
  /** Answer `dashboard.context` with this status instead (an error envelope). */
  contextFailure?: { status: number; code: string; details?: Record<string, unknown> };
  /** Answers other operations; return undefined to fall through to the 404. */
  handle?: (url: string, init?: RequestInit) => Response | undefined;
};

/** A fetch that answers the two `dashboard.*` operations and records every request. */
export function fakeApi({
  permissions = ['orders:read'],
  contextFailure,
  handle,
  navigation,
}: FakeApiOptions = {}) {
  const urls: string[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    const json = (status: number, body: unknown) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
    if (url.startsWith('/org/api/dashboard/switch-targets')) return json(200, TARGETS);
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
    const extra = handle?.(url, init);
    if (extra) return Promise.resolve(extra);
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
