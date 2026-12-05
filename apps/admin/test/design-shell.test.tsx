import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

describe('admin design alignment (spec/design/admin-ui)', () => {
  it('puts the navigation in the near-black sidebar with the store switcher, notifications and search', async () => {
    renderDashboard('/demo/webshop/production', { permissions: ['orders:read'] });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    const sidebar = nav.closest('aside');
    expect(sidebar).toHaveClass('sb-dark');
    const side = within(sidebar as HTMLElement);
    expect(side.getByRole('button', { name: 'Switch store' })).toBeInTheDocument();
    expect(side.getByRole('button', { name: 'Switch environment' })).toBeInTheDocument();
    expect(side.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    expect(side.getByRole('button', { name: 'Search' })).toBeInTheDocument();
    // No top header any more: the page header carries the title.
    expect(screen.queryByRole('banner', { name: 'Header' })).toBeNull();
  });

  it('collapses the sidebar to the icon rail from the page header toggle', async () => {
    const user = userEvent.setup();
    renderDashboard('/demo/webshop/production', { permissions: ['orders:read'] });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    const sidebar = nav.closest('aside') as HTMLElement;
    expect(sidebar).not.toHaveAttribute('data-collapsed');
    await user.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
  });

  it('opens the command palette with Ctrl+K and jumps to a page', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production', {
      permissions: ['orders:read'],
    });
    await screen.findByRole('navigation', { name: 'Main navigation' });
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox'), 'orders');
    await user.click(await within(dialog).findByRole('option', { name: 'Orders' }));
    expect(router.state.location.pathname).toBe('/demo/webshop/production/orders');
  });

  it('starts with every navigation section folded and opens one on click', async () => {
    const user = userEvent.setup();
    renderDashboard('/demo/webshop/production', { permissions: ['orders:read'] });
    const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
    const toggles = nav.getAllByRole('button', { expanded: false });
    expect(toggles.length).toBeGreaterThan(0);
    expect(nav.queryByRole('button', { expanded: true })).toBeNull();
    await user.click(toggles[0] as HTMLElement);
    expect(nav.getAllByRole('button', { expanded: true })).toHaveLength(1);
  });

  it('switches the theme from the account menu and remembers it', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('ui.theme');
    renderDashboard('/demo/webshop/production', { permissions: ['orders:read'] });
    await screen.findByRole('navigation', { name: 'Main navigation' });
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(await screen.findByRole('menuitem', { name: 'Account settings' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('menuitem', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('t-dark');
    expect(window.localStorage.getItem('ui.theme')).toBe('dark');
    window.localStorage.removeItem('ui.theme');
  });

  it('signs out from the account menu and lands on the sign-in page', async () => {
    const user = userEvent.setup();
    const { router, urls } = renderDashboard('/demo/webshop/production', {
      permissions: ['orders:read'],
      handle: (url) =>
        url.includes('sign-out') || url.includes('sign_out')
          ? new Response(JSON.stringify({ ok: true }), { status: 200 })
          : undefined,
    });
    await screen.findByRole('navigation', { name: 'Main navigation' });
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/sign-in');
    });
    expect(urls.some((url) => /sign[-_]out/.test(url))).toBe(true);
  });
});
