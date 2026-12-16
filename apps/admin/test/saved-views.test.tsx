import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { withRecentVisit, type RecentItem } from '../src/shared/preferences';
import { isDirty, isPristine, stateToDefinition, viewToSearch } from '../src/shared/views';
import { parseListState } from '../src/shared/list';
import { sampleOrdersList as ordersList } from './sample-orders-list';
import { order, page, renderList } from './list-fixture';

const three = [order(1), order(2), order(3)];

function savedView(id: string, name: string, filter: Record<string, unknown>) {
  return {
    id,
    resource_key: 'orders',
    name,
    description: null,
    owner_user_id: 'usr_1',
    visibility: 'private',
    shared_role_ids: [],
    is_system: false,
    sort_order: 0,
    icon: null,
    color: null,
    definition_schema_version: 1,
    definition: { filter, search: '', sort: [], columns: [] },
    can_edit: true,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

const unpaid = savedView('svw_unpaid', 'Needs payment', { charge_status: { in: ['unpaid'] } });

function respondWith(options: { defaultViewId?: string | null; pinned?: unknown[] }) {
  let pinned = options.pinned ?? [];
  return (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/saved-view')) {
      return {
        status: 200,
        body: { items: [unpaid], default_view_id: options.defaultViewId ?? null },
      };
    }
    if (url.pathname.endsWith('/user-preference')) {
      if (init?.method === 'PUT') {
        const sent = JSON.parse(init.body as string) as {
          items: { key: string; value: unknown[] }[];
        };
        pinned = sent.items[0]?.value ?? pinned;
      }
      return {
        status: 200,
        body: { values: { 'nav.pinned': pinned }, defaults: [] },
      };
    }
    return { status: 200, body: page(three) };
  };
}

describe('saved views (F25.5)', () => {
  it('maps a view to URL state and back', () => {
    const search = viewToSearch(unpaid as never);
    expect(search.view).toBe('svw_unpaid');
    expect(search.filter).toBeTruthy();
    const state = parseListState(search, ordersList);
    expect(isDirty(unpaid as never, state)).toBe(false);
    expect(isDirty(unpaid as never, { ...state, q: 'anna' })).toBe(true);
    expect(stateToDefinition(state).filter).toEqual({ charge_status: { in: ['unpaid'] } });
    expect(isPristine({})).toBe(true);
    expect(isPristine({ q: '' })).toBe(false);
  });

  it('keeps the newest 20 recent visits, one per entity', () => {
    const visit = (id: string): RecentItem => ({
      entity_type: 'order',
      entity_id: id,
      label: id,
      route: `/orders/${id}`,
      visited_at: '2026-01-01T00:00:00.000Z',
    });
    const many = Array.from({ length: 20 }, (_, index) => visit(String(index)));
    const next = withRecentVisit(many, visit('5'));
    expect(next).toHaveLength(20);
    expect(next[0]?.entity_id).toBe('5');
    expect(next.filter((item) => item.entity_id === '5')).toHaveLength(1);
    expect(withRecentVisit(many, visit('new'))).toHaveLength(20);
  });

  it('shows the active view in the filter bar and applies the default view when the URL has no state', async () => {
    const view = renderList({ respond: respondWith({ defaultViewId: 'svw_unpaid' }) });
    expect(
      await screen.findByRole('button', { name: /Saved views: Needs payment/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Saved views' })).toBeNull();
    await waitFor(() => {
      const last = view.urls.filter((url) => url.pathname.endsWith('/order')).at(-1);
      expect(last?.searchParams.get('filter')).toContain('unpaid');
    });
  });

  it('"No saved view" opts out of the default view', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: respondWith({ defaultViewId: 'svw_unpaid' }) });
    await user.click(await screen.findByRole('button', { name: /Saved views: Needs payment/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'No saved view' }));
    await waitFor(() => {
      expect(view.searchRef.current.view).toBe('all');
    });
    const last = view.urls.filter((url) => url.pathname.endsWith('/order')).at(-1);
    expect(last?.searchParams.get('filter')).toBeNull();
  });

  it('selecting a view writes its state to the URL', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: respondWith({}) });
    await user.click(await screen.findByRole('button', { name: /Saved views: Views/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Your views')).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitemradio', { name: /Needs payment/ }));
    await waitFor(() => {
      expect(view.searchRef.current.view).toBe('svw_unpaid');
    });
    expect(atob(view.searchRef.current.filter ?? '')).toContain('unpaid');
  });

  it('pins the active view', async () => {
    const user = userEvent.setup();
    const respond = respondWith({});
    renderList({
      initialSearch: { view: 'svw_unpaid' },
      respond,
    });
    const trigger = await screen.findByRole('button', { name: /Saved views: Needs payment/ });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: 'Pin to navigation' }));
    await user.click(trigger);
    expect(await screen.findByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
  });

  it('offers "Save view" only when the list is narrowed or the view is modified', async () => {
    renderList({ respond: respondWith({}) });
    await screen.findByRole('button', { name: /Saved views: Views/ });
    expect(screen.queryByRole('button', { name: 'Save view' })).toBeNull();
  });

  it('offers "Update view" when the active view is modified', async () => {
    renderList({ initialSearch: { view: 'svw_unpaid', q: 'anna' }, respond: respondWith({}) });
    expect(await screen.findByRole('button', { name: 'Update view' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Saved views: Needs payment \(Modified\)/ }),
    ).toBeInTheDocument();
  });
});
