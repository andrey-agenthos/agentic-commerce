import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { indent, move, outdent, rowsFromTree, treeFromRows } from '../src/features/content';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const item = (id: string, name: string, children: unknown[] = []) => ({
  id,
  parent_id: null,
  depth: 0,
  sort: 0,
  name,
  link_type: 'url',
  target: null,
  url: `/${name.toLowerCase()}`,
  use_target_name: false,
  open_in_new_tab: false,
  rel: [],
  badge: null,
  badge_style: null,
  image_asset_id: null,
  description: null,
  style_hint: null,
  is_visible: true,
  channel_visibility: 'all',
  channel_ids: [],
  visible_from: null,
  visible_until: null,
  translations: [],
  children,
});

const MENU = {
  id: 'mnu_1',
  name: 'Main navigation',
  slug: 'header',
  placement: 'header',
  description: null,
  max_depth: 3,
  channel_visibility: 'all',
  channel_ids: [],
  hide_unavailable_targets: true,
  item_count: 3,
  metadata: {},
  version: 4,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  items: [item('mni_1', 'Shop', [item('mni_2', 'Shoes')]), item('mni_3', 'Sale')],
};

const LIST = (items: unknown[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: items.length,
  total_count_is_estimate: false,
});

function render(path: string, permissions: string[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/menu')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : null });
        return json(200, { ...MENU, version: 5 });
      }
      if (/\/menu\/mnu_1/.test(url)) return json(200, MENU);
      return json(200, LIST([MENU]));
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production';

describe('menu tree editing', () => {
  const rows = rowsFromTree(MENU.items as never);

  it('flattens and rebuilds the tree', () => {
    expect(rows.map((row) => [row.name, row.depth])).toEqual([
      ['Shop', 0],
      ['Shoes', 1],
      ['Sale', 0],
    ]);
    expect(treeFromRows(rows)).toMatchObject([
      { id: 'mni_1', children: [{ id: 'mni_2', url: '/shoes' }] },
      { id: 'mni_3', children: [] },
    ]);
  });

  it('moves subtrees, indents within the depth and outdents', () => {
    expect(move(rows, 2, -1).map((row) => row.name)).toEqual(['Sale', 'Shop', 'Shoes']);
    expect(indent(rows, 2, 3).map((row) => row.depth)).toEqual([0, 1, 1]);
    expect(indent(rows, 2, 1).map((row) => row.depth)).toEqual([0, 1, 0]);
    expect(outdent(rows, 1).map((row) => row.depth)).toEqual([0, 0, 0]);
  });
});

describe('menus (F21.7)', () => {
  it('lists menus', async () => {
    render(`${BASE}/menus`, ['menus:read']);
    expect(await screen.findByRole('link', { name: 'Main navigation' })).toBeTruthy();
  });

  it('saves the fields, then the whole tree with the new version', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/menus/mnu_1`, ['menus:read', 'menus:write']);
    const list = await screen.findByRole('list', { name: 'Items' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    await user.click(within(list).getAllByRole('button', { name: 'Remove' })[2] as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(view.sent).toHaveLength(2);
    });
    expect(view.sent[0]).toMatchObject({
      method: 'PATCH',
      body: { expected_version: 4, slug: 'header' },
    });
    expect(view.sent[1]?.url).toContain('/menu/mnu_1/replace-tree');
    expect(view.sent[1]?.body).toMatchObject({
      expected_version: 5,
      items: [{ id: 'mni_1', children: [{ id: 'mni_2' }] }],
    });
  });

  it('is read-only without menus:write', async () => {
    render(`${BASE}/menus/mnu_1`, ['menus:read']);
    await screen.findByRole('list', { name: 'Items' });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
