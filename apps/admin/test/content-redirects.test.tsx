import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const REDIRECT = {
  id: 'rdr_1',
  match_type: 'exact',
  source_path: '/old-shoes',
  source_path_normalized: '/old-shoes',
  match_query: false,
  case_sensitive: false,
  channel_id: null,
  locale: null,
  apply_to_locale_variants: true,
  target_type: 'path',
  target_path: '/c/shoes',
  target_url: null,
  target_entity: null,
  status_code: 301,
  preserve_query: true,
  preserve_suffix: true,
  is_forced: false,
  is_enabled: true,
  disabled_reason: null,
  priority: 100,
  origin: 'manual',
  origin_entity: null,
  starts_at: null,
  expires_at: null,
  note: null,
  hit_count: 3,
  last_hit_at: null,
  version: 2,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const LIST = {
  items: [REDIRECT],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

function render(path: string, permissions: string[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/url-redirect')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        const body: unknown = init?.body ? JSON.parse(init.body as string) : null;
        sent.push({ url, method, body });
        if (url.includes('/test')) {
          return json(200, {
            result: { status: 301, location: '/c/shoes', redirect_id: 'rdr_1' },
            trace: [{ step: 'exact', rule_id: 'rdr_1', matched: true }],
          });
        }
        return json(method === 'POST' ? 201 : 200, {
          ...REDIRECT,
          collapsed_from: null,
          rewritten_redirects: 2,
        });
      }
      if (/\/url-redirect\/rdr_1/.test(url)) return json(200, REDIRECT);
      return json(200, LIST);
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production';

describe('redirects (F21.5)', () => {
  it('lists redirects', async () => {
    render(`${BASE}/marketing/seo`, ['seo:read']);
    expect(await screen.findByRole('link', { name: '/old-shoes' })).toBeTruthy();
    expect(screen.getByText('/c/shoes')).toBeTruthy();
  });

  it('creates a redirect', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/marketing/seo?item=new`, ['seo:read', 'seo:write']);
    await user.type(await screen.findByLabelText('Source path'), '/old-boots');
    await user.type(screen.getByLabelText('Target path'), '/c/boots');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(view.sent).toHaveLength(1);
    });
    expect(view.sent[0]).toMatchObject({
      method: 'POST',
      body: {
        match_type: 'exact',
        source_path: '/old-boots',
        target_type: 'path',
        target_path: '/c/boots',
        status_code: 301,
      },
    });
  });

  it('updates with the version and tests a URL', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/marketing/seo?item=rdr_1`, ['seo:read', 'seo:write']);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(view.sent).toHaveLength(1);
    });
    expect(view.sent[0]).toMatchObject({
      method: 'PATCH',
      body: { expected_version: 2, is_enabled: true, source_path: '/old-shoes' },
    });
    expect(view.sent[0]?.url).toContain('/url-redirect/rdr_1');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    await user.click(screen.getByRole('button', { name: 'Test URL' }));
    await user.type(await screen.findByLabelText('URL path'), '/old-shoes');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Redirect 301 to /c/shoes')).toBeTruthy();
  });

  it('is read-only without seo:write', async () => {
    render(`${BASE}/marketing/seo?item=rdr_1`, ['seo:read']);
    await screen.findByLabelText('Source path');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
