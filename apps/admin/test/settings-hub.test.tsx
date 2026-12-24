import { STORE_NAVIGATION } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SETTINGS_GROUPS, settingsDescriptionMessages } from '../src/features/navigation';
import { renderDashboard } from './dashboard-fixture';

const PERMISSIONS = [
  'settings:read',
  'channels:read',
  'taxes:read',
  'payments:read',
  'webhooks:read',
];
const HUB = '/demo/webshop/production/settings';
const main = () => within(screen.getByRole('main'));

describe('settings page (F25 12.2)', () => {
  it('opens from one sidebar link that has no child items', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/demo/webshop/production', { permissions: PERMISSIONS });
    const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
    expect(nav.queryByRole('button', { name: 'Settings' })).toBeNull();
    expect(nav.queryByRole('link', { name: 'Channels' })).toBeNull();

    await user.click(nav.getByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(HUB);
    expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the sidebar link active on a page under settings', async () => {
    renderDashboard(`${HUB}/taxes`, { permissions: PERMISSIONS });
    const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
    expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('groups only the pages the user may open', async () => {
    renderDashboard(HUB, { permissions: PERMISSIONS });
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    const groups = main()
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(groups).toEqual(['Store', 'Markets & channels', 'Orders & checkout', 'Data']);
    const taxes = main().getByRole('link', { name: 'Taxes' });
    expect(taxes).toHaveAttribute('href', `${HUB}/taxes`);
    expect(taxes).toHaveAccessibleDescription('Tax classes, rates and a tax simulator');
    expect(main().queryByRole('link', { name: 'Warehouses' })).toBeNull();
    // Allowed, but the page is not built yet.
    expect(main().queryByRole('link', { name: 'Payments' })).toBeNull();
  });

  it('filters by name and description, and says when nothing matches', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard(HUB, { permissions: PERMISSIONS });
    const search = await screen.findByRole('searchbox', { name: 'Search settings' });
    await user.type(search, 'VAT');
    await waitFor(() => {
      expect(main().getAllByRole('link')).toHaveLength(1);
    });
    expect(main().getByRole('link', { name: 'Legal & company' })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ q: 'VAT' });

    await user.clear(search);
    await user.type(search, 'qzxw');
    expect(await screen.findByText('No settings match “qzxw”')).toBeInTheDocument();
  });

  it('hides an item exactly as long as its page does not exist', () => {
    const { router } = renderDashboard(HUB, { permissions: PERMISSIONS });
    const items = STORE_NAVIGATION.find((section) => section.key === 'settings')?.items ?? [];
    const missing = items
      .filter((item) => item.route.startsWith('/settings'))
      .filter((item) =>
        router
          .matchRoutes(`/demo/webshop/production${item.route}`, {})
          .some((match) => match.routeId === '/$orgSlug/$storeSlug/$envSlug/$'),
      )
      .map((item) => item.key);
    expect(items.filter((item) => item.planned).map((item) => item.key)).toEqual(missing);
  });

  it('gives every settings item one group and a description', () => {
    const keys = (STORE_NAVIGATION.find((section) => section.key === 'settings')?.items ?? [])
      .map((item) => item.key)
      .filter((key) => key !== 'settings_hub')
      // A tab of Media settings that also has a card of its own.
      .concat('image_presets')
      .sort();
    expect(SETTINGS_GROUPS.flatMap((group) => group.items).sort()).toEqual(keys);
    expect(Object.keys(settingsDescriptionMessages).sort()).toEqual(keys);
  });
});
