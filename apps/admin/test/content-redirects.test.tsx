import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseRedirectCsv, redirectsToCsv } from '../src/features/content';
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
      if (url.includes('/export-edge')) {
        sent.push({ url, method, body: null });
        return json(200, {
          filename: 'vercel.json',
          content_type: 'application/json',
          rules: 12,
          truncated: false,
          skipped: [{ id: 'rdr_9', source_path: '/ended', reason: 'gone' }],
          content: '{}',
        });
      }
      if (method !== 'GET') {
        const body: unknown = init?.body ? JSON.parse(init.body as string) : null;
        sent.push({ url, method, body });
        if (url.includes('/bulk-create')) {
          const items = (body as { items: unknown[] }).items;
          return json(200, {
            results: items.map((_, index) =>
              index === 1
                ? {
                    index,
                    status: 'failed',
                    redirect_id: null,
                    error: { code: 'SOURCE_RESERVED', field: 'source_path', message: 'Reserved' },
                  }
                : { index, status: 'created', redirect_id: `rdr_${index}`, error: null },
            ),
          });
        }
        if (url.includes('/purge-unused')) {
          const dry = (body as { dry_run?: boolean }).dry_run === true;
          return json(200, { count: 1, deleted: dry ? 0 : 1, sample: [REDIRECT] });
        }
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

describe('redirect CSV (F21.14)', () => {
  it('reads paths, URLs and 410 rows and reports the rows it cannot read', () => {
    const csv = parseRedirectCsv(
      '\uFEFFsource;target;status;match\r\n' +
        '/proizvod/whey;/products/whey;;\r\n' +
        '/blog/*;https://blog.example.ba;302;pattern\r\n' +
        '/stara-akcija;;;\r\n' +
        'bez-kose;/x;;\r\n' +
        '/a;/b;399;\r\n' +
        '/c;nesto;;\r\n' +
        ';;;\r\n',
    );
    expect(csv.rows).toEqual([
      {
        line: 2,
        item: {
          source_path: '/proizvod/whey',
          match_type: 'exact',
          target_type: 'path',
          target_path: '/products/whey',
          status_code: 301,
        },
      },
      {
        line: 3,
        item: {
          source_path: '/blog/*',
          match_type: 'pattern',
          target_type: 'url',
          target_url: 'https://blog.example.ba',
          status_code: 302,
        },
      },
      {
        line: 4,
        item: {
          source_path: '/stara-akcija',
          match_type: 'exact',
          target_type: 'none',
          status_code: 410,
        },
      },
    ]);
    expect(csv.problems).toEqual([
      { line: 5, reason: 'source' },
      { line: 6, reason: 'status' },
      { line: 7, reason: 'target' },
    ]);
    expect(parseRedirectCsv('from,to\n/a,/b\n').problems).toEqual([{ line: 1, reason: 'columns' }]);
  });

  it('writes the export in the import columns, quoting where needed', () => {
    const text = redirectsToCsv([
      { ...REDIRECT, source_path: '/a,b' } as never,
      {
        ...REDIRECT,
        target_path: null,
        target_type: 'entity',
        target_entity: { type: 'product', id: 'prd_1' },
      } as never,
    ]);
    expect(text).toBe(
      'source,target,status,match\r\n"/a,b",/c/shoes,301,exact\r\n/old-shoes,entity:product:prd_1,301,exact\r\n',
    );
    expect(parseRedirectCsv(text).rows[0]?.item.source_path).toBe('/a,b');
  });

  it('imports a file in batches and lists the refused rows', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/marketing/seo`, ['seo:read', 'seo:write']);
    await user.click(await screen.findByRole('button', { name: 'Import CSV' }));
    const file = new File(['source,target\n/stari,/novi\n/robots.txt,/x\nlose,/y\n'], 'r.csv', {
      type: 'text/csv',
    });
    await user.upload(await screen.findByLabelText('CSV file'), file);
    expect(await screen.findByText(/2 redirects to import\. 1 row cannot be read\./)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Replace its target' }));
    await user.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('1 created, 0 updated, 0 kept, 1 refused.')).toBeTruthy();
    expect(screen.getByText('Row 3 (/robots.txt): Reserved')).toBeTruthy();
    expect(view.sent.find((call) => call.url.includes('/bulk-create'))?.body).toEqual({
      items: [
        {
          source_path: '/stari',
          match_type: 'exact',
          target_type: 'path',
          target_path: '/novi',
          status_code: 301,
        },
        {
          source_path: '/robots.txt',
          match_type: 'exact',
          target_type: 'path',
          target_path: '/x',
          status_code: 301,
        },
      ],
      on_conflict: 'update',
      origin: 'import',
    });
  });

  it('shows how many redirects are unused before it deletes them', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/marketing/seo`, ['seo:read', 'seo:write']);
    await user.click(await screen.findByRole('button', { name: 'Clean up' }));
    expect(await screen.findByText('1 unused redirect.')).toBeTruthy();
    expect(sent.map(({ body }) => body)).toEqual([{ no_hits_days: 180, dry_run: true }]);
    await user.click(screen.getByRole('button', { name: 'Delete 1 redirect' }));
    await waitFor(() => {
      expect(sent[1]?.body).toEqual({ no_hits_days: 180 });
    });
    expect(await screen.findByText('1 redirect deleted')).toBeTruthy();
  });

  it('downloads the redirects for a platform and names what it cannot hold', async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function save(
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    try {
      const { sent } = render(`${BASE}/marketing/seo`, ['seo:read', 'exports:run']);
      await user.click(await screen.findByRole('button', { name: 'Export' }));
      await user.click(await screen.findByRole('combobox', { name: 'File' }));
      await user.click(await screen.findByRole('option', { name: 'Vercel (vercel.json)' }));
      await user.click(screen.getByRole('button', { name: 'Download' }));
      expect(await screen.findByText('12 rules written to vercel.json.')).toBeTruthy();
      expect(screen.getByText('/ended')).toBeTruthy();
      expect(sent[0]?.url).toContain('format=vercel');
      expect(saved).toEqual(['vercel.json']);
    } finally {
      click.mockRestore();
    }
  });

  it('offers no import without seo:write', async () => {
    render(`${BASE}/marketing/seo`, ['seo:read']);
    await screen.findByRole('link', { name: '/old-shoes' });
    expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
  });
});
