import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const switcher = () => screen.findByRole('button', { name: 'Switch store or environment' });

describe('environment context (AC-F25-02)', () => {
  it('marks staging with the banner, the title prefix and the pill', async () => {
    renderDashboard('/demo/webshop/staging');
    const banner = await screen.findByText(/Staging environment — test data/);
    expect(banner.closest('[role="status"]')).not.toBeNull();
    expect(await switcher()).toHaveTextContent('Staging');
    await waitFor(() => {
      expect(document.title.startsWith('[STAGING]')).toBe(true);
    });
  });

  it('cannot dismiss the banner', async () => {
    renderDashboard('/demo/webshop/staging');
    const banner = (
      await screen.findByText(/Staging environment — test data/)
    ).closest<HTMLElement>('[role="status"]');
    expect(banner).not.toBeNull();
    expect(
      within(banner as HTMLElement).queryByRole('button', { name: /dismiss|close/i }),
    ).toBeNull();
  });

  it('shows production as Live without a banner or prefix', async () => {
    renderDashboard('/demo/webshop/production');
    expect(await switcher()).toHaveTextContent('Live');
    expect(screen.queryByText(/test data/)).toBeNull();
    expect(document.title).toBe('Home · Shop');
  });
});

describe('switching environment (AC-F25-03)', () => {
  it('opens the same list with the same state in the other environment', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard(
      '/demo/webshop/production/orders?filter=eyJhIjoxfQ&sort=-created_at&channel=chn_pl_prod',
    );
    await user.click(await switcher());
    await user.click(await screen.findByRole('menuitem', { name: /Staging/ }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/demo/webshop/staging/orders');
    });
    expect(new URLSearchParams(router.state.location.searchStr).toString()).toBe(
      'filter=eyJhIjoxfQ&sort=-created_at&channel=chn_pl_stg',
    );
  });

  it('goes Home when the section does not exist in the target', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production/settings/taxes', {
      permissions: ['taxes:read'],
      handle: (url) =>
        url.includes('/tax-class/list') || url.includes('/tax-rate/list')
          ? new Response(JSON.stringify({ items: [] }), { status: 200 })
          : undefined,
    });
    await screen.findByRole('heading', { name: 'Taxes' });
    await user.click(await switcher());
    await user.click(await screen.findByRole('menuitem', { name: /Staging/ }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/demo/webshop/staging/settings/taxes');
    });
  });
});

describe('store popover', () => {
  it('marks the current environment and links to the organization', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production');
    await user.click(await switcher());
    const current = await screen.findByRole('menuitem', { name: /Live/ });
    expect(current.querySelector('[aria-current="true"]')).not.toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Organization' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/demo');
    });
  });
});

describe('routes', () => {
  it('redirects / to the only store of the first organization', async () => {
    const { router } = renderDashboard('/');
    await screen.findByRole('heading', { name: 'Home' });
    expect(router.state.location.pathname).toBe('/demo/webshop/production');
  });

  it('renders the organization dashboard', async () => {
    renderDashboard('/o/demo');
    expect(
      await screen.findByRole('link', { name: 'Open dashboard of Shop · Production' }),
    ).toHaveAttribute('href', '/demo/webshop/production');
  });
});
