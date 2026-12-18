import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const TYPE = {
  id: 'ptp_1',
  name: 'Information page',
  slug: 'information-page',
  description: null,
  icon: null,
  is_routable: true,
  url_prefix: '',
  url_prefix_translations: {},
  has_content: true,
  allowed_blocks: null,
  is_hierarchical: false,
  nested_urls: false,
  structured_data_type: 'web_page',
  default_sort: 'sort_asc',
  include_in_sitemap: true,
  sitemap_priority: null,
  sitemap_changefreq: null,
  template_hint: null,
  sort: 0,
  page_count: 1,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const PAGE_ROW = {
  id: 'pag_1',
  page_type: { id: 'ptp_1', slug: 'information-page', name: 'Information page' },
  title: 'Delivery',
  slug: 'delivery',
  path: '/delivery',
  content: { blocks: [{ type: 'paragraph', data: { text: 'We deliver in two days.' } }] },
  excerpt: null,
  word_count: 5,
  status: 'draft',
  state: 'draft',
  published_at: null,
  unpublish_at: null,
  first_published_at: null,
  channel_visibility: 'all',
  channel_ids: [],
  parent_page_id: null,
  sort: 0,
  template: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: {},
  },
  external_reference: null,
  translations: [],
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 2,
  deleted_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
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
      if (!url.startsWith('/env/api/page')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : null });
        if (url.includes('/publish'))
          return json(200, { ...PAGE_ROW, status: 'published', state: 'published', version: 3 });
        return json(method === 'POST' ? 201 : 200, { ...PAGE_ROW, id: 'pag_2', title: 'Returns' });
      }
      if (url.startsWith('/env/api/page-type')) return json(200, LIST([TYPE]));
      if (/\/page\/pag_1/.test(url)) return json(200, PAGE_ROW);
      if (/\/page\/pag_2/.test(url))
        return json(200, { ...PAGE_ROW, id: 'pag_2', title: 'Returns' });
      return json(200, LIST([PAGE_ROW]));
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production';
const ALL = ['pages:read', 'pages:write', 'pages:publish', 'pages:delete', 'page_types:read'];

describe('pages (F21.3)', () => {
  it('lists pages with their state and URL', async () => {
    render(`${BASE}/pages`, ALL);
    expect(await screen.findByRole('link', { name: 'Delivery' })).toBeTruthy();
    expect(screen.getByText('/delivery')).toBeTruthy();
    expect(screen.getAllByText('Draft').length).toBeGreaterThan(0);
  });

  it('creates a page with its rich-text content and opens it', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/pages/new`, ALL);
    await user.type(await screen.findByLabelText('Title'), 'Returns');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(view.sent[0]).toMatchObject({
        method: 'POST',
        body: { page_type_id: 'ptp_1', title: 'Returns', noindex: false },
      });
    });
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(`${BASE}/pages/pag_2`);
    });
  });

  it('publishes a draft with its version', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/pages/pag_1`, ALL);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(view.sent[0]?.url).toContain('/page/pag_1/publish');
      expect(view.sent[0]?.body).toMatchObject({ expected_version: 2 });
    });
  });

  it('offers no publish action without pages:publish', async () => {
    render(`${BASE}/pages/pag_1`, ['pages:read', 'pages:write', 'page_types:read']);
    expect(await screen.findByDisplayValue('Delivery')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  it('lists content models', async () => {
    render(`${BASE}/page-types`, ['page_types:read', 'page_types:write']);
    expect(await screen.findByRole('link', { name: 'Information page' })).toBeTruthy();
  });
});
