import {
  STORE_NAVIGATION,
  dashboardNavigation,
  flattenNavigation,
  type Navigation,
  registry,
  type NavItem,
} from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import { developmentNavigationSources } from '../src/dashboard/development-navigation-sources.js';
import { dashboardHandlers } from '../src/dashboard/dashboard.handlers.js';
import { developmentDirectory } from '../src/dashboard/development-directory.js';
import { createNavigationService } from '../src/dashboard/navigation.js';
import type { NavigationSources } from '../src/dashboard/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { Principal, ResolvedEnvironment } from '../src/gateway/ports.js';

const environment: ResolvedEnvironment = {
  id: '0194f8a0-0000-7000-8000-000000000001',
  organizationId: '0194f8a0-0000-7000-8000-000000000002',
  storeId: '0194f8a0-0000-7000-8000-000000000003',
  kind: 'production',
  status: 'active',
};

function principalWith(...permissions: string[]): Principal {
  return {
    actor: { type: 'user', id: 'usr_1' },
    organizationId: environment.organizationId,
    environmentId: environment.id,
    environmentAccess: 'all',
    permissions: new Set(['dashboard:read', ...permissions]),
  };
}

function sources(overrides: Partial<NavigationSources> = {}): NavigationSources {
  return { ...developmentNavigationSources, ...overrides };
}

const labels = (items: readonly NavItem[]) => items.map((item) => item.key);

describe('dashboard.navigation (F25 8.1)', () => {
  it('is in the Admin registry', () => {
    expect(registry.list('admin').map((operation) => operation.name)).toContain(
      'dashboard.navigation',
    );
  });

  it('AC-F25-01: a user with only orders:read and customers:read sees Home, Orders, Customers and Staff alerts', async () => {
    const nav = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('orders:read', 'customers:read'),
    });
    expect(nav.sections.map((section) => section.key)).toEqual([
      'home',
      'orders',
      'customers',
      'settings',
    ]);
    const byKey = Object.fromEntries(nav.sections.map((section) => [section.key, section.items]));
    expect(labels(byKey.orders ?? [])).toEqual(['orders']);
    expect(labels(byKey.customers ?? [])).toEqual([
      'customers',
      'customer_groups',
      'gdpr_requests',
    ]);
    expect(labels(byKey.settings ?? [])).toEqual(['customer_attributes', 'staff_alerts']);
    expect(dashboardNavigation.output.safeParse(nav).success).toBe(true);
  });

  it('hides sections without visible items and items without permission (BR-F25-02)', async () => {
    const nav = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith(),
    });
    expect(nav.sections.map((section) => section.key)).toEqual(['home', 'settings']);
  });

  it('leaves out pages that are not built yet, whatever the permissions', async () => {
    const nav = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('settings:read', 'payments:read', 'webhooks:read', 'api_keys:read'),
    });
    const settings = labels(
      nav.sections.find((section) => section.key === 'settings')?.items ?? [],
    );
    expect(settings).toContain('general_settings');
    for (const key of ['payments', 'webhooks', 'api_keys', 'mcp']) {
      expect(settings).not.toContain(key);
    }
    const all = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('analytics:read', 'reports:read', 'checkouts:read'),
    });
    expect(all.sections.map((section) => section.key)).toEqual(['home', 'analytics', 'settings']);
    // Search insights (F22.10) is the only built page of Analytics so far.
    expect(
      labels(all.sections.find((section) => section.key === 'analytics')?.items ?? []),
    ).toEqual(['search_insights']);
    // Reviews is built (F14.13): it shows once the user may read reviews.
    const reviews = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('reviews:read'),
    });
    expect(
      labels(reviews.sections.find((section) => section.key === 'customers')?.items ?? []),
    ).toEqual(['reviews']);
  });

  it('honours any(…) expressions', async () => {
    const nav = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('messages:read'),
    });
    const marketing = nav.sections.find((section) => section.key === 'marketing');
    expect(labels(marketing?.items ?? [])).toEqual(['campaigns']);
    expect(labels(marketing?.items[0]?.children ?? [])).toEqual([
      'one_time_emails',
      'message_log',
      'deliverability',
    ]);
  });

  it('puts the pages under an item in its place when the user may not open the item itself', async () => {
    const nav = await createNavigationService({ sources: sources() }).resolve({
      environment,
      principal: principalWith('tags:read'),
    });
    const catalog = nav.sections.find((section) => section.key === 'catalog');
    expect(labels(catalog?.items ?? [])).toEqual(['tags']);
  });

  it('marks plan-gated items with upsell and keeps them visible (BR-F25-02)', async () => {
    const nav = await createNavigationService({
      sources: sources({ hasEntitlement: ({ key }) => Promise.resolve(key !== 'loyalty.enabled') }),
    }).resolve({ environment, principal: principalWith('loyalty:read', 'discounts:read') });
    const marketing = nav.sections.find((section) => section.key === 'marketing')?.items ?? [];
    expect(marketing.find((item) => item.key === 'loyalty')).toMatchObject({
      upsell: true,
      plan_feature: 'loyalty.enabled',
    });
    expect(marketing.find((item) => item.key === 'discounts')?.upsell).toBe(false);
  });

  it('does not show an upsell item to a user without the permission', async () => {
    const nav = await createNavigationService({
      sources: sources({ hasEntitlement: () => Promise.resolve(false) }),
    }).resolve({ environment, principal: principalWith('orders:read') });
    expect(nav.sections.some((section) => section.key === 'marketing')).toBe(false);
  });

  it('caps badges at 99 and drops empty ones', async () => {
    const counts: Record<string, number> = { orders_unfulfilled_paid: 250, returns_requested: 0 };
    const nav = await createNavigationService({
      sources: sources({ badgeCount: ({ source }) => Promise.resolve(counts[source] ?? null) }),
    }).resolve({ environment, principal: principalWith('orders:read', 'returns:read') });
    const orders = nav.sections.find((section) => section.key === 'orders')?.items ?? [];
    expect(orders.find((item) => item.key === 'orders')?.badge).toEqual({
      count: 99,
      capped: true,
    });
    expect(orders.find((item) => item.key === 'returns')?.badge).toBeNull();
  });

  it('caches a badge count for 60 s per user and environment', async () => {
    let clock = 0;
    let calls = 0;
    const service = createNavigationService({
      now: () => clock,
      sources: sources({
        badgeCount: () => {
          calls += 1;
          return Promise.resolve(3);
        },
      }),
    });
    const caller = { environment, principal: principalWith('orders:read') };
    await service.resolve(caller);
    clock = 59_000;
    await service.resolve(caller);
    expect(calls).toBe(1);
    clock = 61_000;
    await service.resolve(caller);
    expect(calls).toBe(2);
  });

  it('appends app items to their section and puts pinned items first', async () => {
    const app: NavItem = {
      key: 'app_x',
      label_key: null,
      label: 'Reviews+',
      route: '/apps/x/reviews',
      icon: null,
      badge: null,
      upsell: false,
      plan_feature: null,
      setup: false,
      children: [],
    };
    const nav = await createNavigationService({
      sources: sources({
        appItems: ({ mountKey }) => Promise.resolve(mountKey === 'orders' ? [app] : []),
        pinnedItems: () => Promise.resolve([{ ...app, key: 'pin_1', label: 'Paid & unfulfilled' }]),
      }),
    }).resolve({ environment, principal: principalWith() });
    expect(nav.sections.map((section) => section.key)).toEqual([
      'pinned',
      'home',
      'orders',
      'settings',
    ]);
    expect(labels(nav.sections.find((section) => section.key === 'orders')?.items ?? [])).toEqual([
      'app_x',
    ]);
  });

  it('the static tree has unique keys and message keys', () => {
    const nodes = flattenNavigation(STORE_NAVIGATION);
    expect(new Set(nodes.map((item) => item.key)).size).toBe(nodes.length);
    expect(new Set(nodes.map((item) => item.labelKey)).size).toBe(nodes.length);
  });

  it('the handler needs an environment and uses the directory sources', async () => {
    const handlers = dashboardHandlers(developmentDirectory);
    const context = {
      requestId: 'req_1',
      principal: principalWith('orders:read'),
      environment,
    } as unknown as OperationContext;
    const nav: Navigation = await handlers.navigation({}, context);
    expect(labels(nav.sections.flatMap((section) => section.items))).toContain('orders');
    await expect(handlers.navigation({}, { ...context, environment: null })).rejects.toMatchObject({
      items: [{ code: 'ENVIRONMENT_REQUIRED' }],
    });
  });
});
