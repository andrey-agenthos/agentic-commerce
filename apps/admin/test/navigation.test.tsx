import { STORE_NAVIGATION, flattenNavigation } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { navItemMessages, navSectionMessages } from '../src/features/navigation';
import { renderDashboard } from './dashboard-fixture';

const sidebar = () => screen.findByRole('navigation', { name: 'Main navigation' });

describe('navigation (AC-F25-01)', () => {
  it('shows only what orders:read and customers:read allow', async () => {
    renderDashboard('/demo/webshop/production', { permissions: ['orders:read', 'customers:read'] });
    const nav = within(await sidebar());

    const sections = nav
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(sections).toEqual(['Orders', 'Customers']);
    expect(nav.getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(nav.getByRole('link', { name: 'Orders' })).toBeInTheDocument();
    expect(nav.queryByRole('link', { name: 'Draft orders' })).toBeNull();
    expect(nav.queryByRole('link', { name: 'Returns' })).toBeNull();
    for (const name of ['Customers', 'Customer groups']) {
      expect(nav.getByRole('link', { name })).toBeInTheDocument();
    }
    for (const name of ['Wishlists', 'GDPR requests', 'Products']) {
      expect(nav.queryByRole('link', { name })).toBeNull();
    }
    expect(nav.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(nav.queryByRole('link', { name: 'Staff alerts' })).toBeNull();
  });

  it('marks the current page and navigates without a reload', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production', {
      permissions: ['orders:read'],
    });
    const nav = within(await sidebar());
    expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');

    await user.click(nav.getByRole('link', { name: 'Orders' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/demo/webshop/production/orders');
    expect(nav.getByRole('link', { name: 'Orders' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  it('renders badges, capped at 99+', async () => {
    renderDashboard('/demo/webshop/production', {
      permissions: ['orders:read', 'returns:read'],
      navigation: (section) => ({
        ...section,
        items: section.items.map((item) =>
          item.key === 'orders'
            ? { ...item, badge: { count: 99, capped: true } }
            : item.key === 'returns'
              ? { ...item, badge: { count: 4, capped: false } }
              : item,
        ),
      }),
    });
    const nav = within(await sidebar());
    expect(nav.getByRole('link', { name: /^Orders\s*99\+$/ })).toBeInTheDocument();
    expect(nav.getByRole('link', { name: /^Returns\s*4$/ })).toBeInTheDocument();
  });

  it('shows plan-gated items with an Upgrade tag that open the upsell page (BR-F25-02)', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production', {
      permissions: ['loyalty:read'],
      navigation: (section) => ({
        ...section,
        items: section.items.map((item) =>
          item.key === 'loyalty' ? { ...item, upsell: true } : item,
        ),
      }),
    });
    const link = within(await sidebar()).getByRole('link', { name: /^Loyalty\s*Upgrade$/ });
    await user.click(link);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Not included in your plan' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/demo/webshop/production/upgrade/loyalty.enabled');
    expect(
      screen.getByText(/loyalty\.enabled is not part of your current plan/),
    ).toBeInTheDocument();
  });
});

/** Every read permission the tree asks for. */
const ALL_READS = [
  ...new Set(
    JSON.stringify(flattenNavigation().map((item) => item.visibleIf)).match(/[a-z_.]+:read/g),
  ),
];

describe('the short sidebar (F25 12.2)', () => {
  it('lists 28 links for someone who may open everything, each with a page behind it', async () => {
    const { router } = renderDashboard('/demo/webshop/production', { permissions: ALL_READS });
    const nav = within(await sidebar());
    const links = nav.getAllByRole('link', { hidden: true });
    expect(links).toHaveLength(28);
    for (const link of links) {
      const path = new URL(link.getAttribute('href') ?? '', 'http://x').pathname;
      const route = router.matchRoutes(path).at(-1)?.routeId;
      expect(route, path).not.toMatch(/\/\$$/);
    }
  });

  it('puts setup items after the daily ones', async () => {
    renderDashboard('/demo/webshop/production', { permissions: ALL_READS });
    const nav = within(await sidebar());
    const names = nav.getAllByRole('link', { hidden: true }).map((link) => link.textContent);
    expect(names.slice(names.indexOf('Media library'), names.indexOf('Customers'))).toEqual([
      'Media library',
      'Product types',
      'Attributes',
    ]);
  });

  it('opens Vouchers from the tabs of Discounts and keeps Discounts active', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production/promotions', {
      permissions: ['discounts:read'],
    });
    const nav = within(await sidebar());
    const tabs = within(await screen.findByRole('tablist', { name: 'Pages of this area' }));
    expect(tabs.getByRole('tab', { name: 'Promotions' })).toHaveAttribute('aria-selected', 'true');
    await user.click(tabs.getByRole('tab', { name: 'Vouchers' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Vouchers' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/demo/webshop/production/vouchers');
    expect(nav.getByRole('link', { name: 'Discounts', hidden: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('opens Tags from its tab next to the title of Products', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production/products', {
      permissions: ['products:read', 'tags:read'],
    });
    const tabs = await screen.findByRole('tablist', { name: 'Pages of this area' });
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('Products');
    await user.click(within(tabs).getByRole('tab', { name: 'Tags' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tags' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/demo/webshop/production/tags');
  });
});

describe('navigation messages', () => {
  it('has a message for every label key of the tree, with the key `dashboard.navigation` returns', () => {
    for (const section of STORE_NAVIGATION) {
      expect(navSectionMessages[section.key]?.key, section.key).toBe(section.labelKey);
    }
    for (const item of flattenNavigation()) {
      expect(navItemMessages[item.key]?.key, item.key).toBe(item.labelKey);
    }
    expect(navSectionMessages.pinned?.key).toBe('shell.nav.section_pinned');
  });
});

describe('navigation links', () => {
  it('opens the personal account outside the store, carrying the environment', async () => {
    renderDashboard('/demo/webshop/staging/settings', { permissions: [] });
    const link = await screen.findByRole('link', { name: 'Staff alerts' });
    expect(link).toHaveAttribute('href', '/account/notifications?env=staging');
  });
});
