import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { violations } from './lib/axe';

const base = '/o/demo';

// Every route of the organization IA (F25 12.1) and the heading it opens with.
const ORG_ROUTES: readonly [string, string][] = [
  ['', 'Demo'],
  ['/stores', 'Stores'],
  ['/stores/new', 'Create store'],
  ['/stores/webshop', 'Shop'],
  ['/members', 'Members'],
  ['/members/mem_1', 'Member'],
  ['/roles', 'Roles'],
  ['/security/sso', 'SSO & domains'],
  ['/security/policies', 'Policies'],
  ['/billing', 'Plan'],
  ['/billing/usage', 'Usage'],
  ['/billing/invoices', 'Invoices'],
  ['/billing/payment', 'Payment methods & details'],
  ['/api-keys', 'Organization API keys'],
  ['/audit-log', 'Audit log'],
  ['/settings', 'Organization settings'],
];

afterEach(() => {
  window.localStorage.clear();
});

describe('organization dashboard layout (F25.3)', () => {
  it.each(ORG_ROUTES)('opens %s', async (path, heading) => {
    renderDashboard(`${base}${path}`);
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
  });

  it('shows the sidebar sections with the stores and their environments nested', async () => {
    renderDashboard(base);
    const nav = within(await screen.findByRole('navigation', { name: 'Organization navigation' }));
    for (const name of [
      'Home',
      'Members',
      'Roles',
      'Security',
      'Billing',
      'Audit log',
      'Settings',
    ]) {
      expect(nav.getByRole('link', { name })).toBeInTheDocument();
    }
    expect(nav.getByRole('link', { name: 'Access tokens' })).toHaveAttribute(
      'href',
      '/o/demo/api-keys',
    );
    expect(nav.getByRole('link', { name: 'Create store' })).toHaveAttribute(
      'href',
      '/o/demo/stores/new',
    );
    expect(nav.getByRole('link', { name: /^Shop/ })).toHaveAttribute(
      'href',
      '/o/demo/stores/webshop',
    );
    expect(nav.getByRole('link', { name: 'Staging' })).toHaveAttribute(
      'href',
      '/o/demo/stores/webshop#env-staging',
    );
    expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('has no accessibility violations on the overview and a store', async () => {
    const overview = renderDashboard(base);
    await screen.findByRole('heading', { level: 1, name: 'Demo' });
    expect(await violations(overview.container)).toEqual([]);
    overview.unmount();
    const detail = renderDashboard(`${base}/stores/webshop`);
    await screen.findByRole('heading', { level: 1, name: 'Shop' });
    expect(await violations(detail.container)).toEqual([]);
  });

  it('folds a store and marks the current section', async () => {
    const user = userEvent.setup();
    renderDashboard(`${base}/billing/usage`);
    const nav = within(await screen.findByRole('navigation', { name: 'Organization navigation' }));
    expect(nav.getByRole('link', { name: 'Billing' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Staging' })).toBeInTheDocument();
    await user.click(nav.getByRole('button', { name: 'Shop' }));
    expect(nav.queryByRole('link', { name: 'Staging' })).toBeNull();
  });

  it('lists environments of a store with a way into each dashboard', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard(`${base}/stores/webshop`);
    await screen.findByRole('heading', { level: 1, name: 'Shop' });
    const row = screen.getByRole('row', { name: /Staging/ });
    expect(within(row).getByText('staging')).toBeInTheDocument();
    await user.click(within(row).getByRole('link', { name: 'Open dashboard of Staging' }));
    expect(router.state.location.pathname).toBe('/demo/webshop/staging');
  });

  it('says so when the store is not in this organization', async () => {
    renderDashboard(`${base}/stores/nope`);
    expect(await screen.findByRole('alert')).toHaveTextContent('This store does not exist');
  });

  it('opens Security on SSO & domains and switches between its tabs', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard(`${base}/security`);
    await screen.findByRole('heading', { level: 1, name: 'SSO & domains' });
    expect(router.state.location.pathname).toBe('/o/demo/security/sso');
    await user.click(screen.getByRole('link', { name: 'Policies' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Policies' })).toBeInTheDocument();
  });
});

describe('personal account (F25.3)', () => {
  it.each([
    ['/account', 'Profile'],
    ['/account/profile', 'Profile'],
    ['/account/security', 'Security'],
    ['/account/sessions', 'Sessions'],
    ['/account/tokens', 'Personal access tokens'],
    ['/account/notifications', 'Notifications'],
    ['/account/organizations', 'Organizations'],
    ['/account/appearance', 'Appearance'],
  ])('opens %s', async (path, heading) => {
    renderDashboard(path);
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
  });

  it('is reached from the account menu', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production', {
      permissions: ['orders:read'],
    });
    await screen.findByRole('navigation', { name: 'Main navigation' });
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Account settings' }));
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    expect(router.state.location.pathname).toBe('/account/profile');
  });

  it('changes the theme on Appearance and leads to the environment alert settings', async () => {
    const user = userEvent.setup();
    renderDashboard('/account/appearance');
    await user.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(window.localStorage.getItem('ui.theme')).toBe('dark');
    await user.click(screen.getByRole('link', { name: 'Notifications' }));
    expect(await screen.findByRole('link', { name: 'Shop · Staging' })).toHaveAttribute(
      'href',
      '/demo/webshop/staging/account/notifications',
    );
  });

  it('lists the organizations of the user', async () => {
    renderDashboard('/account/organizations');
    expect(await screen.findByRole('link', { name: 'Open Demo' })).toHaveAttribute(
      'href',
      '/o/demo',
    );
  });
});
