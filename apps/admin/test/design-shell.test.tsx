import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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
});
