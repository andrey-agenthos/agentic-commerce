import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function entry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    occurred_at: '2026-12-01T10:00:00.000Z',
    organization_id: 'org_1',
    store_id: null,
    environment_id: null,
    category: 'access',
    operation: 'member.remove',
    action: 'delete',
    resource: { type: 'member', id: 'mem_1', display: 'Ana Kovač' },
    parent_resource: null,
    outcome: 'success',
    error_code: null,
    actor: { type: 'user', id: 'usr_1', display: 'Marko' },
    via: { session_id: null, api_key_id: null, app_id: null, mcp_session_id: null },
    impersonation: null,
    channel_id: null,
    ip: '10.0.0.7',
    user_agent: null,
    geo_country: null,
    request_id: null,
    changes: null,
    context: {},
    ...overrides,
  };
}

const page = (items: unknown[], next: string | null = null) => ({
  items,
  page_info: {
    has_next_page: next !== null,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: next,
  },
});

function render(path = '/o/demo/audit-log') {
  const requests: { url: string; method: string; body?: Record<string, unknown> | undefined }[] =
    [];
  const view = renderDashboard(path, {
    permissions: ['org.audit_log:read', 'org.audit_log:export'],
    handle: (url, init) => {
      if (!url.startsWith('/org/api/audit-log')) return undefined;
      const method = init?.method ?? 'GET';
      requests.push({
        url,
        method,
        body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
      });
      if (url.startsWith('/org/api/audit-log/export') && method === 'POST') {
        return json(202, {
          export_id: 'aex_1',
          status: 'queued',
          format: 'csv',
          row_count: null,
          download_url: null,
          expires_at: null,
          created_at: '2026-12-01T10:00:00.000Z',
        });
      }
      if (url.startsWith('/org/api/audit-log/verify')) {
        return json(200, { month: '2026-12', intact: true, chains: 3, broken: [] });
      }
      if (url.includes('after=c1'))
        return json(200, page([entry('aud_2', { operation: 'role.update' })]));
      return json(200, page([entry('aud_1')], 'c1'));
    },
  });
  return { ...view, requests };
}

describe('audit log screen (F02.11)', () => {
  it('lists entries and loads the next page with the cursor', async () => {
    const user = userEvent.setup();
    const { requests } = render();
    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeInTheDocument();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('member.remove')).toBeInTheDocument();
    expect(within(table).getByText('Ana Kovač')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await within(table).findByText('role.update')).toBeInTheDocument();
    expect(requests.some((r) => r.url.includes('after=c1'))).toBe(true);
  });

  it('sends the filters of the URL to the list operation', async () => {
    const { requests } = render('/o/demo/audit-log?category=access&outcome=denied&range=all');
    await screen.findByRole('table');
    const list = requests.find((r) => r.method === 'GET');
    expect(list?.url).toContain('categories=access');
    expect(list?.url).toContain('outcomes=denied');
    expect(list?.url).not.toContain('from=');
  });

  it('starts an export with the filters in force', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/audit-log?category=access');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Start export' }));
    await waitFor(() => {
      expect(requests.some((r) => r.method === 'POST' && r.url.includes('/export'))).toBe(true);
    });
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toMatchObject({ format: 'csv', categories: ['access'] });
    expect(
      await within(dialog).findByText("We'll email you when the export is ready."),
    ).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    renderDashboard('/o/demo/audit-log', {
      permissions: ['org.audit_log:read'],
      handle: (url) => (url.startsWith('/org/api/audit-log') ? json(200, page([])) : undefined),
    });
    expect(await screen.findByText('No activity matches these filters')).toBeInTheDocument();
  });
});
