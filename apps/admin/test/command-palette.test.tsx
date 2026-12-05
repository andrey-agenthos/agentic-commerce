import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composePalette, fuzzyScore, parseQuery, type PaletteEntry } from '../src/shared/command';
import { renderDashboard } from './dashboard-fixture';

const entry = (id: string, label: string, extra: Partial<PaletteEntry> = {}): PaletteEntry => ({
  id,
  kind: 'navigation',
  label,
  group: 'Pages',
  run: () => undefined,
  ...extra,
});
const headings = {
  recent: 'Recent',
  navigation: 'Pages',
  action: 'Actions',
  suggested: 'Suggested',
};

describe('palette ranking (F25 §8.4)', () => {
  it('scores prefix above word prefix above subsequence, ignoring case and diacritics', () => {
    expect(fuzzyScore('ord', 'Orders')).toBe(1);
    expect(fuzzyScore('ord', 'Draft orders')).toBe(0.8);
    expect(fuzzyScore('odr', 'Orders')).toBe(0.5);
    expect(fuzzyScore('zz', 'Orders')).toBe(0);
    expect(fuzzyScore('cas', 'Čaša')).toBe(1);
    expect(fuzzyScore('djo', 'Đorđe')).toBe(0);
    expect(fuzzyScore('d', 'Orders')).toBe(0);
  });

  it('reads the mode from the first character', () => {
    expect(parseQuery('>create')).toEqual({ mode: 'actions', text: 'create' });
    expect(parseQuery('/ord')).toEqual({ mode: 'goto', text: 'ord' });
    expect(parseQuery('1042')).toEqual({ mode: 'search', text: '1042' });
  });

  it('orders recent, entity hits, pages, actions and drops a recent entity from the hits', () => {
    const visit = { entity_type: 'order', entity_id: 'o1', label: 'Order 1', route: '/o1' };
    const sections = composePalette('ord', {
      recents: [entry('recent:o1', 'Order 1', { kind: 'recent', visit })],
      entities: [
        entry('entity:o1', 'Order 1', { kind: 'entity', group: 'Orders', visit }),
        entry('entity:o2', 'Order 2', { kind: 'entity', group: 'Orders' }),
      ],
      navigation: [entry('p', 'Orders')],
      actions: [entry('a', 'Create order', { kind: 'action' })],
      headings,
    });
    expect(sections.map((section) => section.key)).toEqual([
      'recent',
      'entity:Orders',
      'navigation',
      'action',
    ]);
    expect(sections[1]?.entries.map((item) => item.id)).toEqual(['entity:o2']);
  });

  it('shows recents and suggested actions for an empty query, and caps the total at 30', () => {
    const many = Array.from({ length: 40 }, (_, index) =>
      entry(`p${String(index)}`, `Order ${String(index)}`),
    );
    const empty = composePalette('', {
      recents: many.slice(0, 8),
      entities: [],
      navigation: many,
      actions: [entry('a', 'Create', { suggested: true }), entry('b', 'Other')],
      headings,
    });
    expect(empty.map((section) => [section.key, section.entries.length])).toEqual([
      ['recent', 5],
      ['suggested', 1],
    ]);
    const typed = composePalette('order', {
      recents: many.slice(0, 3),
      entities: many.map((item) => ({ ...item, group: 'Orders' })),
      navigation: many,
      actions: [],
      headings,
    });
    expect(typed.flatMap((section) => section.entries)).toHaveLength(30);
  });
});

const preferences =
  (recent: unknown[] = []) =>
  (url: string) =>
    url.startsWith('/env/api/user-preference')
      ? new Response(JSON.stringify({ values: { 'nav.recent': recent }, defaults: [] }), {
          status: 200,
        })
      : undefined;

async function openPalette(permissions: string[], recent: unknown[] = []) {
  const user = userEvent.setup();
  const view = renderDashboard('/demo/webshop/production', {
    permissions,
    handle: preferences(recent),
  });
  await screen.findByRole('navigation', { name: 'Main navigation' });
  await user.keyboard('{Control>}k{/Control}');
  const dialog = await screen.findByRole('dialog');
  return { user, view, dialog, input: within(dialog).getByRole('combobox') };
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('command palette (AC-F25-10 surface)', () => {
  it('opens on recent visits and suggested actions', async () => {
    const recent = [
      {
        entity_type: 'order',
        entity_id: 'o1',
        label: 'Order #1042',
        route: '/demo/webshop/production/orders',
        visited_at: '2026-01-01T00:00:00.000Z',
      },
    ];
    const { dialog, user, view } = await openPalette(['orders:read', 'channels:write'], recent);
    const option = await within(dialog).findByRole('option', { name: 'Order #1042' });
    expect(within(dialog).getByRole('option', { name: 'Create channel' })).toBeInTheDocument();
    await user.click(option);
    expect(view.router.state.location.pathname).toBe('/demo/webshop/production/orders');
  });

  it('lists only actions after ">" and only pages after "/", by permission', async () => {
    const { dialog, user, input } = await openPalette(['orders:read']);
    await user.type(input, '>');
    expect(
      await within(dialog).findByRole('option', { name: 'Notification preferences' }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: 'Create channel' })).toBeNull();
    expect(within(dialog).queryByRole('option', { name: 'Orders' })).toBeNull();
    await user.clear(input);
    await user.type(input, '/');
    expect(await within(dialog).findByRole('option', { name: 'Orders' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: 'Notification preferences' })).toBeNull();
  });

  it('finds an action by a word prefix and runs it', async () => {
    const { dialog, user, input, view } = await openPalette(['orders:read']);
    await user.type(input, 'notif');
    await user.click(
      await within(dialog).findByRole('option', { name: 'Notification preferences' }),
    );
    expect(view.router.state.location.pathname).toBe(
      '/demo/webshop/production/account/notifications',
    );
  });

  it('switches the theme from an action', async () => {
    const { dialog, user, input } = await openPalette(['orders:read']);
    await user.type(input, '>dark');
    await user.click(
      await within(dialog).findByRole('option', { name: 'Switch to the dark theme' }),
    );
    expect(window.localStorage.getItem('ui.theme')).toBe('dark');
  });

  it('offers list searches when nothing matches', async () => {
    const { dialog, user, input } = await openPalette(['orders:read']);
    await user.type(input, 'qzxw');
    expect(await within(dialog).findByText('No results for “qzxw”')).toBeInTheDocument();
    expect(
      await within(dialog).findByRole('option', { name: 'Search in Orders' }),
    ).toBeInTheDocument();
  });

  it('opens the highlighted page in a new tab with Ctrl+Enter', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, input } = await openPalette(['orders:read']);
    await user.type(input, '/orders');
    await screen.findByRole('option', { name: 'Orders' });
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Orders' })).toHaveAttribute(
        'data-selected',
        'true',
      );
    });
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(open).toHaveBeenCalledWith('/demo/webshop/production/orders', '_blank', 'noopener');
  });

  it('moves to the next group with Tab', async () => {
    const { dialog, user, input } = await openPalette(['orders:read', 'channels:write']);
    await user.type(input, 'o');
    await within(dialog).findAllByRole('option');
    const groups = within(dialog).getAllByRole('group');
    expect(groups.length).toBeGreaterThan(1);
    await user.keyboard('{Tab}');
    const selected = within(dialog)
      .getAllByRole('option')
      .find((option) => option.getAttribute('data-selected') === 'true');
    expect(selected?.closest('[role="group"]')).not.toBe(groups[0]);
  });
});
