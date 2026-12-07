import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const CATEGORY = {
  id: 'cat_1',
  name: 'Sneakers',
  slug: 'sneakers',
  slug_path: 'shoes/sneakers',
  depth: 1,
  sort_order: 0,
  parent: { id: 'cat_0', name: 'Shoes' },
  ancestors: [{ id: 'cat_0', name: 'Shoes', slug: 'shoes' }],
  description: null,
  background_image: null,
  icon: null,
  effective_visibility: true,
  default_sort: null,
  effective_default_sort: 'best_selling',
  facet_config: { mode: 'inherit', facets: [], hidden: [] },
  layout_key: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  pins_count: 0,
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  is_visible: true,
  children_count: 0,
  product_count_direct: 4,
  product_count_total: 4,
  version: 2,
  updated_at: '2026-01-01T00:00:00.000Z',
};

function render(path: string, permissions: string[]) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      if (!url.startsWith('/env/api/category')) return undefined;
      if (/\/category\/cat_1/.test(url)) return json(200, CATEGORY);
      return json(200, {
        items: [CATEGORY],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
        total_count: 1,
        total_count_is_estimate: false,
      });
    },
  });
}

const BASE = '/demo/webshop/production';

describe('categories', () => {
  it('lists the categories behind the sidebar entry', async () => {
    render(`${BASE}/categories`, ['categories:read', 'categories:write']);
    expect(await screen.findByText('shoes/sneakers')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create category' })).toBeTruthy();
  });

  it('shows a category in a sheet and edits it in a dialog', async () => {
    const user = userEvent.setup();
    render(`${BASE}/categories?item=cat_1`, ['categories:read', 'categories:write']);
    const sheet = await screen.findByRole('dialog', { name: 'Sneakers' });
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Sneakers')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('refuses a user without categories:read', () => {
    render(`${BASE}/categories`, ['products:read']);
    expect(screen.queryByText('shoes/sneakers')).toBeNull();
  });
});
